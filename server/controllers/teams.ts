import type { Response, TeamRecord } from "../types/index.ts";

import Joi from "joi";
import { uuidv4 } from "uuidv7";

import { isAdmin } from "../utils/auth-checks.ts";
import * as membership from "../utils/team-membership.ts";
import { limits } from "../limits/hooks.ts";
import {
  createRestHandler,
  sendResult,
  sendResultOr404,
} from "./handler-factory.ts";
import { teamFor } from "../utils/shown.ts";
import { copyTeam, teamsAtHomeMessage } from "../peer/teams.ts";

function sendMembershipResult(
  res: Response,
  result: Awaited<ReturnType<typeof membership.promote>>,
  shownTo?: string,
): void {
  if (!result.success) {
    res.status(result.error.status).json({ message: result.error.message });
    return;
  }
  res.send(
    shownTo === undefined ? result.value : teamFor(result.value, shownTo),
  );
}

/**
 * Get teams you are associated with
 */
export const getMyTeams = createRestHandler(
  {},
  async ({ userId, stores, res }) => {
    const user = sendResultOr404(
      res,
      await stores.users.getById(userId),
      "User does not exist",
    );
    if (user === null) return;

    const teams = sendResult(res, await stores.teams.involving(userId));
    if (teams === null) return;

    // App teams belong to their app (see teams:list). Invitees and
    // requesters see only their own invite or request.
    res.send(
      teams.filter((t) => t.kind !== "app").map((t) => teamFor(t, userId)),
    );
  },
);

const createTeamSchema = Joi.object({
  ownerId: Joi.string().required(),
  name: Joi.string().required(),
});

/**
 * Create team
 * Request body is {name, owner}
 */
export const createTeam = createRestHandler(
  { schema: createTeamSchema },
  async ({ value, userId, stores, config, res }) => {
    if (userId === value.ownerId) {
      const user = sendResultOr404(
        res,
        await stores.users.account(userId),
        "User does not exist",
      );
      if (user === null) return;
      if (user.home != null) {
        res.status(400).send({ message: teamsAtHomeMessage });
        return;
      }
      // User-owned team: as many as the limits allow
      const allowance = await limits().teamAllowance(stores, user);
      if (!allowance.success) {
        res.status(400).send({ message: allowance.error });
        return;
      }
      const existingTeams = sendResult(
        res,
        await stores.teams.ownedBy(userId, {
          ownerType: "user",
          primary: false,
        }),
      );
      if (existingTeams === null) return;
      // App teams don't count toward the limit
      const ownTeams = existingTeams.filter((t) => t.kind !== "app");
      if (ownTeams.length >= allowance.value) {
        res.status(400).send({ message: "Team limit reached" });
        return;
      }
      const team: Omit<TeamRecord, "id"> & { id?: string } = {
        name: value.name,
        ownerType: "user",
        ownerId: userId,
        primary: false,
        createdAt: new Date(),
        admins: [userId],
        members: [],
        requests: [],
        invites: [],
      };
      const teamId = sendResult(
        res,
        await stores.teams.insert({ ...team, id: uuidv4() }),
      );
      if (teamId === null) return;
      team.id = teamId;
      await copyTeam(config, team as TeamRecord);
      res.send(team);
      return;
    }

    const org = sendResultOr404(
      res,
      await stores.orgs.getById(value.ownerId),
      "Org does not exist",
    );
    if (org === null) return;

    if (!isAdmin(org, userId)) {
      res
        .status(400)
        .send({ message: "You need to be org admin to create teams" });
      return;
    }
    const joinErr = await membership.joinPrimaryTeam(
      stores,
      config,
      org.id,
      userId,
    );
    if (joinErr) {
      res.status(joinErr.status).send({ message: joinErr.message });
      return;
    }

    const team: Omit<TeamRecord, "id"> & { id?: string } = {
      name: value.name,
      ownerType: "org",
      ownerId: value.ownerId,
      primary: false,
      createdAt: new Date(),
      admins: [userId],
      members: [],
      requests: [],
      invites: [],
    };
    const teamId = sendResult(
      res,
      await stores.teams.insert({ ...team, id: uuidv4() }),
    );
    if (teamId === null) return;
    team.id = teamId;
    await copyTeam(config, team as TeamRecord);
    res.send(team);
  },
);

const userIdSchema = Joi.object({ userId: Joi.string().required() });

export const promoteAdmin = createRestHandler(
  { schema: userIdSchema },
  async ({ value, userId, stores, config, email, req, res }) => {
    const result = await membership.promote(
      stores,
      config,
      email,
      req.params.teamId!,
      userId,
      value.userId,
    );
    sendMembershipResult(res, result);
  },
);

export const demoteAdmin = createRestHandler(
  { schema: userIdSchema },
  async ({ value, userId, stores, config, email, req, res }) => {
    const result = await membership.demote(
      stores,
      config,
      email,
      req.params.teamId!,
      userId,
      value.userId,
    );
    sendMembershipResult(res, result);
  },
);

export const inviteMember = createRestHandler(
  { schema: Joi.object({ query: Joi.string().required() }) },
  async ({ value, userId, stores, config, email, req, res }) => {
    const result = await membership.invite(
      stores,
      config,
      email,
      req.params.teamId!,
      userId,
      value.query,
    );
    sendMembershipResult(res, result);
  },
);

export const rescindInvite = createRestHandler(
  { schema: userIdSchema },
  async ({ value, userId, stores, config, email, req, res }) => {
    const result = await membership.rescindInvite(
      stores,
      config,
      email,
      req.params.teamId!,
      userId,
      value.userId,
    );
    sendMembershipResult(res, result);
  },
);

export const acceptInvite = createRestHandler(
  {},
  async ({ userId, stores, config, email, req, res }) => {
    const result = await membership.acceptInvite(
      stores,
      config,
      email,
      req.params.teamId!,
      userId,
    );
    sendMembershipResult(res, result);
  },
);

export const requestMembership = createRestHandler(
  {},
  async ({ userId, stores, config, email, req, res }) => {
    const result = await membership.requestMembership(
      stores,
      config,
      email,
      req.params.teamId!,
      userId,
    );
    // May be someone not in the team
    sendMembershipResult(res, result, userId);
  },
);

export const acceptRequest = createRestHandler(
  { schema: userIdSchema },
  async ({ value, userId, stores, config, email, req, res }) => {
    const result = await membership.acceptRequest(
      stores,
      config,
      email,
      req.params.teamId!,
      userId,
      value.userId,
    );
    sendMembershipResult(res, result);
  },
);

export const removeMember = createRestHandler(
  { schema: userIdSchema },
  async ({ value, userId, stores, config, email, req, res }) => {
    const result = await membership.removeMember(
      stores,
      config,
      email,
      req.params.teamId!,
      userId,
      value.userId,
    );
    sendMembershipResult(res, result);
  },
);

export const leaveMembership = createRestHandler(
  {},
  async ({ userId, stores, config, email, req, res }) => {
    const result = await membership.leaveMembership(
      stores,
      config,
      email,
      req.params.teamId!,
      userId,
    );
    // May be someone not in the team
    sendMembershipResult(res, result, userId);
  },
);

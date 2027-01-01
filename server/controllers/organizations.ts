import type { Organization } from "../types/index.ts";

import Joi from "joi";
import { uuidv4 } from "uuidv7";
import { handleValidation } from "./login.ts";
import { claimHandle, releaseHandle } from "../utils/handles.ts";
import { debugPrefix } from "../utils/names.ts";
import { safeTry } from "../utils/safe-try.ts";
import { orgTier, orgView, teamFor, type OrgTier } from "../utils/shown.ts";
import {
  createRestHandler,
  sendNullable,
  sendResult,
  sendResultOr404,
} from "./handler-factory.ts";
import debug from "debug";
import { syncOrgAppTeams } from "../utils/app-team.ts";
import { joinPrimaryTeam } from "../utils/team-membership.ts";
import { orgsCreatedTotal } from "../metrics.ts";
import { limits } from "../limits/hooks.ts";
import { appStoragePool } from "../db/lifecycle/quota.ts";
import type { BazaarStores } from "../bazaar/stores.ts";

const debugEmail = debug(debugPrefix + "email");

const findOrgSchema = Joi.object({
  query: Joi.string().min(1).required(),
});

const createOrgSchema = Joi.object({
  handle: handleValidation.required(),
  name: Joi.string().required(),
});

const adminUserIdSchema = Joi.object({
  userId: Joi.string().required(),
});

/**
 * What an org's owners see of its storage, besides the used bytes `orgView`
 * shows them: those before the first space check, and the limits (null: none)
 * on its own storage and its app storage pool (for the DBs of its apps)
 */
async function orgStorage(
  stores: Pick<BazaarStores, "users" | "teams" | "orgs">,
  org: Organization,
  tier: OrgTier,
) {
  if (tier !== "owner") return {};
  const finite = (n: number) => (Number.isFinite(n) ? n : null);
  const pool = await appStoragePool(stores, org);
  return {
    dbStorageUsedBytes: 0,
    blobStorageUsedBytes: 0,
    appDbStorageUsedBytes: 0,
    appBlobStorageUsedBytes: 0,
    dbStorageLimitBytes: finite(limits().storageLimit(org, "db", true)),
    blobStorageLimitBytes: finite(limits().storageLimit(org, "blob", true)),
    appDbStorageLimitBytes: finite(pool.db),
    appBlobStorageLimitBytes: finite(pool.blob),
  };
}

/**
 * Get organizations you are associated with
 */
export const getMyOrgs = createRestHandler(
  {},
  async ({ userId, stores, config, res }) => {
    const user = sendResultOr404(
      res,
      await stores.users.getById(userId),
      "User does not exist",
    );
    if (user === null) return;

    const teams = sendResult(res, await stores.teams.involving(userId));
    if (teams === null) return;
    const teamsList = teams.filter((t) => t.primary && t.ownerType === "org");
    const found = sendResult(
      res,
      await stores.orgs.getMany(teamsList.map((t) => t.id)),
    );
    if (found === null) return;

    const orgs = [];
    for (const team of teamsList) {
      const org = found.get(team.id);
      if (org) {
        const tier = orgTier(org, team, userId);
        orgs.push({
          ...(await orgStorage(stores, org, tier)),
          ...orgView(org, tier, config.extensions?.shown),
          primaryTeam: teamFor(team, userId, tier),
        });
      }
    }
    res.status(200).send(orgs);
  },
);

/**
 * Get org info by ID
 * Request param is orgId
 */
export const getOrg = createRestHandler(
  {},
  async ({ userId, stores, config, req, res }) => {
    const orgId = req.params.orgId!;

    const org = sendResultOr404(
      res,
      await stores.orgs.getById(orgId),
      "Org does not exist",
    );
    if (org === null) return;
    const teamResult = await stores.teams.getById(orgId);
    if (!teamResult.success) {
      res.status(500).json({ message: teamResult.error.message });
      return;
    }
    if (!teamResult.value) {
      res.status(400).send({ message: "Org has no primary team" });
      return;
    }
    const team = teamResult.value;

    const tier = orgTier(org, team, userId);
    res.status(200).send({
      ...(await orgStorage(stores, org, tier)),
      ...orgView(org, tier, config.extensions?.shown),
      primaryTeam: teamFor(team, userId, tier),
    });
  },
);

/**
 * Find org by id or handle
 * Request body is {query}
 */
export const findOrg = createRestHandler(
  { schema: findOrgSchema },
  async ({ value, userId, stores, config, res }) => {
    const q = value.query.trim();
    if (q == null || q === "") {
      res.status(200).send([]);
      return;
    }

    const byHandle = sendNullable(res, await stores.orgs.byHandle(q));
    if (byHandle === undefined) return;
    const byId = sendResult(res, await stores.orgs.getMany([q]));
    if (byId === null) return;
    const orgs = [...byId.values()];
    if (byHandle != null && byHandle.id !== q) orgs.push(byHandle);
    const teams = sendResult(
      res,
      await stores.teams.getMany(orgs.map((o) => o.id)),
    );
    if (teams === null) return;

    const completeOrgs = orgs.map((org) => {
      const team = teams.get(org.id) ?? null;
      const tier = orgTier(org, team, userId);
      return {
        ...orgView(org, tier, config.extensions?.shown),
        primaryTeam: team == null ? null : teamFor(team, userId, tier),
      };
    });

    res.status(200).send(completeOrgs);
  },
);

/**
 * Create org
 * Request body is {name, handle}
 */
export const createOrg = createRestHandler(
  { schema: createOrgSchema },
  async ({ value, userId, stores, config, res }) => {
    const user = sendResultOr404(
      res,
      await stores.users.getById(userId),
      "User does not exist",
    );
    if (user === null) return;
    if (user.home != null) {
      res.status(400).json({ message: orgAdminsHereMessage });
      return;
    }

    // The org's ID is its primary team's
    const orgId = uuidv4();
    const claimed = sendResult(
      res,
      await claimHandle(stores, value.handle, orgId, "org"),
    );
    if (claimed === null) return;
    if (!claimed) {
      res.status(400).json({
        message: "Please choose a different handle",
      });
      return;
    }

    // Free the handle again if the org isn't saved
    let saved = false;
    let org: Organization;
    try {
      const now = new Date();
      const teamId = sendResult(
        res,
        await stores.teams.insert({
          id: orgId,
          name: "Entire org",
          ownerType: "org",
          ownerId: orgId,
          primary: true,
          createdAt: now,
          admins: [userId],
          members: [],
          requests: [],
          invites: [],
        }),
      );
      if (teamId === null) return;
      org = {
        id: teamId,
        handle: value.handle,
        name: value.name,
        createdAt: now,
        admins: [userId],
      };
      if (sendResult(res, await stores.orgs.insert(org)) === null) return;
      saved = true;
    } finally {
      if (!saved) await releaseHandle(stores, value.handle, orgId);
    }
    orgsCreatedTotal.inc();

    res.send(
      orgView(org, orgTier(org, null, userId), config.extensions?.shown),
    );
  },
);

/** A peer's user may be in an org's teams, but not run it */
export const orgAdminsHereMessage =
  "An org's admins have their account on its server";

/**
 * Add admin
 * Request param is orgId
 * Request body is {userId}
 */
export const addAdmin = createRestHandler(
  { schema: adminUserIdSchema },
  async ({ value, userId: myUserId, stores, config, email, req, res }) => {
    const org = sendResultOr404(
      res,
      await stores.orgs.getById(req.params.orgId!),
      "Org does not exist",
    );
    if (org === null) return;

    if (!org.admins.includes(myUserId)) {
      res.status(400).send({ message: "Only org admins can add other admins" });
      return;
    }

    if (org.admins.includes(value.userId)) {
      res.status(400).send({ message: "User is already admin" });
      return;
    }

    const user = sendResultOr404(
      res,
      await stores.users.getById(value.userId),
      "User with this ID does not exist",
    );
    if (user === null) return;
    if (user.home != null) {
      res.status(400).send({ message: orgAdminsHereMessage });
      return;
    }

    const joinErr = await joinPrimaryTeam(stores, config, org.id, user.id);
    if (joinErr) {
      res.status(joinErr.status).send({ message: joinErr.message });
      return;
    }
    org.admins.push(value.userId);
    if (sendResult(res, await stores.orgs.update(org)) === null) return;
    if (sendResult(res, await syncOrgAppTeams(stores, org.id)) === null) return;

    // A peer's user has no email here
    if (user.email != null) {
      const [emailErr, emailResult] = await safeTry(
        email.sendBzrEmail(
          user.email,
          "You were added as an org admin",
          `You were added as an organizational admin to ${org.name} (${org.handle}).`,
        ),
      );
      if (emailErr) debugEmail("error sending email:", emailErr);
      else debugEmail("Email sent", emailResult);
    }

    res.send(
      orgView(org, orgTier(org, null, myUserId), config.extensions?.shown),
    );
  },
);

/**
 * Remove admin
 * Request param is orgId
 * Request body is {userId}
 */
export const removeAdmin = createRestHandler(
  { schema: adminUserIdSchema },
  async ({ value, userId: myUserId, stores, config, req, res }) => {
    const org = sendResultOr404(
      res,
      await stores.orgs.getById(req.params.orgId!),
      "Org does not exist",
    );
    if (org === null) return;

    if (!org.admins.includes(myUserId)) {
      res
        .status(400)
        .send({ message: "Only org admins can remove other admins" });
      return;
    }

    if (org.admins.length < 2) {
      res.status(400).send({ message: "There needs to be at least one admin" });
      return;
    }

    const i = org.admins.indexOf(value.userId);
    if (i < 0) {
      res.status(400).send({ message: "User is not an admin" });
      return;
    }

    org.admins.splice(i, 1);
    if (sendResult(res, await stores.orgs.update(org)) === null) return;
    if (sendResult(res, await syncOrgAppTeams(stores, org.id)) === null) return;

    res.send(
      orgView(org, orgTier(org, null, myUserId), config.extensions?.shown),
    );
  },
);

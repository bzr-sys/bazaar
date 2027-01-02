import type { TeamRecord } from "../types/index.ts";
import Joi from "joi";

import { ErrorTypes, dbErrorToApiError } from "../errors/api.ts";
import type { OrganizationsGetPayload } from "../types/payloads.ts";
import {
  createBazaarHandler,
  subscribeToOwnChanges,
} from "./handler-factory.ts";
import { appTier, orgTier, orgView, teamFor } from "../utils/shown.ts";

const organizationsGetSchema = Joi.object({
  orgId: Joi.string(),
  handle: Joi.string(),
});

export const organizationsGet = createBazaarHandler<OrganizationsGetPayload>(
  { schema: organizationsGetSchema, event: "organizations:get" },
  async ({ value, socket, stores, config, callback }) => {
    const { orgId, handle } = value;
    if ((orgId == null || orgId === "") && (handle == null || handle === "")) {
      callback({
        error: {
          type: ErrorTypes.BadRequest,
          message: "Need to specify an orgId or handle",
        },
      });
      return;
    }

    let org;
    if (orgId != null && orgId !== "") {
      const getOrgResult = await stores.orgs.getById(orgId);
      if (!getOrgResult.success) {
        callback({
          error: dbErrorToApiError(
            getOrgResult.error,
            "Error getting org info",
          ),
        });
        return;
      }
      org = getOrgResult.value;
      if (!org) {
        callback({
          error: {
            type: ErrorTypes.OrgDoesNotExist,
            message: `Requested org ID does not exist.`,
          },
        });
        return;
      }
    } else {
      const getOrgsResult = await stores.orgs.byHandle(handle!);
      if (!getOrgsResult.success) {
        callback({
          error: dbErrorToApiError(
            getOrgsResult.error,
            "Error getting org info",
          ),
        });
        return;
      }
      org = getOrgsResult.value ?? undefined;
      if (org == null) {
        callback({
          error: {
            type: ErrorTypes.OrgDoesNotExist,
            message: `Requested org handle does not exist.`,
          },
        });
        return;
      }
    }

    const teamResult = await stores.teams.getById(org.id);
    if (!teamResult.success) {
      callback({
        error: dbErrorToApiError(teamResult.error, "Error getting org info"),
      });
      return;
    }
    const tier = orgTier(org, teamResult.value ?? null, socket.userId);
    callback({ data: orgView(org, appTier(tier), config.extensions?.shown) });
  },
);

const organizationsListSchema = Joi.object({});

export const organizationsList = createBazaarHandler<Record<string, never>>(
  { schema: organizationsListSchema, event: "organizations:list" },
  async ({ socket, stores, config, callback }) => {
    const getTeamsResult = await stores.teams.involving(socket.userId);
    if (!getTeamsResult.success) {
      callback({
        error: dbErrorToApiError(getTeamsResult.error, "Error listing orgs"),
      });
      return;
    }
    const teams = getTeamsResult.value.filter(
      (t) =>
        t.primary &&
        t.ownerType === "org" &&
        (t.admins.includes(socket.userId) || t.members.includes(socket.userId)),
    );

    const teamMap: Record<string, TeamRecord> = {};
    for (const team of teams) {
      teamMap[team.ownerId] = team;
    }

    const getOrgsResult = await stores.orgs.getMany(
      teams.map((t) => t.ownerId),
    );
    const orgs = getOrgsResult.success ? getOrgsResult.value.values() : null;

    const o = [];
    for (const org of orgs ?? []) {
      const team = teamMap[org.id]!;
      const tier = appTier(orgTier(org, team, socket.userId));
      o.push({
        ...orgView(org, tier, config.extensions?.shown),
        primaryTeam: teamFor(team, socket.userId, tier),
      });
    }

    callback({ data: o });
  },
);

/** `{ resync: true }` whenever the caller's orgs, or one of them, changed */
export const organizationsSubscribe = createBazaarHandler<
  Record<string, never>
>(
  { schema: Joi.object({}), event: "organizations:subscribe" },
  async ({ socket, config, callback }) => {
    subscribeToOwnChanges(config, socket, "orgs", callback);
  },
);

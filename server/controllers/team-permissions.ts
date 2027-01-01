import Joi from "joi";

import {
  permissionTypeValidation,
  granteeTypeValidation,
  filterSchema,
} from "../errors/validation.ts";
import { getAppIdFromDb, getDbName, isAppDb, isDbOwner } from "../db/names.ts";
import { ErrorTypes } from "../errors/api.ts";
import { getDefaultPermissions } from "../db/lifecycle/migrate.ts";
import { isAdmin } from "../utils/auth-checks.ts";
import { ensureAppTeam } from "../utils/app-team.ts";
import type { BazaarStores } from "../bazaar/stores.ts";
import { GranteeType } from "@bzr/bazaar-types";
import type { TeamRecord } from "../types/db-records.ts";
import type { Result } from "../types/result.ts";
import { ok } from "../types/result.ts";
import {
  createRestHandler,
  sendResult,
  sendNullable,
  sendResultOr404,
} from "./handler-factory.ts";
import { indexGrantWith, unindexGrantWith } from "../peer/grants.ts";
import { teamElsewhereMessage } from "../peer/teams.ts";

/** An app team's DB only exists in its own app, as on the socket API */
function appTeamDbError(team: TeamRecord, appId: string): string | undefined {
  if (team.kind === "app" && !isAppDb(team.id, appId)) {
    return "An app team's DB only exists in its app";
  }
  return undefined;
}

/** The team, or an app's team: apps from before app teams get theirs here, as on the socket API */
async function findTeam(
  stores: BazaarStores,
  teamId: string,
  appId: string,
): Promise<Result<TeamRecord | null, { message: string }>> {
  const team = await stores.teams.getById(teamId);
  // A copy of a peer's team: its data is there
  if (team.success && team.value?.home != null) return ok(null);
  if (!team.success || team.value != null || !isAppDb(teamId, appId)) {
    return team;
  }
  const app = await stores.apps.getById(appId);
  if (!app.success) return app;
  return app.value == null ? ok(null) : ensureAppTeam(stores, app.value);
}

const appIdQuerySchema = Joi.object({
  appId: Joi.string().required(),
});

const createPermissionSchema = Joi.object({
  appId: Joi.string().required(),
  permission: Joi.object({
    collectionName: Joi.string(),
    tableName: Joi.string(),
    granteeType: granteeTypeValidation.required(),
    granteeId: Joi.string(),
    types: Joi.array().items(permissionTypeValidation).required(),
    filter: filterSchema,
  })
    .xor("collectionName", "tableName")
    .required(),
});

/**
 * List all permissions in a team's app CollectionDB.
 * GET /teams/:teamId/permissions?appId=X
 */
export const listTeamPermissions = createRestHandler(
  { schema: appIdQuerySchema, validateFrom: "query" },
  async ({ value, userId, stores, appData, req, res }) => {
    const teamId = req.params.teamId!;

    const team = sendResultOr404(
      res,
      await findTeam(stores, teamId, value.appId),
      "Team does not exist",
    );
    if (team === null) return;
    if (!isAdmin(team, userId)) {
      res
        .status(400)
        .send({ message: "Only team admins can manage permissions" });
      return;
    }
    const appError = appTeamDbError(team, value.appId);
    if (appError != null) {
      res.status(400).send({ message: appError });
      return;
    }

    // Looking doesn't create the DB: an owner has one once its app opens it
    const opened = await appData.open(getDbName(teamId, value.appId));
    if (
      !opened.success &&
      opened.error.type === ErrorTypes.DatabaseDoesNotExist
    ) {
      res.json({ exists: false, permissions: [] });
      return;
    }
    const appDb = sendResult(res, opened);
    if (appDb === null) return;
    const appStores = appDb.stores;

    const permissions = sendResult(res, await appStores.permissions.getAll({}));
    if (permissions === null) return;
    res.json({ exists: true, permissions });
  },
);

/**
 * The apps this team has a CollectionDB in.
 * GET /teams/:teamId/permissions/apps
 */
export const listTeamPermissionApps = createRestHandler(
  {},
  async ({ userId, stores, appData, req, res }) => {
    const teamId = req.params.teamId!;

    const team = sendResultOr404(
      res,
      await stores.teams.getById(teamId),
      "Team does not exist",
    );
    if (team === null) return;
    if (team.home != null) {
      res.status(400).send({ message: teamElsewhereMessage });
      return;
    }
    if (!isAdmin(team, userId)) {
      res
        .status(400)
        .send({ message: "Only team admins can manage permissions" });
      return;
    }

    const appIds = (await appData.list())
      .filter((dbName) => isDbOwner(dbName, teamId))
      .map(getAppIdFromDb);
    const apps = await Promise.all(
      appIds.map(async (id) => {
        const app = await stores.apps.getById(id);
        return { id, name: app.success ? (app.value?.name ?? id) : id };
      }),
    );
    res.json({ apps });
  },
);

/**
 * Create a permission in a team's app CollectionDB.
 * POST /teams/:teamId/permissions
 */
export const createTeamPermission = createRestHandler(
  { schema: createPermissionSchema },
  async ({ value, userId, stores, config, appData, req, res }) => {
    const teamId = req.params.teamId!;

    const team = sendResultOr404(
      res,
      await findTeam(stores, teamId, value.appId),
      "Team does not exist",
    );
    if (team === null) return;
    if (!isAdmin(team, userId)) {
      res
        .status(400)
        .send({ message: "Only team admins can manage permissions" });
      return;
    }
    const appError = appTeamDbError(team, value.appId);
    if (appError != null) {
      res.status(400).send({ message: appError });
      return;
    }

    const dbName = getDbName(teamId, value.appId);
    const appDb = sendResult(
      res,
      await appData.open(dbName, { createFor: teamId }),
    );
    if (appDb === null) return;
    const appStores = appDb.stores;

    const { permission } = value;

    // Build permission doc
    const p: Record<string, unknown> = {
      granteeType: permission.granteeType,
      types: permission.types,
      filter: (permission.filter as Record<string, unknown>) ?? {},
    };
    if (permission.collectionName != null) {
      p.collectionName = permission.collectionName;
    } else {
      p.tableName = permission.tableName;
    }
    if (permission.granteeId != null && permission.granteeId !== "") {
      p.granteeId = permission.granteeId;
    }

    const permissionId = sendResult(res, await appStores.permissions.insert(p));
    if (permissionId === null) return;

    // Sync granted_permissions for real grantees
    const realGrantee =
      permission.granteeType === GranteeType.USER ||
      permission.granteeType === GranteeType.ORG ||
      permission.granteeType === GranteeType.TEAM;
    if (realGrantee && p.granteeId != null && p.granteeId !== "") {
      // Stored with the grantee: at their home, for a peer's. Not
      // indexed: not kept either
      const indexed = await indexGrantWith(config, {
        granteeId: p.granteeId as string,
        ownerId: teamId,
        appId: value.appId,
        permissionId: permissionId,
      });
      if (!indexed.success) {
        await appStores.permissions.delete(permissionId);
        res.status(502).json({ message: indexed.error.message });
        return;
      }
    }

    res.json({ id: permissionId });
  },
);

/**
 * Delete a permission from a team's app CollectionDB.
 * DELETE /teams/:teamId/permissions/:permissionId?appId=X
 */
export const deleteTeamPermission = createRestHandler(
  { schema: appIdQuerySchema, validateFrom: "query" },
  async ({ value, userId, stores, config, appData, req, res }) => {
    const teamId = req.params.teamId!;
    const permissionId = req.params.permissionId!;

    const team = sendResultOr404(
      res,
      await findTeam(stores, teamId, value.appId),
      "Team does not exist",
    );
    if (team === null) return;
    if (!isAdmin(team, userId)) {
      res
        .status(400)
        .send({ message: "Only team admins can manage permissions" });
      return;
    }
    const appError = appTeamDbError(team, value.appId);
    if (appError != null) {
      res.status(400).send({ message: appError });
      return;
    }

    const dbName = getDbName(teamId, value.appId);
    const appDb = sendResult(
      res,
      await appData.open(dbName, { createFor: teamId }),
    );
    if (appDb === null) return;
    const appStores = appDb.stores;

    // Delete associated granted_permissions: a peer's grantee's at its home
    const grant = { ownerId: teamId, appId: value.appId, permissionId };
    const had = sendNullable(
      res,
      await appStores.permissions.getById(permissionId),
    );
    if (had === undefined) return;
    const granteeId = had?.granteeId;
    const ungranted =
      granteeId != null && granteeId !== ""
        ? await unindexGrantWith(config, { granteeId, ...grant })
        : await stores.grantedPermissions.deleteEverywhere(grant);
    if (!ungranted.success) {
      res.status(500).json({ message: ungranted.error.message });
      return;
    }

    // Delete the permission
    if (
      sendResult(res, await appStores.permissions.delete(permissionId)) === null
    )
      return;

    res.json({ message: "Permission deleted" });
  },
);

/**
 * Get the default permissions for a team's app CollectionDB.
 * GET /teams/:teamId/permissions/defaults?appId=X
 */
export const getDefaultTeamPermissions = createRestHandler(
  { schema: appIdQuerySchema, validateFrom: "query" },
  async ({ value, userId, stores, req, res }) => {
    const teamId = req.params.teamId!;

    const team = sendResultOr404(
      res,
      await findTeam(stores, teamId, value.appId),
      "Team does not exist",
    );
    if (team === null) return;
    if (!isAdmin(team, userId)) {
      res
        .status(400)
        .send({ message: "Only team admins can manage permissions" });
      return;
    }
    const appError = appTeamDbError(team, value.appId);
    if (appError != null) {
      res.status(400).send({ message: appError });
      return;
    }

    res.json({ defaults: getDefaultPermissions(teamId) });
  },
);

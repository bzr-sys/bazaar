import { GranteeType } from "@bzr/bazaar-types";
import type { Result } from "../types/result.ts";
import { ok, err } from "../types/result.ts";
import {
  getDbName,
  isAppDb,
  metaCollectionName,
  reservedCollectionName,
} from "../db/names.ts";
import { filterError, setIds } from "../db/filter/filter.ts";
import { ErrorTypes, dbErrorToApiError } from "../errors/api.ts";
import { isAdmin } from "../utils/auth-checks.ts";
import type { PurchaseStore, TeamStore } from "../bazaar/types.ts";
import type { AppDb, OpenOptions } from "./types.ts";

export type PermissionTarget =
  | { collectionName: string; tableName?: undefined }
  | { tableName: string; collectionName?: undefined };

export type CheckPermissionsData = {
  appDb: AppDb;
  permissionFilter?: Record<string, unknown>;
  teamIds?: string[];
  groupIds?: string[];
};
export type CheckPermissionsResult = Result<CheckPermissionsData>;

export interface PermissionRequest {
  userId: string;
  appId: string;
  ownerId?: string;
  target: PermissionTarget;
  type: string;
  /** Create the DB if it doesn't exist; otherwise a blank stands in */
  create?: boolean;
}

/** Open options for a DB of `ownerId`: created, or a blank until a write */
function creating(req: PermissionRequest, ownerId: string): OpenOptions {
  return req.create === true ? { createFor: ownerId } : { blankFor: ownerId };
}

/** Purchase statuses that grant access through `$purchases`. */
const ACTIVE_PURCHASE_STATUSES = ["active", "trialing"];

/**
 * Product IDs of the user's active purchases in this app.
 * Replaces `$purchases` in permission filters.
 */
async function getPurchasedProductIds(
  purchases: Pick<PurchaseStore, "of">,
  userId: string,
  appId: string,
): Promise<Result<string[]>> {
  const result = await purchases.of(userId, {
    filter: { appId, status: { $in: ACTIVE_PURCHASE_STATUSES } },
  });
  if (!result.success) return err(dbErrorToApiError(result.error));
  return ok([...new Set(result.value.map((p) => p.productId))]);
}

/**
 * Resolve permissions for a user accessing a collection or table.
 *
 * `open` opens the app DB (socket: ref-counted, REST: not); the user's own
 * DB is created on first use.
 *
 * Returns { appDb, permissionFilter?, teamIds?, groupIds? } or { error }.
 */
export async function resolvePermissions(
  stores: {
    teams: Pick<TeamStore, "getById" | "memberOf">;
    purchases: Pick<PurchaseStore, "of">;
  },
  open: (dbName: string, opts: OpenOptions) => Promise<Result<AppDb>>,
  req: PermissionRequest,
): Promise<CheckPermissionsResult> {
  const { teams, purchases } = stores;
  const { userId, appId, target, ownerId } = req;
  const requiredPermissionType = req.type;
  const targetName = target.collectionName ?? target.tableName!;

  // Own CollectionDB — implicit full access
  if (ownerId == null || ownerId === "" || ownerId === userId) {
    const result = await open(getDbName(userId, appId), creating(req, userId));
    if (!result.success) return err(result.error);
    return ok({ appDb: result.value });
  }

  // Other user's CollectionDB
  const dbName = getDbName(ownerId, appId);

  // Check team exists
  const teamResult = await teams.getById(ownerId);
  if (!teamResult.success) return err(dbErrorToApiError(teamResult.error));
  if (!teamResult.value) {
    return err({
      type: ErrorTypes.TeamDoesNotExist,
      message: `No user/team with this ID exists`,
    });
  }

  // Open the app CollectionDB. Only the team's own people may create it, and
  // an app team's DB only exists inside that app
  const team = teamResult.value;
  const mayCreate =
    (team.admins.includes(userId) || team.members.includes(userId)) &&
    (team.kind !== "app" || isAppDb(ownerId, appId));
  const dbResult = await open(dbName, mayCreate ? creating(req, ownerId) : {});
  if (!dbResult.success) return err(dbResult.error);
  const appDb = dbResult.value;
  const db = appDb.db;

  // Check existence for collections only (tables are checked by their handlers)
  if (target.collectionName != null) {
    const listResult = await db.schema.listCollections();
    if (!listResult.success) {
      return err(
        dbErrorToApiError(listResult.error, "Error checking permissions"),
      );
    }
    if (
      !metaCollectionName(target.collectionName) &&
      !reservedCollectionName(target.collectionName) &&
      !listResult.value.includes(target.collectionName)
    ) {
      return err({
        type: ErrorTypes.CollectionDoesNotExist,
        message: `Collection ${target.collectionName} does not exist`,
      });
    }
  }

  // Resolve user's teams
  const myTeamsResult = await teams.memberOf(userId);
  if (!myTeamsResult.success)
    return err(dbErrorToApiError(myTeamsResult.error));
  const myTeams = myTeamsResult.value;
  const teamMatches = myTeams.map((t) => ({
    granteeType: GranteeType.TEAM,
    granteeId: t.id,
  }));
  const orgMatches = myTeams
    .filter((t) => t.primary && t.ownerType === "org")
    .map((t) => ({ granteeType: GranteeType.ORG, granteeId: t.id }));

  // Resolve user's groups in this DB (via stores)
  const appStores = appDb.stores;

  const myGroupsResult = await appStores.groups.getAll({
    filter: {
      members: { $contains: userId },
    },
  });
  if (!myGroupsResult.success)
    return err(dbErrorToApiError(myGroupsResult.error));
  const myGroups = myGroupsResult.value;
  const groupMatches = myGroups.map((g) => ({
    granteeType: GranteeType.GROUP,
    granteeId: g.id,
  }));

  // Query _permissions — match on the correct field (collectionName or tableName)
  const targetFilter: Record<string, unknown> =
    target.collectionName != null
      ? { collectionName: target.collectionName }
      : { tableName: target.tableName };

  const permResult = await appStores.permissions.getAll({
    filter: {
      ...targetFilter,
      types: { $contains: requiredPermissionType },
      $or: [
        { granteeType: GranteeType.USER, granteeId: userId },
        { granteeType: GranteeType.ANY },
        ...(isAdmin(teamResult.value, userId)
          ? [{ granteeType: GranteeType.ADMINS }]
          : []),
        ...orgMatches,
        ...teamMatches,
        ...groupMatches,
      ],
    },
  });
  if (!permResult.success) {
    const apiErr = dbErrorToApiError(
      permResult.error,
      "Error reading permissions",
    );
    if (permResult.error.type !== "DATABASE_NOT_FOUND") {
      apiErr.type = ErrorTypes.NoPermission;
    }
    return err(apiErr);
  }
  const permissions = permResult.value ?? [];

  if (permissions.length === 0) {
    return err({
      type: ErrorTypes.NoPermission,
      message: `No (${requiredPermissionType}) permissions set for this user and this ${target.collectionName != null ? "collection" : "table"} (${targetName})`,
    });
  }

  const permissionFilters: Record<string, unknown>[] = [];
  let invalid: string | null = null;
  for (const permission of permissions) {
    if (!permission.filter) {
      // unconditional permission
      return ok({ appDb });
    }
    // An invalid filter grants nothing
    const e = filterError(permission.filter, { tokens: true });
    if (e != null) {
      invalid ??= `Permission ${permission.id} has an invalid ${e}`;
      continue;
    }
    permissionFilters.push(permission.filter);
  }
  if (permissionFilters.length === 0) {
    return err({ type: ErrorTypes.NoPermission, message: invalid! });
  }

  const teamIds = myTeams.map((t) => t.id);
  const groupIds = myGroups.map((g) => g.id);
  let purchaseIds: string[] = [];
  if (JSON.stringify(permissionFilters).includes('"$purchases"')) {
    const purchaseIdsResult = await getPurchasedProductIds(
      purchases,
      userId,
      appId,
    );
    if (!purchaseIdsResult.success) return err(purchaseIdsResult.error);
    purchaseIds = purchaseIdsResult.value;
  }
  return ok({
    appDb,
    permissionFilter: setIds(
      { $or: permissionFilters },
      userId,
      teamIds,
      groupIds,
      purchaseIds,
    ) as Record<string, unknown>,
    teamIds,
    groupIds,
  });
}

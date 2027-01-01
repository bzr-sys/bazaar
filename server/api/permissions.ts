import Joi from "joi";

import { collectionNames } from "../db/names.ts";
import { ErrorTypes, dbErrorToApiError } from "../errors/api.ts";
import {
  permissionTypeValidation,
  appPathValidation,
  sendNotificationValidation,
  granteeTypeValidation,
  filterSchema,
} from "../errors/validation.ts";
import type {
  PermissionsListPayload,
  PermissionsCreatePayload,
  PermissionsDeletePayload,
} from "../types/payloads.ts";
import type { FilterObject } from "@bzr/bazaar-types";
import { GranteeType } from "@bzr/bazaar-types";
import { createHandler } from "./handler-factory.ts";
import {
  notifies,
  notifyPermissionGranted,
} from "../utils/permission-notifications.ts";
import { toolNotifyMessage } from "../tools/events.ts";
import type { TeamRecord } from "../types/db-records.ts";
import type { BazaarStores } from "../bazaar/stores.ts";
import type { ServerConfig } from "../types/config.ts";
import type { SharingNotification } from "@bzr/bazaar-types";
import { err, ok, type Result } from "../types/result.ts";
import { indexGrantWith, unindexGrantWith } from "../peer/grants.ts";

// ---------------------------------------------------------------------------
// Joi schemas
// ---------------------------------------------------------------------------

const permissionsListSchema = Joi.object<PermissionsListPayload>({
  query: Joi.object({
    collectionName: Joi.string(),
    tableName: Joi.string(),
    granteeType: granteeTypeValidation,
    granteeId: Joi.string(),
    type: permissionTypeValidation,
  }),
  ownerId: Joi.string(),
});

/** What a grantee is told of a grant */
export const notificationSchema = Joi.object({
  message: Joi.string().max(250),
  path: appPathValidation,
  push: Joi.boolean(),
  // Deprecated; always sent by SDKs before `path` and `push`. `sendMessage`
  // no longer emails
  createNotification: Joi.boolean(),
  sendMessage: sendNotificationValidation,
});

const permissionsCreateSchema = Joi.object<PermissionsCreatePayload>({
  permission: Joi.object({
    collectionName: Joi.string(),
    tableName: Joi.string(),
    granteeType: granteeTypeValidation.required(),
    granteeId: Joi.string(),
    types: Joi.array().items(permissionTypeValidation).required(),
    filter: filterSchema,
  }).xor("collectionName", "tableName"),
  notification: notificationSchema,
  ownerId: Joi.string(),
});

const permissionsDeleteSchema = Joi.object<PermissionsDeletePayload>({
  permissionId: Joi.string().required(),
  ownerId: Joi.string(),
});

// ---------------------------------------------------------------------------
// Shared
// ---------------------------------------------------------------------------

const permissionsTarget = { collectionName: collectionNames.permissions };

// ---------------------------------------------------------------------------
// Handlers
// ---------------------------------------------------------------------------

export const permissionsList = createHandler<PermissionsListPayload>(
  {
    schema: permissionsListSchema,
    event: "permissions:list",
    permissionType: "read",
    permissionTarget: permissionsTarget,
  },
  async ({ value, appStores, callback }) => {
    const { query = {} } = value;
    const { collectionName, granteeType, granteeId, type } = query;
    const tableName = (query as Record<string, unknown>).tableName as
      string | undefined;

    const filter: FilterObject = {};
    if (collectionName != null && collectionName !== "") {
      filter.collectionName = collectionName;
    }
    if (tableName != null && tableName !== "") {
      filter.tableName = tableName;
    }
    if (granteeType != null) {
      filter.granteeType = granteeType;
    }
    if (granteeId != null && granteeId !== "") {
      filter.granteeId = granteeId;
    }
    if (type != null) {
      filter.types = { $contains: type };
    }

    const getResult = await appStores.permissions.getAll({ filter });
    if (!getResult.success) {
      callback({
        error: dbErrorToApiError(getResult.error, "Error listing permissions"),
      });
      return;
    }
    callback({ data: getResult.value });
  },
);

/** The grantee's team, wherever it lives (a user's primary team has their ID) */
export async function granteeTeam(
  stores: BazaarStores,
  granteeId: string,
): Promise<Result<Pick<TeamRecord, "admins" | "members">>> {
  const found = await stores.teams.getMany([granteeId]);
  if (!found.success) {
    return err(dbErrorToApiError(found.error, "Error looking up grantee"));
  }
  const grantee = found.value.get(granteeId);
  if (grantee == null) {
    return err({
      type: ErrorTypes.TeamDoesNotExist,
      message: `Grantee with this ID does not exist.`,
    });
  }
  return ok(grantee);
}

/** Index a grant with its grantee, and tell them if asked */
export async function indexGrant(
  stores: BazaarStores,
  config: ServerConfig,
  grant: {
    granteeId: string;
    grantee: Pick<TeamRecord, "admins" | "members">;
    ownerId: string;
    appId: string;
    permissionId: string;
    callerId: string;
    notification?: SharingNotification;
  },
): Promise<Result<void>> {
  const { granteeId, ownerId, appId, permissionId, notification } = grant;
  // Stored with the grantee: at their home, for a peer's
  const inserted = await indexGrantWith(config, {
    granteeId,
    ownerId,
    appId,
    permissionId,
  });
  if (!inserted.success) {
    return err(
      dbErrorToApiError(inserted.error, "Error creating granted permission"),
    );
  }
  if (notification) {
    await notifyPermissionGranted({
      stores,
      config,
      ownerId,
      appId,
      callerId: grant.callerId,
      grantee: grant.grantee,
      notification,
    });
  }
  return ok(undefined);
}

/** A node's refusal as the SDK gets it */
const fromMain = (refusal: { status: number; message: string }) => ({
  type:
    refusal.status === 404
      ? ErrorTypes.TeamDoesNotExist
      : ErrorTypes.Unspecified,
  message: refusal.message,
});

export const permissionsCreate = createHandler<PermissionsCreatePayload>(
  {
    schema: permissionsCreateSchema,
    event: "permissions:create",
    permissionType: "insert",
    permissionTarget: permissionsTarget,
  },
  async ({ value, socket, appStores, stores, config, callback }) => {
    const { permission, notification } = value;
    const ownerId =
      value.ownerId == null || value.ownerId === ""
        ? socket.userId
        : value.ownerId;
    if (socket.toolGrantId != null && notifies(notification)) {
      callback({
        error: { type: ErrorTypes.NoPermission, message: toolNotifyMessage },
      });
      return;
    }

    // Build permission doc
    const p: Record<string, unknown> = {
      granteeType: permission.granteeType,
      types: permission.types,
      filter: permission.filter || {},
    };
    if (permission.collectionName != null) {
      p.collectionName = permission.collectionName;
    } else {
      p.tableName = (permission as Record<string, unknown>).tableName;
    }
    if (permission.granteeId != null && permission.granteeId !== "") {
      p.granteeId = permission.granteeId;
    }

    // A user, team or org: it must exist, and is told
    const realGrantee =
      permission.granteeType === GranteeType.USER ||
      permission.granteeType === GranteeType.ORG ||
      permission.granteeType === GranteeType.TEAM;
    // On a data node, main checks the grantee once the permission is here
    let grantee: Pick<TeamRecord, "admins" | "members"> | null = null;
    if (realGrantee && config.node == null) {
      const found = await granteeTeam(stores, permission.granteeId!);
      if (!found.success) {
        callback({ error: found.error });
        return;
      }
      grantee = found.value;
    }

    // Insert permission
    const insertResult = await appStores.permissions.insert(p);
    if (!insertResult.success) {
      callback({
        error: dbErrorToApiError(
          insertResult.error,
          "Error creating permission",
        ),
      });
      return;
    }
    const id = insertResult.value;

    if (realGrantee && config.node != null) {
      const granted = await config.node.grant({
        userId: socket.userId,
        appId: socket.appId,
        ownerId,
        permissionId: id,
        granteeId: permission.granteeId!,
        notification,
      });
      if (!granted.success) {
        // Not indexed: not kept either
        await appStores.permissions.delete(id);
        callback({ error: fromMain(granted.error) });
        return;
      }
    } else if (realGrantee) {
      const indexed = await indexGrant(stores, config, {
        granteeId: permission.granteeId!,
        grantee: grantee!,
        ownerId,
        appId: socket.appId,
        permissionId: id,
        callerId: socket.userId,
        notification,
      });
      if (!indexed.success) {
        // Not indexed (e.g. a peer's user's home is down): not kept either
        await appStores.permissions.delete(id);
        callback({ error: indexed.error });
        return;
      }
    }
    callback({ id });
  },
);

export const permissionsDelete = createHandler<PermissionsDeletePayload>(
  {
    schema: permissionsDeleteSchema,
    event: "permissions:delete",
    permissionType: "delete",
    permissionTarget: permissionsTarget,
  },
  async ({ value, socket, appStores, stores, config, callback }) => {
    let { permissionId, ownerId } = value;

    // Verify the permission exists and is accessible under the scoped store
    const existingResult = await appStores.permissions.getById(permissionId);
    if (!existingResult.success) {
      callback({
        error: dbErrorToApiError(existingResult.error, "Permission denied"),
      });
      return;
    }
    if (!existingResult.value) {
      callback({
        error: {
          type: ErrorTypes.BadRequest,
          message: "Permission does not exist",
        },
      });
      return;
    }

    if (ownerId == null || ownerId === "") {
      ownerId = socket.userId;
    }
    // delete all associated granted permissions, stored with the grantee
    const granteeId = existingResult.value.granteeId;
    const grant = { ownerId, appId: socket.appId, permissionId };
    const hasGrantee = granteeId != null && granteeId !== "";
    if (config.node != null) {
      // On a data node: the index is on main
      const ungranted = await config.node.ungrant({
        ...grant,
        ...(hasGrantee && { granteeId }),
      });
      if (!ungranted.success) {
        callback({ error: fromMain(ungranted.error) });
        return;
      }
    } else {
      const deleteGrantedResult = hasGrantee
        ? await unindexGrantWith(config, { granteeId, ...grant })
        : await stores.grantedPermissions.deleteEverywhere(grant);
      if (!deleteGrantedResult.success) {
        callback({
          error: dbErrorToApiError(
            deleteGrantedResult.error,
            "Error deleting granted permissions",
          ),
        });
        return;
      }
    }

    // delete permission
    const deleteResult = await appStores.permissions.delete(permissionId);
    if (!deleteResult.success) {
      callback({
        error: dbErrorToApiError(
          deleteResult.error,
          "Error deleting permission",
        ),
      });
      return;
    }
    callback({ message: `Permission deleted` });
  },
);

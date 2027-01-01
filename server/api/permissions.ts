import Joi from "joi";

import { collectionNames } from "../db/names.ts";
import { checkStorageQuota } from "../db/lifecycle/quota.ts";
import type { ScopedAppDb } from "../appdata/index.ts";
import type { DbError } from "../types/db-error.ts";
import { diffRules } from "../utils/rule-grants.ts";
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
  PermissionsApplyPayload,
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

const permissionsCreateSchema = Joi.object<PermissionsCreatePayload>({
  permission: Joi.object({
    collectionName: Joi.string(),
    tableName: Joi.string(),
    granteeType: granteeTypeValidation.required(),
    granteeId: Joi.string(),
    types: Joi.array().items(permissionTypeValidation).required(),
    filter: filterSchema,
  }).xor("collectionName", "tableName"),
  notification: Joi.object({
    message: Joi.string().max(250),
    path: appPathValidation,
    push: Joi.boolean(),
    // Deprecated; always sent by SDKs before `path` and `push`. `sendMessage`
    // no longer emails
    createNotification: Joi.boolean(),
    sendMessage: sendNotificationValidation,
  }),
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

export const permissionsCreate = createHandler<PermissionsCreatePayload>(
  {
    schema: permissionsCreateSchema,
    event: "permissions:create",
    permissionType: "insert",
    permissionTarget: permissionsTarget,
  },
  async ({ value, socket, appStores, stores, config, callback }) => {
    let { permission, ownerId } = value;
    const { notification } = value;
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

    // Validate grantee exists (for user/team/org)
    const realGrantee =
      permission.granteeType === GranteeType.USER ||
      permission.granteeType === GranteeType.ORG ||
      permission.granteeType === GranteeType.TEAM;
    let grantee: Pick<TeamRecord, "admins" | "members"> | null = null;
    if (realGrantee) {
      // Wherever it lives; a user's primary team has their ID
      const granteeResult = await stores.teams.getMany([permission.granteeId!]);
      if (!granteeResult.success) {
        callback({
          error: dbErrorToApiError(
            granteeResult.error,
            "Error looking up grantee",
          ),
        });
        return;
      }
      grantee = granteeResult.value.get(permission.granteeId!) ?? null;
      if (!grantee) {
        callback({
          error: {
            type: ErrorTypes.TeamDoesNotExist,
            message: `Grantee with this ID does not exist.`,
          },
        });
        return;
      }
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
    p.id = insertResult.value;

    // Track granted permission + notify
    if (realGrantee) {
      if (ownerId == null || ownerId === "") {
        ownerId = socket.userId;
      }
      // Stored with the grantee
      const grantInsertResult = await stores.grantedPermissions.insert({
        granteeId: p.granteeId as string,
        ownerId: ownerId,
        appId: socket.appId,
        permissionId: p.id as string,
      });
      if (!grantInsertResult.success) {
        callback({
          error: dbErrorToApiError(
            grantInsertResult.error,
            "Error creating granted permission",
          ),
        });
        return;
      }

      if (notification) {
        await notifyPermissionGranted({
          stores,
          config,
          ownerId,
          appId: socket.appId,
          callerId: socket.userId,
          grantee: grantee!,
          notification,
        });
      }
    }
    callback({ id: p.id as string });
  },
);

export const permissionsDelete = createHandler<PermissionsDeletePayload>(
  {
    schema: permissionsDeleteSchema,
    event: "permissions:delete",
    permissionType: "delete",
    permissionTarget: permissionsTarget,
  },
  async ({ value, socket, appStores, stores, callback }) => {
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
    const deleteGrantedResult =
      granteeId != null && granteeId !== ""
        ? await stores.grantedPermissions.deleteOf(granteeId, grant)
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

// ---------------------------------------------------------------------------
// Apply: an app's rules
// ---------------------------------------------------------------------------

const ruleGrantSchema = Joi.object({
  granteeType: granteeTypeValidation.required(),
  granteeId: Joi.string(),
  types: Joi.array().items(permissionTypeValidation).min(1).required(),
  filter: filterSchema,
});

const permissionsApplySchema = Joi.object<PermissionsApplyPayload>({
  rules: Joi.object({
    collections: Joi.object()
      .pattern(Joi.string(), Joi.array().items(ruleGrantSchema))
      .required(),
    retire: Joi.array().items(
      ruleGrantSchema.keys({ collectionName: Joi.string().required() }),
    ),
  }).required(),
  dryRun: Joi.boolean(),
  ownerId: Joi.string(),
});

/** Grantees stored with a granted permission: a user, team or org */
const isRealGrantee = (t: GranteeType) =>
  t === GranteeType.USER || t === GranteeType.ORG || t === GranteeType.TEAM;

/**
 * Make the named collections' grants match the rules: create the collections
 * and rule grants missing, then delete rule grants no longer in them, copies
 * of rule grants, and retired grants. Grants users made stay. Needs
 * `_permissions` read to compare; writes need `_permissions` insert and
 * delete, and `_meta_db` insert to create a collection. Answers what changed,
 * or with `refused` what would.
 */
export const permissionsApply = createHandler<PermissionsApplyPayload>(
  {
    schema: permissionsApplySchema,
    event: "permissions:apply",
    permissionType: "read",
    permissionTarget: permissionsTarget,
  },
  async ({ value, socket, appStores, db, stores, config, callback }) => {
    const ownerId =
      value.ownerId != null && value.ownerId !== ""
        ? value.ownerId
        : socket.userId;
    const owner = <G extends { granteeId?: string }>(g: G): G =>
      g.granteeId === "$owner" ? { ...g, granteeId: ownerId } : g;
    const rules = {
      collections: Object.fromEntries(
        Object.entries(value.rules.collections).map(([name, grants]) => [
          name,
          grants.map(owner),
        ]),
      ),
      retire: (value.rules.retire ?? []).map(owner),
    };

    // Each user, team or org a rule names exists
    const granteeIds = [
      ...new Set(
        Object.values(rules.collections)
          .flat()
          .filter((g) => isRealGrantee(g.granteeType))
          .map((g) => g.granteeId ?? ""),
      ),
    ];
    if (granteeIds.length > 0) {
      const found = await stores.teams.getMany(granteeIds);
      if (!found.success) {
        callback({
          error: dbErrorToApiError(found.error, "Error looking up grantee"),
        });
        return;
      }
      const missing = granteeIds.find((id) => !found.value.has(id));
      if (missing != null) {
        callback({
          error: {
            type: ErrorTypes.TeamDoesNotExist,
            message: `Grantee ${missing} does not exist.`,
          },
        });
        return;
      }
    }

    const names = [
      ...new Set([
        ...Object.keys(rules.collections),
        ...rules.retire.map((g) => g.collectionName),
      ]),
    ];
    const [existing, collections] = await Promise.all([
      appStores.permissions.getAll({
        filter: { collectionName: { $in: names } },
      }),
      db.schema.listCollections(),
    ]);
    if (!existing.success || !collections.success) {
      const e = !existing.success ? existing.error : collections.error;
      callback({
        error: dbErrorToApiError(e as DbError, "Error reading grants"),
      });
      return;
    }
    const diff = diffRules(rules, existing.value, collections.value);
    const changes =
      diff.create.length + diff.delete.length + diff.collections.length;
    const report = (refused?: string) => ({
      data: {
        upToDate: changes === 0 || (refused == null && value.dryRun !== true),
        created: diff.create,
        deleted: diff.delete,
        collections: diff.collections,
        ...(refused != null ? { refused } : {}),
      },
    });
    if (value.dryRun === true || changes === 0) {
      callback(report());
      return;
    }

    // Opened once for each access it needs: refused, nothing changes
    const needs = [
      diff.collections.length > 0 && { on: collectionNames.db, type: "insert" },
      diff.create.length > 0 && {
        on: collectionNames.permissions,
        type: "insert",
      },
      diff.delete.length > 0 && {
        on: collectionNames.permissions,
        type: "delete",
      },
    ].filter((n) => n !== false);
    const opened: Record<string, ScopedAppDb> = {};
    for (const { on, type } of needs) {
      const result = await config.appData.openFor({
        userId: socket.userId,
        appId: socket.appId,
        ownerId: value.ownerId,
        target: { collectionName: on },
        type,
        caller: { type: "socket", socketId: socket.id },
      });
      if (!result.success) {
        callback(report(result.error.message));
        return;
      }
      opened[`${on}:${type}`] = result.value;
    }
    if (diff.collections.length > 0) {
      const space = await checkStorageQuota(
        stores,
        socket.userId,
        value.ownerId,
        {
          bytes: Buffer.byteLength(JSON.stringify(diff.collections)),
          appData: config.appData,
        },
      );
      if (!space.success) {
        callback({ error: space.error });
        return;
      }
    }

    // A write a filter on `_permissions` refuses ends it; what's done stays
    const stop = (e: DbError, message: string) => {
      const apiError = dbErrorToApiError(e, message);
      callback(
        apiError.type === ErrorTypes.NoPermission
          ? report(apiError.message)
          : { error: apiError },
      );
    };
    const metaDb = opened[`${collectionNames.db}:insert`];
    for (const name of diff.collections) {
      const created = await metaDb!.db.schema.createCollection(name);
      if (!created.success)
        return stop(created.error, "Error creating collection");
    }
    // New grants first: nobody loses access meanwhile
    const inserter = opened[`${collectionNames.permissions}:insert`];
    for (const p of diff.create) {
      const inserted = await inserter!.stores.permissions.insert({ ...p });
      // Another tab applied it first
      if (!inserted.success && inserted.error.type === "DUPLICATE_ID") continue;
      if (!inserted.success)
        return stop(inserted.error, "Error creating permission");
      if (isRealGrantee(p.granteeType)) {
        const tracked = await stores.grantedPermissions.insert({
          granteeId: p.granteeId!,
          ownerId,
          appId: socket.appId,
          permissionId: p.id,
        });
        if (!tracked.success) {
          return stop(tracked.error, "Error creating granted permission");
        }
      }
    }
    const deleter = opened[`${collectionNames.permissions}:delete`];
    for (const p of diff.delete) {
      const deleted = await deleter!.stores.permissions.delete(p.id);
      if (!deleted.success) {
        // Another tab deleted it first
        const gone = await appStores.permissions.getById(p.id);
        if (gone.success && gone.value == null) continue;
        return stop(deleted.error, "Error deleting permission");
      }
      const grant = { ownerId, appId: socket.appId, permissionId: p.id };
      const untracked =
        p.granteeId != null && p.granteeId !== ""
          ? await stores.grantedPermissions.deleteOf(p.granteeId, grant)
          : await stores.grantedPermissions.deleteEverywhere(grant);
      if (!untracked.success) {
        return stop(untracked.error, "Error deleting granted permissions");
      }
    }
    callback(report());
  },
);

import Joi from "joi";
import { uuidv4 } from "uuidv7";

import { collectionNames } from "../db/names.ts";
import { ErrorTypes, dbErrorToApiError } from "../errors/api.ts";
import { permissionTypeValidation } from "../errors/validation.ts";
import type { FilterObject, GrantedPermissionsQuery } from "@bzr/bazaar-types";
import type {
  GrantedPermissionsListPayload,
  GrantedPermissionsSubscribePayload,
  GrantedPermissionsDeletePayload,
} from "../types/payloads.ts";
import { createHandler, refuseOverSubscriptionCap } from "./handler-factory.ts";
import { permissionOnNode } from "../node/main.ts";

// ---------------------------------------------------------------------------
// Joi schemas
// ---------------------------------------------------------------------------

const grantedPermissionsQuerySchema = {
  query: Joi.object({
    collectionName: Joi.string(),
    ownerId: Joi.string(),
    type: permissionTypeValidation,
  }).default({}),
  ownerId: Joi.string(),
  // Shipped bazaar-js sent the query object itself (`{ collectionName }`).
  collectionName: Joi.string(),
  type: permissionTypeValidation,
};

const grantedPermissionsListSchema = Joi.object<GrantedPermissionsListPayload>(
  grantedPermissionsQuerySchema,
);

const grantedPermissionsSubscribeSchema =
  Joi.object<GrantedPermissionsSubscribePayload>(grantedPermissionsQuerySchema);

const grantedPermissionsDeleteSchema =
  Joi.object<GrantedPermissionsDeletePayload>({
    grantedPermissionId: Joi.string().required(),
    ownerId: Joi.string(),
  });

// ---------------------------------------------------------------------------
// Shared
// ---------------------------------------------------------------------------

const permissionsTarget = { collectionName: collectionNames.permissions };

/** Old clients put query fields on the payload; nested `query` wins when set. */
function queryFromPayload(
  value: GrantedPermissionsListPayload,
): GrantedPermissionsQuery {
  const query: GrantedPermissionsQuery = { ...(value.query ?? {}) };
  if (
    (query.collectionName == null || query.collectionName === "") &&
    value.collectionName != null &&
    value.collectionName !== ""
  ) {
    query.collectionName = value.collectionName;
  }
  if (query.type == null && value.type != null) {
    query.type = value.type;
  }
  return query;
}

// ---------------------------------------------------------------------------
// Handlers
// ---------------------------------------------------------------------------

export const grantedPermissionsList =
  createHandler<GrantedPermissionsListPayload>(
    {
      schema: grantedPermissionsListSchema,
      event: "granted_permissions:list",
      permissionType: "read",
      permissionTarget: permissionsTarget,
    },
    async ({ value, socket, stores, config, callback }) => {
      let { ownerId } = value;
      const query = queryFromPayload(value);

      if (ownerId == null || ownerId === "") {
        ownerId = socket.userId;
      }

      // GrantedPermission filter
      const filter: FilterObject = {};
      if (query.ownerId != null && query.ownerId !== "") {
        filter.ownerId = query.ownerId;
      }

      const getGrantedResult = await stores.grantedPermissions.of(ownerId, {
        filter: { appId: socket.appId, ...filter },
      });
      if (!getGrantedResult.success) {
        callback({
          error: dbErrorToApiError(
            getGrantedResult.error,
            "Error listing granted permissions",
          ),
        });
        return;
      }
      const grantedPermissions = getGrantedResult.value;

      const grantedWithPermissions = [];
      for (const p of grantedPermissions) {
        // In the owner's app DB
        const permResult = await stores.grantedPermissions.permission(p);
        // Its owner's data may be on a data node
        const permission = permResult.success
          ? (permResult.value ?? (await permissionOnNode(config, p)))
          : null;
        // TODO if (!permission){clean up granted permission}
        if (permission != null) {
          // Permission filter
          if (
            query.collectionName != null &&
            query.collectionName !== "" &&
            permission.collectionName !== query.collectionName
          ) {
            continue;
          }
          if (query.type != null && !permission.types.includes(query.type)) {
            continue;
          }

          p.permission = permission;
          grantedWithPermissions.push(p);
        }
      }

      callback({ data: grantedWithPermissions });
    },
  );

/**
 * grantedPermissionsSubscribe uses createHandler for validation and permissions but
 * handles the subscription manually because cursor.each contains async
 * CollectionDB lookups that don't fit the subscription factory pattern.
 */
export const grantedPermissionsSubscribe =
  createHandler<GrantedPermissionsSubscribePayload>(
    {
      schema: grantedPermissionsSubscribeSchema,
      event: "granted_permissions:subscribe",
      permissionType: "read",
      permissionTarget: permissionsTarget,
    },
    async ({ value, socket, stores, config, callback }) => {
      let { ownerId } = value;
      const query = queryFromPayload(value);

      if (ownerId == null || ownerId === "") {
        ownerId = socket.userId;
      }

      // GrantedPermission filter
      const filter: FilterObject = {};
      if (query.ownerId != null && query.ownerId !== "") {
        filter.ownerId = query.ownerId;
      }

      const subscribeResult = await stores.grantedPermissions.subscribe(
        ownerId,
        { filter: { appId: socket.appId, ...filter } },
      );
      if (!subscribeResult.success) {
        callback({
          error: dbErrorToApiError(
            subscribeResult.error,
            "Error subscribing to granted permissions",
          ),
        });
        return;
      }
      const cursor = subscribeResult.value;
      if (refuseOverSubscriptionCap(socket, cursor, callback)) return;
      const subscriptionHandle = uuidv4();

      cursor.each((err, changes) => {
        if (changes != null) {
          void (async () => {
            if (changes.newDoc) {
              const ref = {
                ownerId: changes.newDoc.ownerId as string,
                appId: changes.newDoc.appId as string,
                permissionId: changes.newDoc.permissionId as string,
              };
              const permResult =
                await stores.grantedPermissions.permission(ref);
              // Its owner's data may be on a data node
              const permission = permResult.success
                ? (permResult.value ?? (await permissionOnNode(config, ref)))
                : null;

              if (permission != null) {
                // Permission filter
                if (
                  query.collectionName != null &&
                  query.collectionName !== "" &&
                  permission.collectionName !== query.collectionName
                ) {
                  return;
                }
                if (
                  query.type != null &&
                  !permission.types.includes(query.type)
                ) {
                  return;
                }

                changes.newDoc.permission = permission;
              }
            }
            socket.emit(subscriptionHandle, changes);
          })();
        }
      });

      socket.changefeeds[subscriptionHandle] = cursor;
      callback({ data: subscriptionHandle });
    },
  );

export const grantedPermissionsDelete =
  createHandler<GrantedPermissionsDeletePayload>(
    {
      schema: grantedPermissionsDeleteSchema,
      event: "granted_permissions:delete",
      permissionType: "delete",
      permissionTarget: permissionsTarget,
    },
    async ({ value, socket, stores, callback }) => {
      let { grantedPermissionId, ownerId } = value;

      if (ownerId == null || ownerId === "") {
        ownerId = socket.userId;
      }

      const getResult =
        await stores.grantedPermissions.getById(grantedPermissionId);
      if (!getResult.success) {
        callback({
          error: dbErrorToApiError(
            getResult.error,
            "Error deleting granted permission",
          ),
        });
        return;
      }
      const data = getResult.value;
      if (!data || data.granteeId !== ownerId || data.appId !== socket.appId) {
        callback({
          error: {
            type: ErrorTypes.BadRequest,
            message: `Could not find this granted permission.`,
          },
        });
        return;
      }

      // TODO Get permission, check if link, if so, lower limit?

      const deleteResult = await stores.grantedPermissions.delete(data);
      if (!deleteResult.success) {
        callback({
          error: dbErrorToApiError(
            deleteResult.error,
            "Error deleting granted permission",
          ),
        });
        return;
      }
      callback({ message: `Deleted granted permission` });
    },
  );

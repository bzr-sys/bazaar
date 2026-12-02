import type {
  ServerConfig,
  BazaarSocket,
  ApiCallback,
} from "../types/index.ts";
import Joi from "joi";
import { uuidv4 } from "uuidv7";

import { GranteeType } from "@bzr/bazaar-types";
import { collectionNames } from "../db/names.ts";
import { ErrorTypes, dbErrorToApiError } from "../errors/api.ts";
import {
  validatePayload,
  permissionTypeValidation,
  filterSchema,
} from "../errors/validation.ts";
import type {
  LinksListPayload,
  LinksSubscribePayload,
  LinksCreatePayload,
  LinksDeletePayload,
} from "../types/payloads.ts";
import type { LinkRecord } from "../types/db-records.ts";
import { createHandler, refuseOverSubscriptionCap } from "./handler-factory.ts";

// ---------------------------------------------------------------------------
// Joi schemas
// ---------------------------------------------------------------------------

const linksQuerySchema = Joi.object({
  query: Joi.object({
    collectionName: Joi.string(),
    type: permissionTypeValidation,
  }),
  ownerId: Joi.string(),
});

const linksCreateSchema = Joi.object({
  permission: Joi.object({
    collectionName: Joi.string().required(),
    types: Joi.array().items(permissionTypeValidation).required(),
    filter: filterSchema,
  }),
  description: Joi.string().max(30).allow("").default(""),
  limit: Joi.number().default(1),
  ownerId: Joi.string(),
});

const linksDeleteSchema = Joi.object({
  linkId: Joi.string().required(),
});

// ---------------------------------------------------------------------------
// Shared
// ---------------------------------------------------------------------------

const permissionsTarget = { collectionName: collectionNames.permissions };

/**
 * Whether a `_permissions` filter lets the caller see this link. Its ID
 * activates the permission, so a link is as good as the grant it holds.
 */
function linkAllowed(
  allowsNew: (doc: Record<string, unknown>) => boolean,
  link: { permission?: unknown },
): boolean {
  return allowsNew({
    ...(link.permission as LinkRecord["permission"]),
    granteeType: GranteeType.USER,
  });
}

// ---------------------------------------------------------------------------
// Handlers
// ---------------------------------------------------------------------------

export const linksList = createHandler<LinksListPayload>(
  {
    schema: linksQuerySchema,
    event: "links:list",
    permissionType: "read",
    permissionTarget: permissionsTarget,
    checkReservedName: (v) => {
      const cn = v.query?.collectionName;
      return cn != null && cn !== "" ? cn : undefined;
    },
  },
  async ({ value, socket, stores, allowsNew, callback }) => {
    let { query = {}, ownerId } = value;
    const { collectionName, type } = query;

    if (ownerId == null || ownerId === "") {
      ownerId = socket.userId;
    }

    const listResult = await stores.links.of(ownerId, {
      filter: { appId: socket.appId },
    });
    if (!listResult.success) {
      callback({
        error: dbErrorToApiError(listResult.error, "Error listing links"),
      });
      return;
    }

    let links = listResult.value.filter((l) => linkAllowed(allowsNew, l));

    // Manually filter since nested properties cannot be filtered in a query
    if (collectionName != null && collectionName !== "") {
      links = links.filter(
        (l) => l.permission.collectionName === collectionName,
      );
    }
    if (type != null) {
      links = links.filter((l) => l.permission.types.includes(type));
    }

    callback({ data: links });
  },
);

export const linksSubscribe = createHandler<LinksSubscribePayload>(
  {
    schema: linksQuerySchema,
    event: "links:subscribe",
    permissionType: "read",
    permissionTarget: permissionsTarget,
    checkReservedName: (v) => {
      const cn = v.query?.collectionName;
      return cn != null && cn !== "" ? cn : undefined;
    },
  },
  async ({ value, socket, stores, allowsNew, callback }) => {
    let { query = {}, ownerId } = value;
    const { collectionName, type } = query;

    if (ownerId == null || ownerId === "") {
      ownerId = socket.userId;
    }

    const subResult = await stores.links.subscribe(ownerId, {
      filter: { appId: socket.appId },
    });
    if (!subResult.success) {
      callback({
        error: dbErrorToApiError(subResult.error, "Error subscribing to links"),
      });
      return;
    }
    const cursor = subResult.value;
    if (refuseOverSubscriptionCap(socket, cursor, callback)) return;
    const subscriptionHandle = uuidv4();

    cursor.each((err, changes) => {
      if (changes != null) {
        if (
          (changes.newDoc && !linkAllowed(allowsNew, changes.newDoc)) ||
          (changes.oldDoc && !linkAllowed(allowsNew, changes.oldDoc))
        ) {
          return;
        }
        // Manually filter since nested properties cannot be filtered in a query
        if (collectionName != null && collectionName !== "") {
          if (
            (changes.newDoc &&
              (changes.newDoc.permission as Record<string, unknown>)
                .collectionName !== collectionName) ||
            (changes.oldDoc &&
              (changes.oldDoc.permission as Record<string, unknown>)
                .collectionName !== collectionName)
          ) {
            return;
          }
        }
        if (type != null) {
          if (
            (changes.newDoc &&
              !(
                changes.newDoc.permission as Record<string, unknown[]>
              ).types!.includes(type)) ||
            (changes.oldDoc &&
              !(
                changes.oldDoc.permission as Record<string, unknown[]>
              ).types!.includes(type))
          ) {
            return;
          }
        }
        socket.emit(subscriptionHandle, changes);
      }
    });

    socket.changefeeds[subscriptionHandle] = cursor;
    callback({ data: subscriptionHandle });
  },
);

export const linksCreate = createHandler<LinksCreatePayload>(
  {
    schema: linksCreateSchema,
    event: "links:create",
    permissionType: "insert",
    permissionTarget: permissionsTarget,
    checkReservedName: (v) => v.permission.collectionName,
  },
  async ({ value, socket, stores, allowsNew, callback }) => {
    let { permission, description, limit, ownerId } = value;

    if (ownerId == null || ownerId === "") {
      ownerId = socket.userId;
    }

    const linkPermission = {
      collectionName: permission.collectionName,
      types: permission.types,
      filter: permission.filter || {},
    } as LinkRecord["permission"];
    // The link grants this when activated, which only checks the link. So it's
    // checked here, as `permissions:create` checks what it inserts.
    if (!linkAllowed(allowsNew, { permission: linkPermission })) {
      callback({
        error: {
          type: ErrorTypes.NoPermission,
          message: "Link permission does not match permission filter",
        },
      });
      return;
    }

    const link: Partial<LinkRecord> & Pick<LinkRecord, "ownerId"> = {
      ownerId: ownerId,
      appId: socket.appId,
      permission: linkPermission,
      description: description,
      limit: limit,
      users: [],
    };

    const insertResult = await stores.links.insert(link);
    if (!insertResult.success) {
      callback({
        error: dbErrorToApiError(insertResult.error, "Error creating link"),
      });
      return;
    }
    link.id = insertResult.value;
    callback({ data: link });
  },
);

/**
 * linksDelete cannot use createHandler because the ownerId for the permission
 * check comes from a CollectionDB lookup (the link's ownerId), not from the payload.
 */
export const linksDelete = function (config: ServerConfig) {
  const { stores, appData } = config;
  return async function (
    this: BazaarSocket,
    payload: unknown,
    callback: ApiCallback,
  ) {
    const socket = this;

    const value = validatePayload<LinksDeletePayload>(
      linksDeleteSchema,
      payload,
      callback,
      "links:delete",
    );
    if (!value) return;

    const { linkId } = value;

    const getResult = await stores.links.getById(linkId);
    if (!getResult.success) {
      callback({
        error: dbErrorToApiError(getResult.error, "Error deleting link"),
      });
      return;
    }
    const link = getResult.value;
    if (!link || link.appId !== socket.appId) {
      callback({
        error: {
          type: ErrorTypes.BadRequest,
          message: `Could not find this link.`,
        },
      });
      return;
    }

    const result = await appData.openFor({
      caller: { type: "socket", socketId: socket.id },
      userId: socket.userId,
      appId: socket.appId,
      ownerId: link.ownerId,
      target: { collectionName: collectionNames.permissions },
      type: "delete",
    });
    if (!result.success) {
      callback({ error: result.error });
      return;
    }
    if (!linkAllowed(result.value.allowsNew, link)) {
      callback({
        error: {
          type: ErrorTypes.NoPermission,
          message: "Link permission does not match permission filter",
        },
      });
      return;
    }

    const deleteResult = await stores.links.delete(link);
    if (!deleteResult.success) {
      callback({
        error: dbErrorToApiError(deleteResult.error, "Error deleting link"),
      });
      return;
    }
    callback({ message: `Deleted link successfully` });
  };
};

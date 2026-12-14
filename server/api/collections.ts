import Joi from "joi";

import { reservedCollectionName, collectionNames } from "../db/names.ts";
import { ErrorTypes, dbErrorToApiError } from "../errors/api.ts";
import type {
  CollectionsCreatePayload,
  CollectionsDropPayload,
  CollectionsListPayload,
} from "../types/payloads.ts";
import { createHandler } from "./handler-factory.ts";

// ---------------------------------------------------------------------------
// Joi schemas
// ---------------------------------------------------------------------------

const collectionsCreateSchema = Joi.object<CollectionsCreatePayload>({
  collectionName: Joi.string().required(),
  ownerId: Joi.string(),
});

const collectionsDropSchema = Joi.object<CollectionsDropPayload>({
  collectionName: Joi.string().required(),
  ownerId: Joi.string(),
});

const collectionsListSchema = Joi.object<CollectionsListPayload>({
  ownerId: Joi.string(),
});

// ---------------------------------------------------------------------------
// Shared
// ---------------------------------------------------------------------------

const metaDbTarget = { collectionName: collectionNames.db };

// ---------------------------------------------------------------------------
// Handlers
// ---------------------------------------------------------------------------

export const collectionsCreate = createHandler<CollectionsCreatePayload>(
  {
    schema: collectionsCreateSchema,
    event: "collections:create",
    permissionType: "insert",
    permissionTarget: metaDbTarget,
    checkReservedName: (v) => v.collectionName,
    checkStorageQuota: true,
  },
  async ({ value, db, callback }) => {
    const { collectionName } = value;

    const createResult = await db.schema.createCollection(collectionName);
    if (!createResult.success) {
      callback({
        error: dbErrorToApiError(
          createResult.error,
          "Error creating collection",
        ),
      });
      return;
    }
    if (!createResult.value) {
      callback({
        error: {
          type: ErrorTypes.AlreadyExists,
          message: "Collection already exists",
        },
      });
      return;
    }

    callback({ message: `Created collection: ${collectionName}` });
  },
);

export const collectionsDrop = createHandler<CollectionsDropPayload>(
  {
    schema: collectionsDropSchema,
    event: "collections:drop",
    permissionType: "delete",
    permissionTarget: metaDbTarget,
    checkReservedName: (v) => v.collectionName,
  },
  async ({ value, db, appStores, callback }) => {
    const { collectionName } = value;

    const dropResult = await db.schema.dropCollection(collectionName);
    if (!dropResult.success) {
      callback({
        error: dbErrorToApiError(
          dropResult.error,
          `Error dropping collection: ${collectionName}`,
        ),
      });
      return;
    }

    // Delete permissions for dropped collection
    const deletePermsResult = await appStores.permissions.deleteAll({
      filter: { collectionName },
    });
    if (!deletePermsResult.success) {
      callback({
        error: dbErrorToApiError(
          deletePermsResult.error,
          "Error deleting associated permissions after dropping collection",
        ),
      });
      return;
    }
    callback({ message: `Dropped collection: ${collectionName}` });
  },
);

export const collectionsList = createHandler<CollectionsListPayload>(
  {
    schema: collectionsListSchema,
    event: "collections:list",
    permissionType: "read",
    permissionTarget: metaDbTarget,
  },
  async ({ db, callback }) => {
    const listResult = await db.schema.listCollections();
    if (!listResult.success) {
      callback({
        error: dbErrorToApiError(
          listResult.error,
          "Could not list collections",
        ),
      });
      return;
    }
    const collectionNamesList = listResult.value.filter(
      (name) => !reservedCollectionName(name),
    );
    callback({ data: collectionNamesList });
  },
);

import { dbErrorToApiError } from "../errors/api.ts";
import { setCurrentTime } from "../db/filter/filter.ts";
import Joi from "joi";
import { filterSchema } from "../errors/validation.ts";
import type {
  CollectionGetOnePayload,
  CollectionGetAllPayload,
  CollectionSubscribeOnePayload,
  CollectionSubscribeAllPayload,
  CollectionInsertOnePayload,
  CollectionUpdateOnePayload,
  CollectionReplaceOnePayload,
  CollectionDeleteOnePayload,
  CollectionDeleteAllPayload,
} from "../types/payloads.ts";
import { createHandler, createSubscriptionHandler } from "./handler-factory.ts";

// ---------------------------------------------------------------------------
// Joi schemas
// ---------------------------------------------------------------------------

const collectionGetOneSchema = Joi.object<CollectionGetOnePayload>({
  collectionName: Joi.string().required(),
  docId: Joi.string().required(),
  ownerId: Joi.string(),
});

const collectionGetAllSchema = Joi.object<CollectionGetAllPayload>({
  collectionName: Joi.string().required(),
  orderBy: Joi.object().pattern(
    Joi.string(),
    Joi.string().valid("asc", "desc"),
  ),
  startOffset: Joi.number(),
  endOffset: Joi.number(),
  filter: filterSchema,
  ownerId: Joi.string(),
});

const collectionSubscribeOneSchema = Joi.object<CollectionSubscribeOnePayload>({
  collectionName: Joi.string().required(),
  docId: Joi.string().required(),
  ownerId: Joi.string(),
});

const collectionSubscribeAllSchema = Joi.object<CollectionSubscribeAllPayload>({
  collectionName: Joi.string().required(),
  filter: filterSchema,
  ownerId: Joi.string(),
});

const collectionInsertOneSchema = Joi.object<CollectionInsertOnePayload>({
  collectionName: Joi.string().required(),
  doc: Joi.object().required(),
  ownerId: Joi.string(),
});

const collectionUpdateOneSchema = Joi.object<CollectionUpdateOnePayload>({
  collectionName: Joi.string().required(),
  docId: Joi.string().required(),
  doc: Joi.object().required(),
  ownerId: Joi.string(),
});

const collectionReplaceOneSchema = Joi.object<CollectionReplaceOnePayload>({
  collectionName: Joi.string().required(),
  docId: Joi.string().required(),
  doc: Joi.object().required(),
  ownerId: Joi.string(),
});

const collectionDeleteOneSchema = Joi.object<CollectionDeleteOnePayload>({
  collectionName: Joi.string().required(),
  docId: Joi.string().required(),
  ownerId: Joi.string(),
});

const collectionDeleteAllSchema = Joi.object<CollectionDeleteAllPayload>({
  collectionName: Joi.string().required(),
  filter: filterSchema,
  ownerId: Joi.string(),
});

// ---------------------------------------------------------------------------
// Shared options
// ---------------------------------------------------------------------------

const collectionTarget = (v: { collectionName: string }) => ({
  collectionName: v.collectionName,
});
const checkName = (v: { collectionName: string }) => v.collectionName;

// ---------------------------------------------------------------------------
// Handlers
// ---------------------------------------------------------------------------

export const collectionGetOne = createHandler<CollectionGetOnePayload>(
  {
    schema: collectionGetOneSchema,
    event: "collection:getOne",
    permissionType: "read",
    permissionTarget: collectionTarget,
    checkReservedName: checkName,
  },
  async ({ value, db, callback }) => {
    const getResult = await db.getOne(value.collectionName, value.docId);
    if (!getResult.success) {
      callback({
        error: dbErrorToApiError(getResult.error, "Error getting doc"),
      });
      return;
    }
    callback({ data: getResult.value });
  },
);

export const collectionGetAll = createHandler<CollectionGetAllPayload>(
  {
    schema: collectionGetAllSchema,
    event: "collection:getAll",
    permissionType: "read",
    permissionTarget: collectionTarget,
    checkReservedName: checkName,
  },
  async ({ value, db, callback }) => {
    const { collectionName } = value;

    const getAllResult = await db.getAll(collectionName, value);
    if (!getAllResult.success) {
      callback({
        error: dbErrorToApiError(
          getAllResult.error,
          `Error getting collection ${collectionName}`,
        ),
      });
      return;
    }
    callback({ data: getAllResult.value });
  },
);

export const collectionSubscribeOne =
  createSubscriptionHandler<CollectionSubscribeOnePayload>(
    {
      schema: collectionSubscribeOneSchema,
      event: "collection:subscribeOne",
      permissionType: "read",
      permissionTarget: collectionTarget,
      checkReservedName: checkName,
    },
    async ({ value, db }) => {
      return db.subscribeOne(value.collectionName, value.docId);
    },
  );

export const collectionSubscribeAll =
  createSubscriptionHandler<CollectionSubscribeAllPayload>(
    {
      schema: collectionSubscribeAllSchema,
      event: "collection:subscribeAll",
      permissionType: "read",
      permissionTarget: collectionTarget,
      checkReservedName: checkName,
    },
    async ({ value, db }) => {
      const { collectionName } = value;

      return db.subscribeAll(collectionName, value);
    },
  );

export const collectionInsertOne = createHandler<CollectionInsertOnePayload>(
  {
    schema: collectionInsertOneSchema,
    event: "collection:insertOne",
    permissionType: "insert",
    permissionTarget: collectionTarget,
    checkReservedName: checkName,
    checkStorageQuota: true,
  },
  async ({ value, db, callback }) => {
    let { collectionName, doc } = value;
    doc = setCurrentTime(doc)!;

    const insertResult = await db.insertOne(collectionName, doc);
    if (!insertResult.success) {
      callback({
        error: dbErrorToApiError(insertResult.error, "Error inserting doc"),
      });
      return;
    }
    callback({ id: insertResult.value });
  },
);

export const collectionUpdateOne = createHandler<CollectionUpdateOnePayload>(
  {
    schema: collectionUpdateOneSchema,
    event: "collection:updateOne",
    permissionType: "update",
    permissionTarget: collectionTarget,
    checkReservedName: checkName,
    checkStorageQuota: true,
  },
  async ({ value, db, callback }) => {
    let { collectionName, docId, doc } = value;

    // Enforce correct document id
    doc.id = docId;

    doc = setCurrentTime(doc)!;
    const updateResult = await db.updateOne(collectionName, doc);
    if (!updateResult.success) {
      callback({
        error: dbErrorToApiError(updateResult.error, "Error updating doc"),
      });
      return;
    }
    callback({ message: "Updated doc successfully" });
  },
);

export const collectionReplaceOne = createHandler<CollectionReplaceOnePayload>(
  {
    schema: collectionReplaceOneSchema,
    event: "collection:replaceOne",
    permissionType: "update",
    permissionTarget: collectionTarget,
    checkReservedName: checkName,
    checkStorageQuota: true,
  },
  async ({ value, db, callback }) => {
    let { collectionName, docId, doc } = value;

    // Enforce correct document id
    doc.id = docId;

    doc = setCurrentTime(doc)!;
    const replaceResult = await db.replaceOne(collectionName, doc);
    if (!replaceResult.success) {
      callback({
        error: dbErrorToApiError(replaceResult.error, "Error replacing doc"),
      });
      return;
    }
    callback({ message: "Replaced doc successfully" });
  },
);

export const collectionDeleteOne = createHandler<CollectionDeleteOnePayload>(
  {
    schema: collectionDeleteOneSchema,
    event: "collection:deleteOne",
    permissionType: "delete",
    permissionTarget: collectionTarget,
    checkReservedName: checkName,
  },
  async ({ value, db, callback }) => {
    const { collectionName, docId } = value;

    const deleteOneResult = await db.deleteOne(collectionName, docId);
    if (!deleteOneResult.success) {
      callback({
        error: dbErrorToApiError(
          deleteOneResult.error,
          `Error deleting from ${collectionName}`,
        ),
      });
      return;
    }
    callback({ message: `Deleted doc from ${collectionName} successfully` });
  },
);

export const collectionDeleteAll = createHandler<CollectionDeleteAllPayload>(
  {
    schema: collectionDeleteAllSchema,
    event: "collection:deleteAll",
    permissionType: "delete",
    permissionTarget: collectionTarget,
    checkReservedName: checkName,
  },
  async ({ value, db, callback }) => {
    const { collectionName } = value;

    const deleteAllResult = await db.deleteAll(collectionName, value);
    if (!deleteAllResult.success) {
      callback({
        error: dbErrorToApiError(
          deleteAllResult.error,
          `Error deleting from ${collectionName}`,
        ),
      });
      return;
    }
    callback({
      message: `Deleted all data from ${collectionName} successfully`,
    });
  },
);

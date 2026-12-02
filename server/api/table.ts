/**
 * Socket.IO handlers for table row CRUD and subscriptions.
 * Events: v1:table:getOne, getAll, insertOne, updateOne, replaceOne, deleteOne, deleteAll,
 *         subscribeOne, subscribeAll, unsubscribe (reuses common unsubscribe)
 */
import { dbErrorToApiError } from "../errors/api.ts";
import { invalidRow } from "../types/db-error.ts";
import Joi from "joi";
import { filterSchema } from "../errors/validation.ts";
import type {
  TableGetOnePayload,
  TableGetAllPayload,
  TableInsertOnePayload,
  TableUpdateOnePayload,
  TableDeleteOnePayload,
  TableDeleteAllPayload,
  TableSubscribeOnePayload,
  TableSubscribeAllPayload,
} from "../types/payloads.ts";
import {
  createTableHandler,
  createTableSubscriptionHandler,
} from "./handler-factory.ts";

// ---------------------------------------------------------------------------
// Joi schemas
// ---------------------------------------------------------------------------

const tableGetOneSchema = Joi.object<TableGetOnePayload>({
  tableName: Joi.string().required(),
  rowId: Joi.string().required(),
  ownerId: Joi.string(),
});

const tableGetAllSchema = Joi.object<TableGetAllPayload>({
  tableName: Joi.string().required(),
  select: Joi.array().items(Joi.string()),
  orderBy: Joi.object().pattern(
    Joi.string(),
    Joi.string().valid("asc", "desc"),
  ),
  startOffset: Joi.number(),
  endOffset: Joi.number(),
  limit: Joi.number(),
  filter: filterSchema,
  ownerId: Joi.string(),
});

const tableInsertOneSchema = Joi.object<TableInsertOnePayload>({
  tableName: Joi.string().required(),
  row: Joi.object().required(),
  ownerId: Joi.string(),
});

const tableUpdateOneSchema = Joi.object<TableUpdateOnePayload>({
  tableName: Joi.string().required(),
  rowId: Joi.string().required(),
  row: Joi.object().required(),
  ownerId: Joi.string(),
});

const tableDeleteOneSchema = Joi.object<TableDeleteOnePayload>({
  tableName: Joi.string().required(),
  rowId: Joi.string().required(),
  ownerId: Joi.string(),
});

const tableDeleteAllSchema = Joi.object<TableDeleteAllPayload>({
  tableName: Joi.string().required(),
  filter: filterSchema,
  ownerId: Joi.string(),
});

const tableSubscribeOneSchema = Joi.object<TableSubscribeOnePayload>({
  tableName: Joi.string().required(),
  rowId: Joi.string().required(),
  ownerId: Joi.string(),
});

const tableSubscribeAllSchema = Joi.object<TableSubscribeAllPayload>({
  tableName: Joi.string().required(),
  filter: filterSchema,
  ownerId: Joi.string(),
});

// ---------------------------------------------------------------------------
// Shared options
// ---------------------------------------------------------------------------

const tableTarget = (v: { tableName: string }) => ({
  tableName: v.tableName,
});
const checkName = (v: { tableName: string }) => v.tableName;

// ---------------------------------------------------------------------------
// Handlers
// ---------------------------------------------------------------------------

export const tableGetOne = createTableHandler<TableGetOnePayload>(
  {
    schema: tableGetOneSchema,
    event: "table:getOne",
    permissionType: "read",
    permissionTarget: tableTarget,
    checkReservedName: checkName,
  },
  async ({ value, tableDb, callback }) => {
    const getResult = await tableDb.getById(value.tableName, value.rowId);
    if (!getResult.success) {
      callback({
        error: dbErrorToApiError(getResult.error, "Error getting row"),
      });
      return;
    }
    callback({ data: getResult.value });
  },
);

export const tableGetAll = createTableHandler<TableGetAllPayload>(
  {
    schema: tableGetAllSchema,
    event: "table:getAll",
    permissionType: "read",
    permissionTarget: tableTarget,
    checkReservedName: checkName,
  },
  async ({ value, tableDb, callback }) => {
    const { tableName, filter, select } = value;

    const endOffset =
      value.limit != null
        ? (value.startOffset ?? 0) + value.limit
        : value.endOffset;

    // An end before the start is an empty page, as for collections
    const limit =
      endOffset != null
        ? Math.max(0, endOffset - (value.startOffset ?? 0))
        : undefined;
    const offset = value.startOffset;

    const getAllResult = await tableDb.query(tableName, {
      where: filter,
      orderBy: value.orderBy,
      limit,
      offset,
      select,
    });
    if (!getAllResult.success) {
      callback({
        error: dbErrorToApiError(getAllResult.error, "Error getting rows"),
      });
      return;
    }
    callback({ data: getAllResult.value });
  },
);

export const tableInsertOne = createTableHandler<TableInsertOnePayload>(
  {
    schema: tableInsertOneSchema,
    event: "table:insertOne",
    permissionType: "insert",
    permissionTarget: tableTarget,
    checkReservedName: checkName,
    checkStorageQuota: true,
  },
  async ({ value, tableDb, callback }) => {
    const { tableName, row } = value;

    const insertResult = await tableDb.insert(tableName, row);
    if (!insertResult.success) {
      callback({
        error: dbErrorToApiError(insertResult.error, "Error inserting row"),
      });
      return;
    }
    callback({ id: insertResult.value });
  },
);

export const tableUpdateOne = createTableHandler<TableUpdateOnePayload>(
  {
    schema: tableUpdateOneSchema,
    event: "table:updateOne",
    permissionType: "update",
    permissionTarget: tableTarget,
    checkReservedName: checkName,
    checkStorageQuota: true,
  },
  async ({ value, tableDb, callback }) => {
    const { tableName, rowId, row } = value;

    const updateResult = await tableDb.update(tableName, rowId, row);
    if (!updateResult.success) {
      callback({
        error: dbErrorToApiError(updateResult.error, "Error updating row"),
      });
      return;
    }
    callback({ message: "Updated row successfully" });
  },
);

export const tableReplaceOne = createTableHandler<TableUpdateOnePayload>(
  {
    schema: tableUpdateOneSchema,
    event: "table:replaceOne",
    permissionType: "update",
    permissionTarget: tableTarget,
    checkReservedName: checkName,
    checkStorageQuota: true,
  },
  async ({ value, tableDb, callback }) => {
    const { tableName, rowId, row } = value;

    if ("id" in row && row.id !== rowId) {
      callback({
        error: dbErrorToApiError(
          invalidRow("row.id can't change"),
          "Error replacing row",
        ),
      });
      return;
    }

    // `update` replaces, it doesn't create: a missing row stays missing
    const existing = await tableDb.getById(tableName, rowId);
    if (!existing.success) {
      callback({
        error: dbErrorToApiError(existing.error, "Error replacing row"),
      });
      return;
    }
    if (existing.value == null) {
      callback({ message: "Replaced row successfully" });
      return;
    }

    const replaceResult = await tableDb.upsert(tableName, {
      ...row,
      id: rowId,
    });
    if (!replaceResult.success) {
      callback({
        error: dbErrorToApiError(replaceResult.error, "Error replacing row"),
      });
      return;
    }
    callback({ message: "Replaced row successfully" });
  },
);

export const tableDeleteOne = createTableHandler<TableDeleteOnePayload>(
  {
    schema: tableDeleteOneSchema,
    event: "table:deleteOne",
    permissionType: "delete",
    permissionTarget: tableTarget,
    checkReservedName: checkName,
  },
  async ({ value, tableDb, callback }) => {
    const { tableName, rowId } = value;

    const deleteResult = await tableDb.delete(tableName, rowId);
    if (!deleteResult.success) {
      callback({
        error: dbErrorToApiError(deleteResult.error, "Error deleting row"),
      });
      return;
    }
    callback({ message: "Deleted row successfully" });
  },
);

export const tableDeleteAll = createTableHandler<TableDeleteAllPayload>(
  {
    schema: tableDeleteAllSchema,
    event: "table:deleteAll",
    permissionType: "delete",
    permissionTarget: tableTarget,
    checkReservedName: checkName,
  },
  async ({ value, tableDb, callback }) => {
    const { tableName, filter } = value;

    const deleteAllResult = await tableDb.deleteWhere(tableName, {
      where: filter,
    });
    if (!deleteAllResult.success) {
      callback({
        error: dbErrorToApiError(deleteAllResult.error, "Error deleting rows"),
      });
      return;
    }
    callback({ message: `Deleted all rows from ${tableName} successfully` });
  },
);

export const tableSubscribeOne =
  createTableSubscriptionHandler<TableSubscribeOnePayload>(
    {
      schema: tableSubscribeOneSchema,
      event: "table:subscribeOne",
      permissionType: "read",
      permissionTarget: tableTarget,
      checkReservedName: checkName,
    },
    async ({ value, tableDb }) => {
      return tableDb.subscribe(value.tableName, {
        where: { id: { $eq: value.rowId } },
      });
    },
  );

export const tableSubscribeAll =
  createTableSubscriptionHandler<TableSubscribeAllPayload>(
    {
      schema: tableSubscribeAllSchema,
      event: "table:subscribeAll",
      permissionType: "read",
      permissionTarget: tableTarget,
      checkReservedName: checkName,
    },
    async ({ value, tableDb }) => {
      const { tableName, filter } = value;

      return tableDb.subscribe(tableName, { where: filter });
    },
  );

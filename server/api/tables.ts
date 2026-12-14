/**
 * Socket.IO handlers for tables DDL and schema migrations.
 * Events: v1:tables:create, drop, list, describe, addColumn, removeColumn, renameColumn, alterColumn
 */
import { collectionNames } from "../db/names.ts";
import { ErrorTypes, dbErrorToApiError } from "../errors/api.ts";
import Joi from "joi";
import { validateColumnDef } from "../utils/table-validator.ts";
import type {
  TablesCreatePayload,
  TablesDropPayload,
  TablesListPayload,
  TablesDescribePayload,
  TablesAddColumnPayload,
  TablesRemoveColumnPayload,
  TablesRenameColumnPayload,
  TablesAlterColumnPayload,
} from "../types/payloads.ts";
import type { ColumnDef } from "@bzr/bazaar-types";
import { createTableHandler } from "./handler-factory.ts";

// ---------------------------------------------------------------------------
// Joi schemas
// ---------------------------------------------------------------------------

const columnDefSchema = Joi.object({
  name: Joi.string().required(),
  type: Joi.string()
    .valid("string", "number", "boolean", "datetime", "json")
    .required(),
  required: Joi.boolean(),
  default: Joi.any(),
});

const tablesCreateSchema = Joi.object<TablesCreatePayload>({
  tableName: Joi.string().required(),
  columns: Joi.array().items(columnDefSchema).min(1).required(),
  ownerId: Joi.string(),
});

const tablesDropSchema = Joi.object<TablesDropPayload>({
  tableName: Joi.string().required(),
  ownerId: Joi.string(),
});

const tablesListSchema = Joi.object<TablesListPayload>({
  ownerId: Joi.string(),
});

const tablesDescribeSchema = Joi.object<TablesDescribePayload>({
  tableName: Joi.string().required(),
  ownerId: Joi.string(),
});

const tablesAddColumnSchema = Joi.object<TablesAddColumnPayload>({
  tableName: Joi.string().required(),
  column: columnDefSchema.required(),
  ownerId: Joi.string(),
});

const tablesRemoveColumnSchema = Joi.object<TablesRemoveColumnPayload>({
  tableName: Joi.string().required(),
  columnName: Joi.string().required(),
  ownerId: Joi.string(),
});

const tablesRenameColumnSchema = Joi.object<TablesRenameColumnPayload>({
  tableName: Joi.string().required(),
  oldName: Joi.string().required(),
  newName: Joi.string().required(),
  ownerId: Joi.string(),
});

const tablesAlterColumnSchema = Joi.object<TablesAlterColumnPayload>({
  tableName: Joi.string().required(),
  columnName: Joi.string().required(),
  changes: Joi.object({
    type: Joi.string().valid("string", "number", "boolean", "datetime", "json"),
    required: Joi.boolean(),
    default: Joi.any(),
  }).required(),
  ownerId: Joi.string(),
});

// ---------------------------------------------------------------------------
// Shared
// ---------------------------------------------------------------------------

const metaDbTarget = { collectionName: collectionNames.db };

// ---------------------------------------------------------------------------
// Handlers
// ---------------------------------------------------------------------------

export const tablesCreate = createTableHandler<TablesCreatePayload>(
  {
    schema: tablesCreateSchema,
    event: "tables:create",
    permissionType: "insert",
    permissionTarget: metaDbTarget,
    checkReservedName: (v) => v.tableName,
    checkStorageQuota: true,
  },
  async ({ value, tableDb, callback }) => {
    const columns = value.columns as ColumnDef[];

    // Validate all column definitions
    for (const col of columns) {
      const colResult = validateColumnDef(col);
      if (!colResult.success) {
        callback({ error: colResult.error });
        return;
      }
    }

    const createResult = await tableDb.schema.createTable(
      value.tableName,
      columns,
    );
    if (!createResult.success) {
      callback({
        error: dbErrorToApiError(createResult.error, "Error creating table"),
      });
      return;
    }
    if (!createResult.value) {
      callback({
        error: {
          type: ErrorTypes.AlreadyExists,
          message: "Table already exists",
        },
      });
      return;
    }
    callback({ message: `Created table: ${value.tableName}` });
  },
);

export const tablesDrop = createTableHandler<TablesDropPayload>(
  {
    schema: tablesDropSchema,
    event: "tables:drop",
    permissionType: "delete",
    permissionTarget: metaDbTarget,
    checkReservedName: (v) => v.tableName,
  },
  async ({ value, tableDb, callback }) => {
    const dropResult = await tableDb.schema.dropTable(value.tableName);
    if (!dropResult.success) {
      callback({
        error: dbErrorToApiError(dropResult.error, "Error dropping table"),
      });
      return;
    }
    callback({ message: `Dropped table: ${value.tableName}` });
  },
);

export const tablesList = createTableHandler<TablesListPayload>(
  {
    schema: tablesListSchema,
    event: "tables:list",
    permissionType: "read",
    permissionTarget: metaDbTarget,
  },
  async ({ tableDb, callback }) => {
    const listResult = await tableDb.schema.listTables();
    if (!listResult.success) {
      callback({
        error: dbErrorToApiError(listResult.error, "Could not list tables"),
      });
      return;
    }
    callback({ data: listResult.value });
  },
);

export const tablesDescribe = createTableHandler<TablesDescribePayload>(
  {
    schema: tablesDescribeSchema,
    event: "tables:describe",
    permissionType: "read",
    permissionTarget: metaDbTarget,
  },
  async ({ value, tableDb, callback }) => {
    const descResult = await tableDb.schema.describeTable(value.tableName);
    if (!descResult.success) {
      callback({
        error: dbErrorToApiError(descResult.error, "Error describing table"),
      });
      return;
    }
    if (!descResult.value) {
      callback({
        error: {
          type: ErrorTypes.CollectionDoesNotExist,
          message: `Table "${value.tableName}" does not exist`,
        },
      });
      return;
    }
    callback({ data: descResult.value });
  },
);

export const tablesAddColumn = createTableHandler<TablesAddColumnPayload>(
  {
    schema: tablesAddColumnSchema,
    event: "tables:addColumn",
    permissionType: "update",
    permissionTarget: metaDbTarget,
  },
  async ({ value, tableDb, callback }) => {
    const column = value.column as ColumnDef;
    const colResult = validateColumnDef(column);
    if (!colResult.success) {
      callback({ error: colResult.error });
      return;
    }

    const addResult = await tableDb.schema.addColumn(value.tableName, column);
    if (!addResult.success) {
      callback({
        error: dbErrorToApiError(addResult.error, "Error adding column"),
      });
      return;
    }
    callback({
      message: `Added column "${value.column.name}" to "${value.tableName}"`,
    });
  },
);

export const tablesRemoveColumn = createTableHandler<TablesRemoveColumnPayload>(
  {
    schema: tablesRemoveColumnSchema,
    event: "tables:removeColumn",
    permissionType: "update",
    permissionTarget: metaDbTarget,
  },
  async ({ value, tableDb, callback }) => {
    const removeResult = await tableDb.schema.removeColumn(
      value.tableName,
      value.columnName,
    );
    if (!removeResult.success) {
      callback({
        error: dbErrorToApiError(removeResult.error, "Error removing column"),
      });
      return;
    }
    callback({
      message: `Removed column "${value.columnName}" from "${value.tableName}"`,
    });
  },
);

export const tablesRenameColumn = createTableHandler<TablesRenameColumnPayload>(
  {
    schema: tablesRenameColumnSchema,
    event: "tables:renameColumn",
    permissionType: "update",
    permissionTarget: metaDbTarget,
  },
  async ({ value, tableDb, callback }) => {
    const renameResult = await tableDb.schema.renameColumn(
      value.tableName,
      value.oldName,
      value.newName,
    );
    if (!renameResult.success) {
      callback({
        error: dbErrorToApiError(renameResult.error, "Error renaming column"),
      });
      return;
    }
    callback({
      message: `Renamed column "${value.oldName}" to "${value.newName}" in "${value.tableName}"`,
    });
  },
);

export const tablesAlterColumn = createTableHandler<TablesAlterColumnPayload>(
  {
    schema: tablesAlterColumnSchema,
    event: "tables:alterColumn",
    permissionType: "update",
    permissionTarget: metaDbTarget,
  },
  async ({ value, tableDb, callback }) => {
    const alterResult = await tableDb.schema.alterColumn(
      value.tableName,
      value.columnName,
      value.changes as Partial<ColumnDef>,
    );
    if (!alterResult.success) {
      callback({
        error: dbErrorToApiError(alterResult.error, "Error altering column"),
      });
      return;
    }
    callback({
      message: `Altered column "${value.columnName}" in "${value.tableName}"`,
    });
  },
);

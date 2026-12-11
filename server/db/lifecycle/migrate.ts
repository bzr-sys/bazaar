import { collectionNames, auditTableNames } from "../names.ts";
import type { CollectionDB } from "../collection/types.ts";
import type { TableDB } from "../table/types.ts";
import type { ColumnDef } from "@bzr/bazaar-types";
import { GranteeType } from "@bzr/bazaar-types";
import type { Result } from "../../types/result.ts";
import { ok, err } from "../../types/result.ts";
import type { DbError } from "../../types/db-error.ts";
import { withTables, type Tables } from "../../bazaar/schemas.ts";

/**
 * Returns the 7 default permission records seeded into every app CollectionDB.
 */
export function getDefaultPermissions(
  ownerId: string,
): Record<string, unknown>[] {
  return [
    {
      collectionName: collectionNames.db,
      granteeType: GranteeType.TEAM,
      granteeId: ownerId,
      types: ["read"],
      filter: {},
    },
    {
      collectionName: collectionNames.db,
      granteeType: GranteeType.ADMINS,
      types: ["read", "insert", "update", "delete"],
      filter: {},
    },
    {
      collectionName: collectionNames.permissions,
      granteeType: GranteeType.TEAM,
      granteeId: ownerId,
      types: ["read"],
      filter: {},
    },
    {
      collectionName: collectionNames.permissions,
      granteeType: GranteeType.ADMINS,
      types: ["read", "insert", "update", "delete"],
      filter: {},
    },
    {
      collectionName: collectionNames.groups,
      granteeType: GranteeType.TEAM,
      granteeId: ownerId,
      types: ["insert"],
      filter: {},
    },
    {
      collectionName: collectionNames.groups,
      granteeType: GranteeType.ANY,
      types: ["read", "update", "delete"],
      filter: { members: { $contains: "$user" } },
    },
    {
      collectionName: collectionNames.files,
      granteeType: GranteeType.TEAM,
      granteeId: ownerId,
      types: ["read", "insert", "update", "delete"],
      filter: {},
    },
  ];
}

/**
 * Bring the bazaar tables up to date: create missing tables and columns, and
 * indices. Handles are filled by `fillDirectory`.
 */
export async function migrateBazaar(
  db: TableDB,
  tables: Tables = withTables(),
): Promise<Result<void, DbError>> {
  for (const [name, columns] of Object.entries(tables.schemas)) {
    const created = await db.schema.createTable(name, columns);
    if (!created.success) return created;
    if (!created.value) {
      const added = await addMissingColumns(db, name, columns);
      if (!added.success) return added;
    }
  }

  for (const [name, indices] of Object.entries(tables.indices)) {
    for (const index of indices) {
      const result = await db.schema.createIndex(
        name,
        index.name,
        index.columns,
        { unique: index.unique === true, contains: index.contains === true },
      );
      if (!result.success) return err(tableError(name, result.error));
    }
  }
  return ok(undefined);
}

function tableError(table: string, e: DbError): DbError {
  return { ...e, message: `Bazaar table \`${table}\`: ${e.message}` };
}

/** Add columns the schema has and the table lacks. Never drops or alters. */
async function addMissingColumns(
  db: TableDB,
  name: string,
  columns: ColumnDef[],
): Promise<Result<void, DbError>> {
  const existing = await db.schema.describeTable(name);
  if (!existing.success) return existing;
  const have = new Set((existing.value ?? []).map((c) => c.name));
  for (const column of columns) {
    if (have.has(column.name)) continue;
    const added = await db.schema.addColumn(name, column);
    if (!added.success) return err(tableError(name, added.error));
  }
  return ok(undefined);
}

/**
 * CollectionDB-agnostic app database migration.
 * db is already the specific app CollectionDB instance.
 * ownerId is needed for default permissions (granteeId).
 */
export async function migrateAppDB(
  db: CollectionDB,
  ownerId: string,
): Promise<Result<void, DbError>> {
  const groupsResult = await db.schema.createCollection(collectionNames.groups);
  if (!groupsResult.success) return err(groupsResult.error);

  const permsColResult = await db.schema.createCollection(
    collectionNames.permissions,
  );
  if (!permsColResult.success) return err(permsColResult.error);
  if (permsColResult.value) {
    const perms = getDefaultPermissions(ownerId);
    for (const perm of perms) {
      // Fixed IDs: a blank (`AppData`) lists the ones its DB will have
      const id = `default${perm.collectionName as string}-${perm.granteeType as string}`;
      const insertResult = await db.insertOne(collectionNames.permissions, {
        id,
        ...perm,
      });
      if (!insertResult.success) return err(insertResult.error);
    }
  }

  // Create files collection
  const filesResult = await db.schema.createCollection(collectionNames.files);
  if (!filesResult.success) return err(filesResult.error);

  // Create table migration history collection
  const migrationsResult = await db.schema.createCollection(
    collectionNames.tableMigrations,
  );
  if (!migrationsResult.success) return err(migrationsResult.error);

  if (db.setIndices) {
    await db.setIndices(collectionNames.groups, {});
    await db.setIndices(collectionNames.permissions, {});
    await db.setIndices(collectionNames.tableMigrations, {
      tableName: "tableName",
    });
  }
  return ok(undefined);
}

/**
 * Audit CollectionDB migration.
 * Creates the audit_logs SQL table via the TableDB interface.
 */
export async function migrateAuditDb(
  tableDb: TableDB,
): Promise<Result<void, DbError>> {
  const columns: ColumnDef[] = [
    { name: "ts", type: "datetime", required: true },
    { name: "sink", type: "string", required: true },
    { name: "actorId", type: "string", required: true },
    { name: "actorIp", type: "string" },
    { name: "appId", type: "string" },
    { name: "ownerId", type: "string" },
    { name: "orgId", type: "string" },
    { name: "source", type: "string", required: true },
    { name: "event", type: "string", required: true },
    { name: "category", type: "string", required: true },
    { name: "collectionName", type: "string" },
    { name: "docId", type: "string" },
    { name: "success", type: "boolean", required: true },
    { name: "errorType", type: "string" },
    { name: "metadata", type: "json" },
    { name: "retentionDays", type: "number", required: true },
    { name: "offloaded", type: "boolean", required: true, default: false },
  ];

  // createTable is idempotent — returns false if already exists
  const result = await tableDb.schema.createTable(
    auditTableNames.audit_logs,
    columns,
  );
  if (!result.success) return err(result.error);
  return ok(undefined);
}

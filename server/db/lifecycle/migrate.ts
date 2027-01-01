import { collectionNames, auditTableNames } from "../names.ts";
import type { CollectionDB } from "../collection/types.ts";
import type { TableDB } from "../table/types.ts";
import type { ColumnDef } from "@bzr/bazaar-types";
import { GranteeType } from "@bzr/bazaar-types";
import type { Result } from "../../types/result.ts";
import { ok, err } from "../../types/result.ts";
import type { DbError } from "../../types/db-error.ts";
import { withTables, type Tables } from "../../bazaar/schemas.ts";
import { hashSecret } from "../../utils/secret-hash.ts";
import { sessionIdleMs } from "../../oauth2/model.ts";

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
  const hashed = await hashSessionTokens(db);
  if (!hashed.success) return hashed;
  // Dashboard logins are sessions: logging out everywhere deletes them
  const versions = await dropColumn(db, collectionNames.users, "tokenVersion");
  if (!versions.success) return versions;
  // App logins have no scopes: an app reaches what it is and is granted
  for (const column of ["scope", "scopes"]) {
    const scopes = await dropColumn(
      db,
      collectionNames.app_authorizations,
      column,
    );
    if (!scopes.success) return scopes;
  }
  // A peer's user has no email here (peer/login.ts)
  const emails = await optionalColumn(db, collectionNames.users, "email");
  if (!emails.success) return emails;
  const swapped = await dropSwappedTokens(db);
  if (!swapped.success) return swapped;
  // Tools log in with sessions: their grants from before end, and they log in again
  const dropped = await db.schema.dropTable(collectionNames.tool_grants);
  if (!dropped.success) return dropped;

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

/**
 * Sessions once kept their tokens in plain text (`accessToken`,
 * `refreshToken`): store their hashes, then drop those columns. Each also
 * ends within the idle time from now, as a new one would (it lasted 365
 * days): a copy in an old backup dies unless used. Safe to stop and run
 * again: a row is changed only while it has no hash.
 */
async function hashSessionTokens(db: TableDB): Promise<Result<void, DbError>> {
  const table = collectionNames.sessions;
  const described = await db.schema.describeTable(table);
  if (!described.success) return described;
  const plain = ["accessToken", "refreshToken"].filter((c) =>
    (described.value ?? []).some((d) => d.name === c),
  );
  if (plain.length === 0) return ok(undefined);
  const rows = await db.query<Record<string, unknown>>(table);
  if (!rows.success) return rows;
  const latest = Date.now() + sessionIdleMs(true);
  for (const row of rows.value) {
    if (row.accessTokenHash != null) continue;
    const hashOf = (v: unknown) =>
      typeof v === "string" && v !== "" ? hashSecret(v) : null;
    const ends =
      row.accessTokenExpiresAt == null
        ? latest
        : new Date(row.accessTokenExpiresAt as string | Date).getTime();
    const updated = await db.update(table, row.id as string, {
      accessTokenHash: hashOf(row.accessToken),
      refreshTokenHash: hashOf(row.refreshToken),
      accessTokenExpiresAt: new Date(Math.min(ends, latest)),
    });
    if (!updated.success) return err(tableError(table, updated.error));
  }
  for (const column of plain) {
    const removed = await db.schema.removeColumn(table, column);
    if (!removed.success) return err(tableError(table, removed.error));
  }
  return ok(undefined);
}

/**
 * App tokens tools once swapped for (`toolGrantId` on their session): with
 * the swap gone they'd pass as app logins, past their grant's checks. Delete
 * them, then drop their columns. Safe to stop and run again.
 */
async function dropSwappedTokens(db: TableDB): Promise<Result<void, DbError>> {
  const table = collectionNames.sessions;
  const described = await db.schema.describeTable(table);
  if (!described.success) return described;
  if (!(described.value ?? []).some((d) => d.name === "toolGrantId")) {
    return ok(undefined);
  }
  const rows = await db.query<Record<string, unknown>>(table);
  if (!rows.success) return rows;
  for (const row of rows.value) {
    if (row.toolGrantId == null) continue;
    const deleted = await db.delete(table, row.id as string);
    if (!deleted.success) return err(tableError(table, deleted.error));
  }
  for (const column of ["toolGrantId", "readOnly"]) {
    const dropped = await dropColumn(db, table, column);
    if (!dropped.success) return dropped;
  }
  return ok(undefined);
}

/** Drop a column a table no longer has, if it's still there */
async function dropColumn(
  db: TableDB,
  table: string,
  column: string,
): Promise<Result<void, DbError>> {
  const described = await db.schema.describeTable(table);
  if (!described.success) return described;
  if (!(described.value ?? []).some((d) => d.name === column)) {
    return ok(undefined);
  }
  const removed = await db.schema.removeColumn(table, column);
  if (!removed.success) return err(tableError(table, removed.error));
  return ok(undefined);
}

/** Make a column of a table from before optional, as its schema now is */
async function optionalColumn(
  db: TableDB,
  table: string,
  column: string,
): Promise<Result<void, DbError>> {
  const described = await db.schema.describeTable(table);
  if (!described.success) return described;
  const found = (described.value ?? []).find((d) => d.name === column);
  if (found?.required !== true) return ok(undefined);
  const altered = await db.schema.alterColumn(table, column, {
    required: false,
  });
  if (!altered.success) return err(tableError(table, altered.error));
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
      const insertResult = await db.insertOne(
        collectionNames.permissions,
        perm,
      );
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

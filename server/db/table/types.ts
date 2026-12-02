import type { FilterObject, OrderBy, ColumnDef } from "@bzr/bazaar-types";
import type { SubscriptionCursor } from "../../types/api.ts";
import type { Result } from "../../types/result.ts";
import type { DbError } from "../../types/db-error.ts";

/** Query options for table reads. */
export interface TableQuery {
  select?: string[];
  where?: FilterObject;
  orderBy?: OrderBy;
  limit?: number;
  offset?: number;
}

/** Filter-only options for count and deleteWhere. */
export interface TableWhereOptions {
  where?: FilterObject;
}

/** DDL and migration operations for schema-defined tables. */
export interface TableSchema {
  createTable: (
    tableName: string,
    columns: ColumnDef[],
  ) => Promise<Result<boolean, DbError>>;
  dropTable: (tableName: string) => Promise<Result<void, DbError>>;
  listTables: () => Promise<Result<string[], DbError>>;
  describeTable: (
    tableName: string,
  ) => Promise<Result<ColumnDef[] | null, DbError>>;

  // Column migrations
  addColumn: (
    tableName: string,
    column: ColumnDef,
  ) => Promise<Result<void, DbError>>;
  removeColumn: (
    tableName: string,
    columnName: string,
  ) => Promise<Result<void, DbError>>;
  renameColumn: (
    tableName: string,
    oldName: string,
    newName: string,
  ) => Promise<Result<void, DbError>>;
  alterColumn: (
    tableName: string,
    columnName: string,
    changes: Partial<ColumnDef>,
  ) => Promise<Result<void, DbError>>;

  /**
   * Create an index on one or more columns. Idempotent — no-op if it already exists.
   * `contains`: an index for `$contains` on json columns (Postgres GIN; the
   * other backends have none to make).
   */
  createIndex: (
    tableName: string,
    indexName: string,
    columns: string | string[],
    opts?: { unique?: boolean; contains?: boolean },
  ) => Promise<Result<void, DbError>>;
}

/**
 * SQL-shaped database adapter interface for schema-defined tables.
 *
 * Primary access pattern is query-based (select/where), not document-based.
 * Independent from CollectionDB — no shared base.
 */
export interface TableDB {
  readonly name: string;
  close: () => Promise<void>;
  schema: TableSchema;

  // Reads
  query: <T = Record<string, unknown>>(
    tableName: string,
    opts?: TableQuery,
  ) => Promise<Result<T[], DbError>>;
  count: (
    tableName: string,
    opts?: TableWhereOptions,
  ) => Promise<Result<number, DbError>>;
  getById: <T = Record<string, unknown>>(
    tableName: string,
    id: string,
  ) => Promise<Result<T | null, DbError>>;

  // Writes
  insert: (
    tableName: string,
    row: Record<string, unknown>,
  ) => Promise<Result<string, DbError>>;
  insertMany: (
    tableName: string,
    rows: Record<string, unknown>[],
  ) => Promise<Result<string[], DbError>>;
  update: (
    tableName: string,
    id: string,
    changes: Record<string, unknown>,
  ) => Promise<Result<void, DbError>>;
  upsert: (
    tableName: string,
    row: Record<string, unknown>,
  ) => Promise<Result<string, DbError>>;
  delete: (tableName: string, id: string) => Promise<Result<void, DbError>>;
  deleteWhere: (
    tableName: string,
    opts?: TableWhereOptions,
  ) => Promise<Result<number, DbError>>;

  // Subscriptions
  subscribe: (
    tableName: string,
    opts?: TableQuery,
  ) => Promise<Result<SubscriptionCursor, DbError>>;
}

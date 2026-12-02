/**
 * SQLite TableDB implementation — schema-defined tables with typed columns.
 *
 * Tables are stored as real SQL tables with `t$` prefix.
 * Schema is introspected from SQLite via PRAGMA table_info.
 * Migration history is stored in the `_table_migrations` table, managed internally.
 */
// @ts-expect-error no declaration file for better-sqlite3
import Database from "better-sqlite3";
import { uuidv4, uuidv7 } from "uuidv7";

import type { ColumnDef, FilterObject } from "@bzr/bazaar-types";
import { getFilter } from "../filter/filter.ts";
import { createSqliteFilter } from "../filter/sqlite-filter.ts";
import type { SubEntry } from "../names.ts";
import type { SubscriptionChange } from "../../types/api.ts";
import { ok, err } from "../../types/result.ts";
import type { Result } from "../../types/result.ts";
import type { DbError } from "../../types/db-error.ts";
import {
  collectionNotFound,
  duplicateId,
  duplicateValue,
  keyGenFailed,
  externalError,
  invalidQuery,
  invalidRow,
  invalidSchema,
} from "../../types/db-error.ts";
import { TABLE_PREFIX } from "../names.ts";
import { safeTrySync } from "../../utils/safe-try.ts";
import type { TableDB, TableQuery, TableWhereOptions } from "../table/types.ts";
import { tableQueryError, tableWhere } from "../query.ts";
import { compareStrings, rowComparator } from "../order.ts";
import {
  q,
  buildJsPredicate,
  buildColumnOrderByClause,
  buildSelectClause,
  selectedColumns,
  parseRow as sharedParseRow,
  notifySubscribers,
} from "../sql-shared.ts";

// ── Column type mapping (shared) ─────────────────────────────

import {
  sqliteTypeMapper,
  columnDdl as sharedColumnDdl,
  checkInsert,
  checkUpdate,
  createTableError,
  addColumnError,
  removeColumnError,
  renameColumnError,
  alterColumn,
  createIndexError,
} from "./schema-shared.ts";

const {
  fromSqlType: sqliteTypeToColumn,
  parseValue,
  toStorageValue: toSqliteValue,
} = sqliteTypeMapper;

type Row = Record<string, unknown>;

/** A unique violation as the shared error: on id, or on an index's columns. */
function uniqueViolation(e: unknown): DbError | null {
  const m = /UNIQUE constraint failed: (.*)$/.exec(
    e instanceof Error ? e.message : "",
  );
  if (m == null) return null;
  const columns = m[1]!.split(", ").map((c) => c.slice(c.indexOf(".") + 1));
  return columns.length === 1 && columns[0] === "id"
    ? duplicateId()
    : duplicateValue(columns);
}

// ── Factory function ──────────────────────────────────────────

/**
 * Create a SQLite TableDB instance.
 * @param dbName - database name
 * @param rawDb - raw better-sqlite3 handle
 */
export function createSqliteTableDb(
  dbName: string,
  rawDb: InstanceType<typeof Database>,
): TableDB {
  const parseTableFilter = getFilter(
    createSqliteFilter({ value: q, json: q, typed: false }),
  );
  const subscriptions: Record<string, Record<string, SubEntry>> = {};

  /** SQL table name for a user-facing table name. Reserved names (starting with _) skip the prefix. */
  function sqlTableName(tableName: string): string {
    if (tableName.startsWith("_")) return tableName;
    return TABLE_PREFIX + tableName;
  }

  // Self-manage _table_migrations. If a legacy (id, data) collection table exists, replace it.
  const migInfo = rawDb.pragma(`table_info('_table_migrations')`) as {
    name: string;
  }[];
  if (migInfo.length > 0 && !migInfo.some((c) => c.name === "tableName")) {
    rawDb.exec(`DROP TABLE "_table_migrations"`);
  }
  rawDb.exec(
    `CREATE TABLE IF NOT EXISTS "_table_migrations" (id TEXT PRIMARY KEY, "tableName" TEXT NOT NULL, version INTEGER NOT NULL, action TEXT NOT NULL, details TEXT NOT NULL, ts TEXT NOT NULL)`,
  );

  function sqlTableExists(tableName: string): boolean {
    const sqlName = sqlTableName(tableName);
    return (
      rawDb
        .prepare("SELECT name FROM sqlite_master WHERE type='table' AND name=?")
        .get(sqlName) != null
    );
  }

  /** Introspect columns from SQLite PRAGMA table_info. Returns columns excluding 'id'. */
  function introspectColumns(tableName: string): ColumnDef[] {
    const sqlName = sqlTableName(tableName);
    const rows = rawDb.pragma(
      `table_info('${sqlName.replace(/'/g, "''")}')`,
    ) as {
      name: string;
      type: string;
      notnull: number;
      dflt_value: string | null;
      pk: number;
    }[];
    return rows
      .filter((r) => r.name !== "id")
      .map((r) => {
        const col: ColumnDef = {
          name: r.name,
          type: sqliteTypeToColumn(r.type),
        };
        if (r.notnull === 1) col.required = true;
        if (r.dflt_value != null && r.dflt_value !== "NULL") {
          // The default is SQL we wrote (defaultToSql); let SQLite read it
          const { v } = rawDb.prepare(`SELECT ${r.dflt_value} AS v`).get() as {
            v: unknown;
          };
          col.default = parseValue(v, col.type);
        }
        return col;
      });
  }

  const parseTableRow = (row: Row, columns: ColumnDef[]) =>
    sharedParseRow(row, columns, parseValue);

  function notify(sqlName: string, oldDoc: Row | null, newDoc: Row | null) {
    notifySubscribers(subscriptions[sqlName], oldDoc, newDoc);
  }

  /** The row a write is about to change, for subscribers. Skipped when there are none. */
  function rowBeforeWrite(
    sqlName: string,
    columns: ColumnDef[],
    id: unknown,
  ): Row | null {
    if (Object.keys(subscriptions[sqlName] ?? {}).length === 0) return null;
    const row = rawDb
      .prepare(`SELECT * FROM ${q(sqlName)} WHERE id = ?`)
      .get(id) as Row | undefined;
    return row ? parseTableRow(row, columns) : null;
  }

  function buildWhereClause(
    filter: Record<string, unknown> | undefined,
    columns: ColumnDef[],
  ): { where: string; params: unknown[] } {
    if (filter != null) {
      const filterResult = parseTableFilter(
        tableWhere(filter as FilterObject, columns)!,
      );
      if (filterResult.sql && filterResult.sql !== "1") {
        return {
          where: `WHERE ${filterResult.sql}`,
          params: filterResult.params,
        };
      }
    }
    return { where: "", params: [] };
  }

  function buildLimitClause(
    limit?: number,
    offset?: number,
  ): { clause: string; params: unknown[] } {
    if (limit == null && offset == null) return { clause: "", params: [] };
    return { clause: `LIMIT ? OFFSET ?`, params: [limit ?? -1, offset ?? 0] };
  }

  /** Build column DDL fragment with constraints. */
  function columnDdl(col: ColumnDef): string {
    return sharedColumnDdl(col, sqliteTypeMapper);
  }

  /** Get the next migration version for a table. */
  function nextVersion(tableName: string): number {
    const row = rawDb
      .prepare(
        `SELECT COUNT(*) as cnt FROM "_table_migrations" WHERE "tableName" = ?`,
      )
      .get(tableName) as { cnt: number } | undefined;
    return (row?.cnt ?? 0) + 1;
  }

  function logMigration(
    tableName: string,
    action: string,
    details: Record<string, unknown>,
  ): void {
    rawDb
      .prepare(
        `INSERT INTO "_table_migrations" (id, "tableName", version, action, details, ts) VALUES (?, ?, ?, ?, ?, ?)`,
      )
      .run(
        uuidv7(),
        tableName,
        nextVersion(tableName),
        action,
        JSON.stringify(details),
        new Date().toISOString(),
      );
  }

  /** The SQL that recreates a table's own indexes. */
  function indexSql(sqlName: string): { name: string; sql: string }[] {
    return rawDb
      .prepare(
        "SELECT name, sql FROM sqlite_master WHERE type='index' AND tbl_name=? AND sql IS NOT NULL",
      )
      .all(sqlName) as { name: string; sql: string }[];
  }

  /** Insert a checked row, generating an id if it has none. */
  function insertRowSync(
    sqlName: string,
    columns: ColumnDef[],
    row: Row,
  ): Result<Row, DbError> {
    const generated = row.id == null;
    const colNames = ["id", ...columns.map((c) => c.name)];
    const placeholders = colNames.map(() => "?").join(", ");

    for (let failsafe = 0; failsafe < 10; failsafe++) {
      if (generated) row.id = uuidv7();
      const values = [
        row.id,
        ...columns.map((c) => toSqliteValue(row[c.name], c.type)),
      ];
      const [runErr, inserted] = safeTrySync(
        () =>
          rawDb
            .prepare(
              `INSERT INTO ${q(sqlName)} (${colNames.map(q).join(", ")}) VALUES (${placeholders}) RETURNING *`,
            )
            .get(...values) as Row,
      );
      if (runErr == null) return ok(parseTableRow(inserted, columns));

      const unique = uniqueViolation(runErr);
      if (unique?.type === "DUPLICATE_ID" && generated) continue;
      // An id that exists clashes first, whichever index SQLite checked first
      const idTaken =
        unique?.type === "DUPLICATE_VALUE" &&
        !generated &&
        rawDb.prepare(`SELECT 1 FROM ${q(sqlName)} WHERE id = ?`).get(row.id) !=
          null;
      return err(idTaken ? duplicateId() : (unique ?? externalError(runErr)));
    }
    return err(keyGenFailed());
  }

  // ── TableDB instance ────────────────────────────────────────

  return {
    name: dbName,

    close: async function (): Promise<void> {
      for (const k of Object.keys(subscriptions)) delete subscriptions[k];
    },

    schema: {
      createTable: async function (tableName: string, columns: ColumnDef[]) {
        if (sqlTableExists(tableName)) return ok(false);
        const e = createTableError(columns);
        if (e != null) return err(invalidSchema(e));

        const sqlName = sqlTableName(tableName);
        const colDefs = columns.map(columnDdl).join(", ");

        rawDb.exec(
          `CREATE TABLE IF NOT EXISTS ${q(sqlName)} (id TEXT PRIMARY KEY, ${colDefs})`,
        );

        if (subscriptions[sqlName] == null) subscriptions[sqlName] = {};
        return ok(true);
      },

      dropTable: async function (tableName: string) {
        const sqlName = sqlTableName(tableName);
        rawDb.exec(`DROP TABLE IF EXISTS ${q(sqlName)}`);
        delete subscriptions[sqlName];

        // Remove migration history
        rawDb
          .prepare(`DELETE FROM "_table_migrations" WHERE "tableName" = ?`)
          .run(tableName);
        return ok(undefined);
      },

      listTables: async function () {
        const rows = rawDb
          .prepare(
            "SELECT name FROM sqlite_master WHERE type='table' AND (name LIKE ? OR name LIKE ? ESCAPE '\\')",
          )
          .all(TABLE_PREFIX + "%", "\\_%") as { name: string }[];
        return ok(
          rows
            .map((r) =>
              r.name.startsWith(TABLE_PREFIX)
                ? r.name.slice(TABLE_PREFIX.length)
                : r.name,
            )
            .sort(compareStrings),
        );
      },

      describeTable: async function (tableName: string) {
        if (!sqlTableExists(tableName)) return ok(null);
        return ok(introspectColumns(tableName));
      },

      addColumn: async function (tableName: string, column: ColumnDef) {
        if (!sqlTableExists(tableName))
          return err(collectionNotFound(tableName));
        const e = addColumnError(introspectColumns(tableName), column);
        if (e != null) return err(invalidSchema(e));

        const sqlName = sqlTableName(tableName);
        rawDb.exec(`ALTER TABLE ${q(sqlName)} ADD COLUMN ${columnDdl(column)}`);
        logMigration(tableName, "addColumn", { column });
        return ok(undefined);
      },

      removeColumn: async function (tableName: string, columnName: string) {
        if (!sqlTableExists(tableName))
          return err(collectionNotFound(tableName));
        const e = removeColumnError(introspectColumns(tableName), columnName);
        if (e != null) return err(invalidSchema(e));

        const sqlName = sqlTableName(tableName);
        rawDb.transaction(() => {
          // SQLite won't drop an indexed column; its indexes go with it
          for (const { name } of indexSql(sqlName)) {
            const cols = rawDb.pragma(
              `index_info('${name.replace(/'/g, "''")}')`,
            ) as { name: string }[];
            if (cols.some((c) => c.name === columnName)) {
              rawDb.exec(`DROP INDEX ${q(name)}`);
            }
          }
          rawDb.exec(`ALTER TABLE ${q(sqlName)} DROP COLUMN ${q(columnName)}`);
          logMigration(tableName, "removeColumn", { columnName });
        })();
        return ok(undefined);
      },

      renameColumn: async function (
        tableName: string,
        oldName: string,
        newName: string,
      ) {
        if (!sqlTableExists(tableName))
          return err(collectionNotFound(tableName));
        const e = renameColumnError(
          introspectColumns(tableName),
          oldName,
          newName,
        );
        if (e != null) return err(invalidSchema(e));

        const sqlName = sqlTableName(tableName);
        rawDb.exec(
          `ALTER TABLE ${q(sqlName)} RENAME COLUMN ${q(oldName)} TO ${q(newName)}`,
        );
        logMigration(tableName, "renameColumn", { oldName, newName });
        return ok(undefined);
      },

      alterColumn: async function (
        tableName: string,
        columnName: string,
        changes: Partial<ColumnDef>,
      ) {
        if (!sqlTableExists(tableName))
          return err(collectionNotFound(tableName));

        const columns = introspectColumns(tableName);
        const sqlName = sqlTableName(tableName);
        const rows =
          // In id order: a refusal names the first value that can't convert
          (
            rawDb
              .prepare(`SELECT * FROM ${q(sqlName)} ORDER BY id`)
              .all() as Row[]
          ).map((r) => parseTableRow(r, columns));
        const altered = alterColumn(
          columns,
          columnName,
          changes,
          rows.map((r) => r[columnName]),
        );
        if ("error" in altered) return err(invalidSchema(altered.error));
        const { column, values } = altered.value;

        // SQLite can't alter a column: rebuild the table with the new one
        const newColumns = columns.map((c) =>
          c.name === columnName ? column : c,
        );
        const tmp = `${sqlName}__alter`;
        const colNames = ["id", ...newColumns.map((c) => c.name)];
        rawDb.transaction(() => {
          const indexes = indexSql(sqlName);
          rawDb.exec(
            `CREATE TABLE ${q(tmp)} (id TEXT PRIMARY KEY, ${newColumns.map(columnDdl).join(", ")})`,
          );
          const insert = rawDb.prepare(
            `INSERT INTO ${q(tmp)} (${colNames.map(q).join(", ")}) VALUES (${colNames.map(() => "?").join(", ")})`,
          );
          rows.forEach((row, i) =>
            insert.run(
              row.id,
              ...newColumns.map((c) =>
                toSqliteValue(
                  c.name === columnName ? values[i] : row[c.name],
                  c.type,
                ),
              ),
            ),
          );
          rawDb.exec(`DROP TABLE ${q(sqlName)}`);
          rawDb.exec(`ALTER TABLE ${q(tmp)} RENAME TO ${q(sqlName)}`);
          for (const { sql } of indexes) rawDb.exec(sql);
          logMigration(tableName, "alterColumn", { columnName, changes });
        })();
        return ok(undefined);
      },

      createIndex: async function (
        tableName: string,
        indexName: string,
        columns: string | string[],
        opts: { unique?: boolean; contains?: boolean } = {},
      ) {
        if (!sqlTableExists(tableName))
          return err(collectionNotFound(tableName));
        const cols = [columns].flat();
        const e = createIndexError(
          introspectColumns(tableName),
          cols,
          opts.contains === true,
        );
        if (e != null) return err(invalidSchema(e));
        // `$contains` reads arrays with json_each: no index serves it
        if (opts.contains === true) return ok(undefined);

        const sqlName = sqlTableName(tableName);
        const idxName = `idx_${tableName}_${indexName}`;
        const unique = opts.unique === true ? "UNIQUE " : "";
        const [ie] = safeTrySync(() =>
          rawDb.exec(
            `CREATE ${unique}INDEX IF NOT EXISTS ${q(idxName)} ON ${q(sqlName)} (${cols.map(q).join(", ")})`,
          ),
        );
        if (ie == null) return ok(undefined);
        if (uniqueViolation(ie) != null) {
          return err(
            invalidSchema(
              `Index ${indexName}: rows share the same ${cols.join(", ")}`,
            ),
          );
        }
        return err(externalError(ie));
      },
    },

    // ── Reads ─────────────────────────────────────────────────

    getById: async function <T>(tableName: string, id: string) {
      if (!sqlTableExists(tableName)) {
        return err(collectionNotFound(tableName));
      }
      const columns = introspectColumns(tableName);
      const sqlName = sqlTableName(tableName);
      const row = rawDb
        .prepare(`SELECT * FROM ${q(sqlName)} WHERE id = ?`)
        .get(id) as Row | undefined;
      if (!row) return ok(null as T | null);
      return ok(parseTableRow(row, columns) as T);
    },

    query: async function <T>(tableName: string, opts: TableQuery = {}) {
      if (!sqlTableExists(tableName)) {
        return err(collectionNotFound(tableName));
      }
      const columns = introspectColumns(tableName);
      const e = tableQueryError(opts, columns);
      if (e != null) return err(invalidQuery(e));

      const selected = selectedColumns(opts.select, columns);
      const { where, params: whereParams } = buildWhereClause(
        opts.where,
        columns,
      );
      const { clause: limitClause, params: limitParams } = buildLimitClause(
        opts.limit,
        opts.offset,
      );

      const sqlName = sqlTableName(tableName);
      const sql = `SELECT ${buildSelectClause(selected)} FROM ${q(sqlName)} ${where} ${buildColumnOrderByClause(opts.orderBy)} ${limitClause}`;
      const rows = rawDb
        .prepare(sql)
        .all(...whereParams, ...limitParams) as Row[];
      return ok(rows.map((r) => parseTableRow(r, selected)) as T[]);
    },

    count: async function (tableName: string, opts: TableWhereOptions = {}) {
      if (!sqlTableExists(tableName)) {
        return err(collectionNotFound(tableName));
      }
      const columns = introspectColumns(tableName);
      const e = tableQueryError({ where: opts.where }, columns);
      if (e != null) return err(invalidQuery(e));
      const { where, params } = buildWhereClause(opts.where, columns);
      const sqlName = sqlTableName(tableName);
      const sql = `SELECT COUNT(*) as cnt FROM ${q(sqlName)} ${where}`;
      const row = rawDb.prepare(sql).get(...params) as { cnt: number };
      return ok(row.cnt);
    },

    // ── Writes ────────────────────────────────────────────────

    insert: async function (tableName: string, row: Row) {
      if (!sqlTableExists(tableName)) {
        return err(collectionNotFound(tableName));
      }
      const columns = introspectColumns(tableName);
      const c = checkInsert(columns, row);
      if ("error" in c) return err(invalidRow(c.error));
      const sqlName = sqlTableName(tableName);
      const inserted = insertRowSync(sqlName, columns, c.value);
      if (!inserted.success) return inserted;
      notify(sqlName, null, inserted.value);
      return ok(inserted.value.id as string);
    },

    insertMany: async function (tableName: string, rows: Row[]) {
      if (!sqlTableExists(tableName)) {
        return err(collectionNotFound(tableName));
      }
      const columns = introspectColumns(tableName);
      const checked: Row[] = [];
      for (const row of rows) {
        const c = checkInsert(columns, row);
        if ("error" in c) return err(invalidRow(c.error));
        checked.push(c.value);
      }
      const sqlName = sqlTableName(tableName);

      const inserted: Row[] = [];
      let failure: DbError | null = null;
      const [txErr] = safeTrySync(() =>
        rawDb.transaction(() => {
          for (const row of checked) {
            const result = insertRowSync(sqlName, columns, row);
            if (!result.success) {
              failure = result.error;
              throw new Error(result.error.message);
            }
            inserted.push(result.value);
          }
        })(),
      );
      if (failure != null) return err(failure);
      if (txErr != null) return err(externalError(txErr));
      for (const r of inserted) notify(sqlName, null, r);
      return ok(inserted.map((r) => r.id as string));
    },

    update: async function (tableName: string, id: string, changes: Row) {
      if (!sqlTableExists(tableName)) {
        return err(collectionNotFound(tableName));
      }
      const columns = introspectColumns(tableName);
      const c = checkUpdate(columns, id, changes);
      if ("error" in c) return err(invalidRow(c.error));
      const set = Object.entries(c.value);
      if (set.length === 0) return ok(undefined);

      const types = new Map(columns.map((col) => [col.name, col.type]));
      const sqlName = sqlTableName(tableName);
      const oldDoc = rowBeforeWrite(sqlName, columns, id);
      const [runErr, updated] = safeTrySync(
        () =>
          rawDb
            .prepare(
              `UPDATE ${q(sqlName)} SET ${set.map(([k]) => `${q(k)} = ?`).join(", ")} WHERE id = ? RETURNING *`,
            )
            .get(
              ...set.map(([k, v]) => toSqliteValue(v, types.get(k)!)),
              id,
            ) as Row | undefined,
      );
      if (runErr != null)
        return err(uniqueViolation(runErr) ?? externalError(runErr));
      if (updated) notify(sqlName, oldDoc, parseTableRow(updated, columns));
      return ok(undefined);
    },

    upsert: async function (tableName: string, row: Row) {
      if (!sqlTableExists(tableName)) {
        return err(collectionNotFound(tableName));
      }
      const columns = introspectColumns(tableName);
      const c = checkInsert(columns, row);
      if ("error" in c) return err(invalidRow(c.error));
      const sqlName = sqlTableName(tableName);
      if (c.value.id == null) {
        const inserted = insertRowSync(sqlName, columns, c.value);
        if (!inserted.success) return inserted;
        notify(sqlName, null, inserted.value);
        return ok(inserted.value.id as string);
      }

      const colNames = ["id", ...columns.map((col) => col.name)];
      const values = [
        c.value.id,
        ...columns.map((col) => toSqliteValue(c.value[col.name], col.type)),
      ];
      // An existing row is replaced whole
      const conflict =
        columns.length > 0
          ? `ON CONFLICT(id) DO UPDATE SET ${columns.map((col) => `${q(col.name)} = excluded.${q(col.name)}`).join(", ")}`
          : `ON CONFLICT(id) DO NOTHING`;

      const oldDoc = rowBeforeWrite(sqlName, columns, c.value.id);
      const [runErr, written] = safeTrySync(
        () =>
          rawDb
            .prepare(
              `INSERT INTO ${q(sqlName)} (${colNames.map(q).join(", ")}) VALUES (${colNames.map(() => "?").join(", ")}) ${conflict} RETURNING *`,
            )
            .get(...values) as Row | undefined,
      );
      if (runErr != null)
        return err(uniqueViolation(runErr) ?? externalError(runErr));
      if (written) notify(sqlName, oldDoc, parseTableRow(written, columns));
      return ok(c.value.id as string);
    },

    delete: async function (tableName: string, id: string) {
      if (!sqlTableExists(tableName)) {
        return err(collectionNotFound(tableName));
      }
      const columns = introspectColumns(tableName);
      const sqlName = sqlTableName(tableName);
      const deleted = rawDb
        .prepare(`DELETE FROM ${q(sqlName)} WHERE id = ? RETURNING *`)
        .all(id) as Row[];
      for (const r of deleted) notify(sqlName, parseTableRow(r, columns), null);
      return ok(undefined);
    },

    deleteWhere: async function (
      tableName: string,
      opts: TableWhereOptions = {},
    ) {
      if (!sqlTableExists(tableName)) {
        return err(collectionNotFound(tableName));
      }
      const columns = introspectColumns(tableName);
      const e = tableQueryError({ where: opts.where }, columns);
      if (e != null) return err(invalidQuery(e));
      const { where, params } = buildWhereClause(opts.where, columns);
      const sqlName = sqlTableName(tableName);

      const deleted = rawDb
        .prepare(`DELETE FROM ${q(sqlName)} ${where} RETURNING *`)
        .all(...params) as Row[];
      // Changes of one write go out in id order
      deleted.sort(rowComparator(undefined));
      for (const r of deleted) notify(sqlName, parseTableRow(r, columns), null);
      return ok(deleted.length);
    },

    // ── Subscriptions ─────────────────────────────────────────

    subscribe: async function (tableName: string, opts: TableQuery = {}) {
      if (!sqlTableExists(tableName)) {
        return err(collectionNotFound(tableName));
      }
      const columns = introspectColumns(tableName);
      const e = tableQueryError({ where: opts.where }, columns);
      if (e != null) return err(invalidQuery(e));
      const sqlName = sqlTableName(tableName);

      const sId = uuidv4();
      if (subscriptions[sqlName] == null) subscriptions[sqlName] = {};
      subscriptions[sqlName][sId] = {
        jsPredicate: buildJsPredicate({
          filter: tableWhere(opts.where, columns),
        }),
      };

      return ok({
        close: () => {
          if (subscriptions[sqlName]?.[sId] != null) {
            delete subscriptions[sqlName][sId];
          }
        },
        each: (
          onChange: (err: Error | null, change: SubscriptionChange) => void,
        ) => {
          if (subscriptions[sqlName]?.[sId] != null) {
            subscriptions[sqlName]![sId]!.onChange = onChange;
          }
        },
      });
    },
  };
}

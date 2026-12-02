/**
 * PostgreSQL TableDB implementation — schema-defined tables with typed columns.
 *
 * Tables are stored as real SQL tables with `t$` prefix in the app's schema.
 * Schema is introspected from information_schema.columns, once per table:
 * schema changes go through this instance (see ARCHITECTURE.md).
 * Migration history is stored in the `_table_migrations` table, managed internally.
 */
import pg from "pg";
import { uuidv4, uuidv7 } from "uuidv7";

import type { ColumnDef, FilterObject } from "@bzr/bazaar-types";
import { getFilter } from "../filter/filter.ts";
import { createPgColumnFilter } from "../filter/pg-filter.ts";
import type { TableDB, TableQuery, TableWhereOptions } from "../table/types.ts";
import type { SubEntry } from "../names.ts";
import type { SubscriptionChange } from "../../types/api.ts";
import { ok, err } from "../../types/result.ts";
import type { Result } from "../../types/result.ts";
import type { DbError } from "../../types/db-error.ts";
import {
  collectionNotFound,
  duplicateId,
  duplicateValue,
  externalError,
  invalidQuery,
  invalidRow,
  invalidSchema,
} from "../../types/db-error.ts";
import { TABLE_PREFIX } from "../names.ts";
import { safeTry } from "../../utils/safe-try.ts";
import { tableQueryError, tableWhere } from "../query.ts";
import { compareStrings, rowComparator } from "../order.ts";
import {
  q,
  fqt,
  renumberParams,
  buildJsPredicate,
  buildColumnOrderByClause,
  buildSelectClause,
  selectedColumns,
  parseRow as sharedParseRow,
  notifySubscribers,
} from "../sql-shared.ts";

// ── Column type mapping (shared) ─────────────────────────────

import {
  pgTypeMapper,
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
  toSqlType: columnTypeToPg,
  fromSqlType: pgTypeToColumn,
  parseValue,
  toStorageValue: toPgValue,
  defaultToSql,
} = pgTypeMapper;

type Row = Record<string, unknown>;

/** A unique violation as the shared error: on id, or on an index's columns. */
function uniqueViolation(e: unknown): DbError | null {
  const pgErr = e as { code?: string; constraint?: string; detail?: string };
  if (pgErr.code !== "23505") return null;
  if (pgErr.constraint?.endsWith("_pkey") === true) return duplicateId();
  const columns = /^Key \((.*?)\)=/.exec(pgErr.detail ?? "")?.[1];
  return duplicateValue(columns?.split(", ") ?? []);
}

// ── Factory function ──────────────────────────────────────────

export function createPostgresTableDb(
  schema: string,
  getPool: () => pg.Pool,
  usePrefix: boolean = true,
): TableDB {
  const subscriptions: Record<string, Record<string, SubEntry>> = {};

  function sqlTableName(tableName: string): string {
    if (tableName.startsWith("_")) return tableName;
    return usePrefix ? TABLE_PREFIX + tableName : tableName;
  }

  // Self-manage _table_migrations (fire-and-forget init, errors handled at use time)
  const migrationsFqt = fqt(schema, "_table_migrations");
  // Concurrent IF NOT EXISTS creates race in Postgres; the loser's error is moot.
  getPool()
    .query(
      `CREATE TABLE IF NOT EXISTS ${migrationsFqt} (id TEXT PRIMARY KEY, "tableName" TEXT NOT NULL, version INTEGER NOT NULL, action TEXT NOT NULL, details TEXT NOT NULL, ts TEXT NOT NULL)`,
    )
    .catch(() => {});

  async function sqlTableExists(tableName: string): Promise<boolean> {
    const sqlName = sqlTableName(tableName);
    const res = await getPool().query(
      `SELECT table_name FROM information_schema.tables WHERE table_schema = $1 AND table_name = $2`,
      [schema, sqlName],
    );
    return res.rows.length > 0;
  }

  /** Introspect columns from information_schema. Returns columns excluding 'id'. */
  async function introspectColumns(tableName: string): Promise<ColumnDef[]> {
    const sqlName = sqlTableName(tableName);
    const res = await getPool().query(
      `SELECT column_name, data_type, is_nullable, column_default
       FROM information_schema.columns
       WHERE table_schema = $1 AND table_name = $2
       ORDER BY ordinal_position`,
      [schema, sqlName],
    );
    const rows = (
      res.rows as {
        column_name: string;
        data_type: string;
        is_nullable: string;
        column_default: string | null;
      }[]
    ).filter((r) => r.column_name !== "id");
    const columns = rows.map((r) => {
      const col: ColumnDef = {
        name: r.column_name,
        type: pgTypeToColumn(r.data_type),
      };
      if (r.is_nullable === "NO") col.required = true;
      return col;
    });

    // Defaults are SQL we wrote (defaultToSql); let Postgres read them
    const defaults = rows.flatMap((r, i) =>
      r.column_default != null
        ? [
            `(${r.column_default})::${columnTypeToPg(columns[i]!.type)} AS d${i}`,
          ]
        : [],
    );
    if (defaults.length > 0) {
      const values = (await getPool().query(`SELECT ${defaults.join(", ")}`))
        .rows[0] as Record<string, unknown>;
      columns.forEach((col, i) => {
        if (`d${i}` in values)
          col.default = parseValue(values[`d${i}`], col.type);
      });
    }
    return columns;
  }

  // information_schema costs ~40× an indexed lookup: introspect each table
  // once. A change bumps the table's version, so a read that raced it isn't kept.
  const schemaCache = new Map<string, ColumnDef[]>();
  const schemaVersions = new Map<string, number>();

  /** Columns of an existing table (excluding 'id'), or null. */
  async function tableColumns(tableName: string): Promise<ColumnDef[] | null> {
    const sqlName = sqlTableName(tableName);
    const hit = schemaCache.get(sqlName);
    if (hit != null) return hit;
    const version = schemaVersions.get(sqlName) ?? 0;
    if (!(await sqlTableExists(tableName))) return null;
    const columns = await introspectColumns(tableName);
    if ((schemaVersions.get(sqlName) ?? 0) === version) {
      schemaCache.set(sqlName, columns);
    }
    return columns;
  }

  function schemaChanged(tableName: string) {
    const sqlName = sqlTableName(tableName);
    schemaCache.delete(sqlName);
    schemaVersions.set(sqlName, (schemaVersions.get(sqlName) ?? 0) + 1);
  }

  const parseTableRow = (row: Row, columns: ColumnDef[]) =>
    sharedParseRow(row, columns, parseValue);

  function notify(sqlName: string, oldDoc: Row | null, newDoc: Row | null) {
    notifySubscribers(subscriptions[sqlName], oldDoc, newDoc);
  }

  /** Rows a write is about to change, for subscribers. Skipped when there are none. */
  async function rowsBeforeWrite(
    sqlName: string,
    columns: ColumnDef[],
    whereClause: string,
    params: unknown[],
  ): Promise<Result<Row[], DbError>> {
    if (Object.keys(subscriptions[sqlName] ?? {}).length === 0) return ok([]);
    const [e, res] = await safeTry(
      getPool().query(
        `SELECT * FROM ${fqt(schema, sqlName)} ${whereClause}`,
        params,
      ),
    );
    if (e) return err(externalError(e));
    return ok(res.rows.map((r: Row) => parseTableRow(r, columns)));
  }

  /** Text sorts by code point, as everywhere else. */
  const collation = (columns: ColumnDef[]) => (column: string) =>
    column === "id" || columns.find((c) => c.name === column)?.type === "string"
      ? ' COLLATE "C"'
      : "";

  function buildWhereClause(
    filter: Record<string, unknown> | undefined,
    columns: ColumnDef[],
  ): { where: string; params: unknown[]; paramCount: number } {
    if (filter != null) {
      const types = new Map(columns.map((c) => [c.name, c.type]));
      const filterResult = getFilter(
        createPgColumnFilter((key) =>
          key === "id" ? "string" : types.get(key),
        ),
      )(tableWhere(filter as FilterObject, columns)!);
      if (filterResult.sql && filterResult.sql !== "TRUE") {
        return {
          where: `WHERE ${renumberParams(filterResult.sql, 1)}`,
          params: filterResult.params,
          paramCount: filterResult.params.length,
        };
      }
    }
    return { where: "", params: [], paramCount: 0 };
  }

  function buildLimitClause(
    limit: number | undefined,
    offset: number | undefined,
    paramStartIdx: number,
  ): { clause: string; params: unknown[] } {
    if (limit == null && offset == null) return { clause: "", params: [] };
    return {
      clause: `LIMIT $${paramStartIdx} OFFSET $${paramStartIdx + 1}`,
      params: [limit ?? null, offset ?? 0],
    };
  }

  function columnDdl(col: ColumnDef): string {
    return sharedColumnDdl(col, pgTypeMapper);
  }

  /**
   * Log a schema change. In app-level mode `_table_migrations` can still be
   * the legacy collection table, which has no room for it: skip it then.
   */
  async function logMigration(
    client: pg.PoolClient,
    tableName: string,
    action: string,
    details: Record<string, unknown>,
  ): Promise<void> {
    const shape = await client.query(
      `SELECT 1 FROM information_schema.columns WHERE table_schema = $1 AND table_name = '_table_migrations' AND column_name = 'tableName'`,
      [schema],
    );
    if (shape.rows.length === 0) return;
    await client.query(
      `INSERT INTO ${migrationsFqt} (id, "tableName", version, action, details, ts)
       VALUES ($1, $2, (SELECT COUNT(*) + 1 FROM ${migrationsFqt} WHERE "tableName" = $2), $3, $4, $5)`,
      [
        uuidv7(),
        tableName,
        action,
        JSON.stringify(details),
        new Date().toISOString(),
      ],
    );
  }

  /** Change a table's schema: run `fn` in a transaction. */
  async function changeSchema(
    tableName: string,
    fn: (client: pg.PoolClient) => Promise<void>,
  ): Promise<Result<void, DbError>> {
    const client = await getPool().connect();
    try {
      await client.query("BEGIN");
      await fn(client);
      await client.query("COMMIT");
      return ok(undefined);
    } catch (e) {
      await client.query("ROLLBACK").catch(() => {});
      return err(externalError(e));
    } finally {
      client.release();
      schemaChanged(tableName);
    }
  }

  /** Insert checked rows in one statement, all or none. */
  async function insertRows(
    sqlName: string,
    columns: ColumnDef[],
    rows: Row[],
  ): Promise<Result<Row[], DbError>> {
    const colNames = ["id", ...columns.map((c) => c.name)];
    const values: unknown[] = [];
    const tuples = rows.map((row) => {
      row.id ??= uuidv7();
      const vals = [
        row.id,
        ...columns.map((c) => toPgValue(row[c.name], c.type)),
      ];
      const start = values.length;
      values.push(...vals);
      return `(${vals.map((_, i) => `$${start + i + 1}`).join(", ")})`;
    });
    const [e, res] = await safeTry(
      getPool().query(
        `INSERT INTO ${fqt(schema, sqlName)} (${colNames.map(q).join(", ")}) VALUES ${tuples.join(", ")} RETURNING *`,
        values,
      ),
    );
    if (e) return err(uniqueViolation(e) ?? externalError(e));
    return ok(res.rows.map((r: Row) => parseTableRow(r, columns)));
  }

  // ── TableDB instance ────────────────────────────────────────

  return {
    name: schema,

    close: async function (): Promise<void> {
      for (const k of Object.keys(subscriptions)) delete subscriptions[k];
    },

    schema: {
      createTable: async function (tableName: string, columns: ColumnDef[]) {
        if (await sqlTableExists(tableName)) return ok(false);
        const ce = createTableError(columns);
        if (ce != null) return err(invalidSchema(ce));

        const sqlName = sqlTableName(tableName);
        const colDefs = columns.map(columnDdl).join(", ");

        const [e] = await safeTry(
          getPool().query(
            `CREATE TABLE IF NOT EXISTS ${fqt(schema, sqlName)} (id TEXT PRIMARY KEY, ${colDefs})`,
          ),
        );
        if (e) return err(externalError(e));

        return ok(true);
      },

      dropTable: async function (tableName: string) {
        const sqlName = sqlTableName(tableName);
        const [e] = await safeTry(
          getPool().query(`DROP TABLE IF EXISTS ${fqt(schema, sqlName)}`),
        );
        if (e) return err(externalError(e));
        delete subscriptions[sqlName];
        schemaChanged(tableName);

        await safeTry(
          getPool().query(
            `DELETE FROM ${migrationsFqt} WHERE "tableName" = $1`,
            [tableName],
          ),
        );
        return ok(undefined);
      },

      listTables: async function () {
        const [e, res] = await safeTry(
          usePrefix
            ? getPool().query(
                `SELECT table_name FROM information_schema.tables WHERE table_schema = $1 AND (table_name LIKE $2 OR table_name LIKE $3)`,
                [schema, TABLE_PREFIX + "%", "\\_%"],
              )
            : getPool().query(
                `SELECT table_name FROM information_schema.tables WHERE table_schema = $1`,
                [schema],
              ),
        );
        if (e) return err(externalError(e));
        return ok(
          res.rows
            .map((r: { table_name: string }) =>
              usePrefix && r.table_name.startsWith(TABLE_PREFIX)
                ? r.table_name.slice(TABLE_PREFIX.length)
                : r.table_name,
            )
            .sort(compareStrings),
        );
      },

      describeTable: async function (tableName: string) {
        const columns = await tableColumns(tableName);
        return ok(columns?.map((c) => ({ ...c })) ?? null);
      },

      addColumn: async function (tableName: string, column: ColumnDef) {
        const columns = await tableColumns(tableName);
        if (columns == null) return err(collectionNotFound(tableName));
        const ce = addColumnError(columns, column);
        if (ce != null) return err(invalidSchema(ce));

        const sqlName = sqlTableName(tableName);
        return changeSchema(tableName, async (client) => {
          await client.query(
            `ALTER TABLE ${fqt(schema, sqlName)} ADD COLUMN ${columnDdl(column)}`,
          );
          await logMigration(client, tableName, "addColumn", { column });
        });
      },

      removeColumn: async function (tableName: string, columnName: string) {
        const columns = await tableColumns(tableName);
        if (columns == null) return err(collectionNotFound(tableName));
        const ce = removeColumnError(columns, columnName);
        if (ce != null) return err(invalidSchema(ce));

        const sqlName = sqlTableName(tableName);
        // Its indexes go with it
        return changeSchema(tableName, async (client) => {
          await client.query(
            `ALTER TABLE ${fqt(schema, sqlName)} DROP COLUMN ${q(columnName)}`,
          );
          await logMigration(client, tableName, "removeColumn", { columnName });
        });
      },

      renameColumn: async function (
        tableName: string,
        oldName: string,
        newName: string,
      ) {
        const columns = await tableColumns(tableName);
        if (columns == null) return err(collectionNotFound(tableName));
        const ce = renameColumnError(columns, oldName, newName);
        if (ce != null) return err(invalidSchema(ce));

        const sqlName = sqlTableName(tableName);
        return changeSchema(tableName, async (client) => {
          await client.query(
            `ALTER TABLE ${fqt(schema, sqlName)} RENAME COLUMN ${q(oldName)} TO ${q(newName)}`,
          );
          await logMigration(client, tableName, "renameColumn", {
            oldName,
            newName,
          });
        });
      },

      alterColumn: async function (
        tableName: string,
        columnName: string,
        changes: Partial<ColumnDef>,
      ) {
        const columns = await tableColumns(tableName);
        if (columns == null) return err(collectionNotFound(tableName));

        const sqlName = sqlTableName(tableName);
        const table = fqt(schema, sqlName);
        const [re, res] = await safeTry(
          // In id order: a refusal names the first value that can't convert
          getPool().query(`SELECT * FROM ${table} ORDER BY id COLLATE "C"`),
        );
        if (re) return err(externalError(re));
        const rows = res.rows.map((r: Row) => parseTableRow(r, columns));
        const altered = alterColumn(
          columns,
          columnName,
          changes,
          rows.map((r: Row) => r[columnName]),
        );
        if ("error" in altered) return err(invalidSchema(altered.error));
        const { column, values } = altered.value;
        const old = columns.find((c) => c.name === columnName)!;
        const col = q(columnName);

        // Values are converted as everywhere else, not by SQL casts
        return changeSchema(tableName, async (client) => {
          await client.query(
            `ALTER TABLE ${table} ALTER COLUMN ${col} DROP NOT NULL, ALTER COLUMN ${col} DROP DEFAULT`,
          );
          if (column.type !== old.type) {
            await client.query(
              `ALTER TABLE ${table} ALTER COLUMN ${col} TYPE ${columnTypeToPg(column.type)} USING NULL`,
            );
            for (const [i, row] of rows.entries()) {
              await client.query(
                `UPDATE ${table} SET ${col} = $1 WHERE id = $2`,
                [toPgValue(values[i], column.type), row.id],
              );
            }
          }
          if (column.required === true) {
            await client.query(
              `ALTER TABLE ${table} ALTER COLUMN ${col} SET NOT NULL`,
            );
          }
          if (column.default !== undefined) {
            await client.query(
              `ALTER TABLE ${table} ALTER COLUMN ${col} SET DEFAULT ${defaultToSql(column.default, column.type)}`,
            );
          }
          await logMigration(client, tableName, "alterColumn", {
            columnName,
            changes,
          });
        });
      },

      createIndex: async function (
        tableName: string,
        indexName: string,
        columns: string | string[],
        opts: { unique?: boolean; contains?: boolean } = {},
      ) {
        const tableCols = await tableColumns(tableName);
        if (tableCols == null) return err(collectionNotFound(tableName));
        const cols = [columns].flat();
        const contains = opts.contains === true;
        const ce = createIndexError(tableCols, cols, contains);
        if (ce != null) return err(invalidSchema(ce));

        const sqlName = sqlTableName(tableName);
        const idxName = `idx_${tableName}_${indexName}`;
        const unique = opts.unique === true ? "UNIQUE " : "";
        // `$contains` compiles to `@>`, which jsonb_path_ops serves
        const on = contains
          ? `USING GIN (${cols.map((c) => `${q(c)} jsonb_path_ops`).join(", ")})`
          : `(${cols.map(q).join(", ")})`;
        const [e] = await safeTry(
          getPool().query(
            `CREATE ${unique}INDEX IF NOT EXISTS ${q(idxName)} ON ${fqt(schema, sqlName)} ${on}`,
          ),
        );
        if (e == null) return ok(undefined);
        if (uniqueViolation(e) != null) {
          return err(
            invalidSchema(
              `Index ${indexName}: rows share the same ${cols.join(", ")}`,
            ),
          );
        }
        return err(externalError(e));
      },
    },

    // ── Reads ─────────────────────────────────────────────────

    getById: async function <T>(tableName: string, id: string) {
      const columns = await tableColumns(tableName);
      if (columns == null) return err(collectionNotFound(tableName));
      const sqlName = sqlTableName(tableName);
      const [e, res] = await safeTry(
        getPool().query(`SELECT * FROM ${fqt(schema, sqlName)} WHERE id = $1`, [
          id,
        ]),
      );
      if (e) return err(externalError(e));
      if (res.rows.length === 0) return ok(null as T | null);
      return ok(parseTableRow(res.rows[0], columns) as T);
    },

    query: async function <T>(tableName: string, opts: TableQuery = {}) {
      const columns = await tableColumns(tableName);
      if (columns == null) return err(collectionNotFound(tableName));
      const qe = tableQueryError(opts, columns);
      if (qe != null) return err(invalidQuery(qe));

      const selected = selectedColumns(opts.select, columns);
      const { where, params, paramCount } = buildWhereClause(
        opts.where,
        columns,
      );
      const { clause: limitClause, params: limitParams } = buildLimitClause(
        opts.limit,
        opts.offset,
        paramCount + 1,
      );
      const orderBy = buildColumnOrderByClause(
        opts.orderBy,
        collation(columns),
      );

      const sqlName = sqlTableName(tableName);
      const sql = `SELECT ${buildSelectClause(selected)} FROM ${fqt(schema, sqlName)} ${where} ${orderBy} ${limitClause}`;
      const [e, res] = await safeTry(
        getPool().query(sql, [...params, ...limitParams]),
      );
      if (e) return err(externalError(e));
      return ok(res.rows.map((r: Row) => parseTableRow(r, selected)) as T[]);
    },

    count: async function (tableName: string, opts: TableWhereOptions = {}) {
      const columns = await tableColumns(tableName);
      if (columns == null) return err(collectionNotFound(tableName));
      const qe = tableQueryError({ where: opts.where }, columns);
      if (qe != null) return err(invalidQuery(qe));
      const { where, params } = buildWhereClause(opts.where, columns);
      const sqlName = sqlTableName(tableName);
      const sql = `SELECT COUNT(*)::integer as cnt FROM ${fqt(schema, sqlName)} ${where}`;

      const [e, res] = await safeTry(getPool().query(sql, params));
      if (e) return err(externalError(e));
      return ok(res.rows[0].cnt as number);
    },

    // ── Writes ────────────────────────────────────────────────

    insert: async function (tableName: string, row: Row) {
      const columns = await tableColumns(tableName);
      if (columns == null) return err(collectionNotFound(tableName));
      const c = checkInsert(columns, row);
      if ("error" in c) return err(invalidRow(c.error));
      const sqlName = sqlTableName(tableName);
      const inserted = await insertRows(sqlName, columns, [c.value]);
      if (!inserted.success) return inserted;
      notify(sqlName, null, inserted.value[0]!);
      return ok(inserted.value[0]!.id as string);
    },

    insertMany: async function (tableName: string, rows: Row[]) {
      const columns = await tableColumns(tableName);
      if (columns == null) return err(collectionNotFound(tableName));
      if (rows.length === 0) return ok([]);
      const checked: Row[] = [];
      for (const row of rows) {
        const c = checkInsert(columns, row);
        if ("error" in c) return err(invalidRow(c.error));
        checked.push(c.value);
      }
      const sqlName = sqlTableName(tableName);
      const inserted = await insertRows(sqlName, columns, checked);
      if (!inserted.success) return inserted;
      for (const r of inserted.value) notify(sqlName, null, r);
      return ok(checked.map((r) => r.id as string));
    },

    update: async function (tableName: string, id: string, changes: Row) {
      const columns = await tableColumns(tableName);
      if (columns == null) return err(collectionNotFound(tableName));
      const c = checkUpdate(columns, id, changes);
      if ("error" in c) return err(invalidRow(c.error));
      const set = Object.entries(c.value);
      if (set.length === 0) return ok(undefined);

      const types = new Map(columns.map((col) => [col.name, col.type]));
      const sqlName = sqlTableName(tableName);
      const oldRows = await rowsBeforeWrite(sqlName, columns, "WHERE id = $1", [
        id,
      ]);
      if (!oldRows.success) return oldRows;
      const [e, res] = await safeTry(
        getPool().query(
          `UPDATE ${fqt(schema, sqlName)} SET ${set.map(([k], i) => `${q(k)} = $${i + 1}`).join(", ")} WHERE id = $${set.length + 1} RETURNING *`,
          [...set.map(([k, v]) => toPgValue(v, types.get(k)!)), id],
        ),
      );
      if (e) return err(uniqueViolation(e) ?? externalError(e));
      if (res.rows.length > 0) {
        notify(
          sqlName,
          oldRows.value[0] ?? null,
          parseTableRow(res.rows[0], columns),
        );
      }
      return ok(undefined);
    },

    upsert: async function (tableName: string, row: Row) {
      const columns = await tableColumns(tableName);
      if (columns == null) return err(collectionNotFound(tableName));
      const c = checkInsert(columns, row);
      if ("error" in c) return err(invalidRow(c.error));
      const sqlName = sqlTableName(tableName);
      if (c.value.id == null) {
        const inserted = await insertRows(sqlName, columns, [c.value]);
        if (!inserted.success) return inserted;
        notify(sqlName, null, inserted.value[0]!);
        return ok(inserted.value[0]!.id as string);
      }

      const colNames = ["id", ...columns.map((col) => col.name)];
      const values = [
        c.value.id,
        ...columns.map((col) => toPgValue(c.value[col.name], col.type)),
      ];
      // An existing row is replaced whole
      const conflict =
        columns.length > 0
          ? `ON CONFLICT(id) DO UPDATE SET ${columns.map((col) => `${q(col.name)} = EXCLUDED.${q(col.name)}`).join(", ")}`
          : `ON CONFLICT(id) DO NOTHING`;

      const oldRows = await rowsBeforeWrite(sqlName, columns, "WHERE id = $1", [
        c.value.id,
      ]);
      if (!oldRows.success) return oldRows;
      const [e, res] = await safeTry(
        getPool().query(
          `INSERT INTO ${fqt(schema, sqlName)} (${colNames.map(q).join(", ")}) VALUES (${colNames.map((_, i) => `$${i + 1}`).join(", ")}) ${conflict} RETURNING *`,
          values,
        ),
      );
      if (e) return err(uniqueViolation(e) ?? externalError(e));
      if (res.rows.length > 0) {
        notify(
          sqlName,
          oldRows.value[0] ?? null,
          parseTableRow(res.rows[0], columns),
        );
      }
      return ok(c.value.id as string);
    },

    delete: async function (tableName: string, id: string) {
      const columns = await tableColumns(tableName);
      if (columns == null) return err(collectionNotFound(tableName));
      const sqlName = sqlTableName(tableName);
      const [e, res] = await safeTry(
        getPool().query(
          `DELETE FROM ${fqt(schema, sqlName)} WHERE id = $1 RETURNING *`,
          [id],
        ),
      );
      if (e) return err(externalError(e));
      for (const r of res.rows)
        notify(sqlName, parseTableRow(r, columns), null);
      return ok(undefined);
    },

    deleteWhere: async function (
      tableName: string,
      opts: TableWhereOptions = {},
    ) {
      const columns = await tableColumns(tableName);
      if (columns == null) return err(collectionNotFound(tableName));
      const qe = tableQueryError({ where: opts.where }, columns);
      if (qe != null) return err(invalidQuery(qe));
      const { where, params } = buildWhereClause(opts.where, columns);
      const sqlName = sqlTableName(tableName);

      const [e, res] = await safeTry(
        getPool().query(
          `DELETE FROM ${fqt(schema, sqlName)} ${where} RETURNING *`,
          params,
        ),
      );
      if (e) return err(externalError(e));
      // Changes of one write go out in id order
      for (const r of (res.rows as Row[]).sort(rowComparator(undefined))) {
        notify(sqlName, parseTableRow(r, columns), null);
      }
      return ok(res.rowCount ?? 0);
    },

    // ── Subscriptions ─────────────────────────────────────────

    subscribe: async function (tableName: string, opts: TableQuery = {}) {
      const columns = await tableColumns(tableName);
      if (columns == null) return err(collectionNotFound(tableName));
      const qe = tableQueryError({ where: opts.where }, columns);
      if (qe != null) return err(invalidQuery(qe));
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

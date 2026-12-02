/**
 * Mock TableDB implementation — in-memory schema-defined tables.
 * Implements the SQL-shaped TableDB interface.
 */
import { uuidv4, uuidv7 } from "uuidv7";
import _ from "lodash";

import type { ColumnDef } from "@bzr/bazaar-types";
import { getFilter, jsFilter } from "../filter/filter.ts";
import type { TableDB, TableQuery, TableWhereOptions } from "../table/types.ts";
import type { SubEntry } from "../collection/types.ts";
import type { SubscriptionChange } from "../../types/api.ts";
import { ok, err } from "../../types/result.ts";
import type { Result } from "../../types/result.ts";
import type { DbError } from "../../types/db-error.ts";
import {
  collectionNotFound,
  duplicateId,
  duplicateValue,
  keyGenFailed,
  invalidQuery,
  invalidRow,
  invalidSchema,
} from "../../types/db-error.ts";
import { tableQueryError, tableWhere } from "../query.ts";
import { compareStrings, rowComparator } from "../order.ts";
import { selectedColumns, notifySubscribers } from "../sql-shared.ts";
import {
  MIGRATIONS_TABLE,
  MIGRATIONS_COLUMNS,
  checkInsert,
  checkUpdate,
  columnValue,
  createTableError,
  addColumnError,
  removeColumnError,
  renameColumnError,
  alterColumn,
  createIndexError,
  normalizeColumn,
} from "./schema-shared.ts";

// ── Types ─────────────────────────────────────────────────────

interface MockIndex {
  name: string;
  columns: string[];
  unique: boolean;
}

interface MockTable {
  columns: ColumnDef[];
  rows: Record<string, unknown>[];
  indexes: MockIndex[];
  subscriptions: Record<string, SubEntry>;
}

type Row = Record<string, unknown>;

// ── Factory function ──────────────────────────────────────────

export function createMockTableDb(dbName: string): TableDB {
  const tables: Record<string, MockTable> = {};
  const parseJsFilter = getFilter(jsFilter);

  // Self-manage _table_migrations
  tables[MIGRATIONS_TABLE] = {
    columns: MIGRATIONS_COLUMNS.map((c) => ({ ...c })),
    rows: [],
    indexes: [],
    subscriptions: {},
  };

  function getTable(tableName: string): MockTable | undefined {
    return tables[tableName];
  }

  function notify(table: MockTable, oldRow: Row | null, newRow: Row | null) {
    notifySubscribers(
      table.subscriptions,
      _.cloneDeep(oldRow),
      _.cloneDeep(newRow),
    );
  }

  function matching(table: MockTable, where: TableWhereOptions["where"]) {
    const w = tableWhere(where, table.columns);
    return w == null ? table.rows : table.rows.filter(parseJsFilter(w));
  }

  /** The unique index `row` would break, if any (ignoring row `selfId`). */
  function uniqueError(
    table: MockTable,
    rows: Row[],
    row: Row,
    selfId?: unknown,
  ): DbError | null {
    for (const index of table.indexes) {
      if (!index.unique) continue;
      const key = index.columns.map((c) => row[c]);
      if (key.some((v) => v == null)) continue;
      const clash = rows.some(
        (r) =>
          r.id !== selfId &&
          r !== row &&
          index.columns.every((c, i) => _.isEqual(r[c], key[i])),
      );
      if (clash) return duplicateValue(index.columns);
    }
    return null;
  }

  function logMigration(
    tableName: string,
    action: string,
    details: Record<string, unknown>,
  ) {
    const log = tables[MIGRATIONS_TABLE]!.rows;
    log.push({
      id: uuidv7(),
      tableName,
      version: log.filter((r) => r.tableName === tableName).length + 1,
      action,
      details,
      ts: new Date().toISOString(),
    });
  }

  /** Insert checked rows, all or none. */
  function insertRows(
    table: MockTable,
    rows: Record<string, unknown>[],
  ): Result<string[], DbError> {
    const checked: Row[] = [];
    for (const row of rows) {
      const c = checkInsert(table.columns, row);
      if ("error" in c) return err(invalidRow(c.error));
      checked.push(c.value);
    }
    const all = [...table.rows];
    for (const row of checked) {
      if (row.id == null) {
        let tries = 0;
        do {
          if (tries++ === 10) return err(keyGenFailed());
          row.id = uuidv7();
        } while (all.some((r) => r.id === row.id));
      } else if (all.some((r) => r.id === row.id)) {
        return err(duplicateId());
      }
      const e = uniqueError(table, all, row);
      if (e != null) return err(e);
      all.push(row);
    }
    table.rows = all;
    for (const row of checked) notify(table, null, row);
    return ok(checked.map((r) => r.id as string));
  }

  return {
    name: dbName,

    close: async function (): Promise<void> {
      for (const k of Object.keys(tables)) delete tables[k];
    },

    schema: {
      createTable: async function (tableName: string, columns: ColumnDef[]) {
        if (tables[tableName] != null) return ok(false);
        const e = createTableError(columns);
        if (e != null) return err(invalidSchema(e));
        tables[tableName] = {
          columns: columns.map(normalizeColumn),
          rows: [],
          indexes: [],
          subscriptions: {},
        };
        return ok(true);
      },

      dropTable: async function (tableName: string) {
        delete tables[tableName];
        const mt = tables[MIGRATIONS_TABLE];
        if (mt) {
          mt.rows = mt.rows.filter((r) => r.tableName !== tableName);
        }
        return ok(undefined);
      },

      listTables: async function () {
        return ok(Object.keys(tables).sort(compareStrings));
      },

      describeTable: async function (tableName: string) {
        const table = getTable(tableName);
        if (table == null) return ok(null);
        return ok(_.cloneDeep(table.columns));
      },

      addColumn: async function (tableName: string, column: ColumnDef) {
        const table = getTable(tableName);
        if (table == null) return err(collectionNotFound(tableName));
        const e = addColumnError(table.columns, column);
        if (e != null) return err(invalidSchema(e));
        const fill = columnValue(column.type, column.default);
        table.columns.push(normalizeColumn(column));
        for (const row of table.rows) {
          row[column.name] = "value" in fill ? fill.value : null;
        }
        logMigration(tableName, "addColumn", { column });
        return ok(undefined);
      },

      removeColumn: async function (tableName: string, columnName: string) {
        const table = getTable(tableName);
        if (table == null) return err(collectionNotFound(tableName));
        const e = removeColumnError(table.columns, columnName);
        if (e != null) return err(invalidSchema(e));
        table.columns = table.columns.filter((c) => c.name !== columnName);
        table.indexes = table.indexes.filter(
          (i) => !i.columns.includes(columnName),
        );
        for (const row of table.rows) delete row[columnName];
        logMigration(tableName, "removeColumn", { columnName });
        return ok(undefined);
      },

      renameColumn: async function (
        tableName: string,
        oldName: string,
        newName: string,
      ) {
        const table = getTable(tableName);
        if (table == null) return err(collectionNotFound(tableName));
        const e = renameColumnError(table.columns, oldName, newName);
        if (e != null) return err(invalidSchema(e));
        table.columns.find((c) => c.name === oldName)!.name = newName;
        for (const index of table.indexes) {
          index.columns = index.columns.map((c) =>
            c === oldName ? newName : c,
          );
        }
        for (const row of table.rows) {
          row[newName] = row[oldName];
          delete row[oldName];
        }
        logMigration(tableName, "renameColumn", { oldName, newName });
        return ok(undefined);
      },

      alterColumn: async function (
        tableName: string,
        columnName: string,
        changes: Partial<ColumnDef>,
      ) {
        const table = getTable(tableName);
        if (table == null) return err(collectionNotFound(tableName));
        // In id order, as the SQL backends read them
        const rows = [...table.rows].sort(rowComparator(undefined));
        const altered = alterColumn(
          table.columns,
          columnName,
          changes,
          rows.map((r) => r[columnName]),
        );
        if ("error" in altered) return err(invalidSchema(altered.error));
        const { column, values } = altered.value;
        table.columns = table.columns.map((c) =>
          c.name === columnName ? column : c,
        );
        rows.forEach((row, i) => (row[columnName] = values[i]));
        logMigration(tableName, "alterColumn", { columnName, changes });
        return ok(undefined);
      },

      createIndex: async function (
        tableName: string,
        indexName: string,
        columns: string | string[],
        opts: { unique?: boolean; contains?: boolean } = {},
      ) {
        const table = getTable(tableName);
        if (table == null) return err(collectionNotFound(tableName));
        const cols = [columns].flat();
        const e = createIndexError(table.columns, cols, opts.contains === true);
        if (e != null) return err(invalidSchema(e));
        if (opts.contains === true) return ok(undefined);
        if (table.indexes.some((i) => i.name === indexName)) {
          return ok(undefined);
        }
        const index = {
          name: indexName,
          columns: cols,
          unique: opts.unique === true,
        };
        const probe = { ...table, indexes: [index] };
        for (const row of table.rows) {
          if (uniqueError(probe, table.rows, row, row.id) != null) {
            return err(
              invalidSchema(
                `Index ${indexName}: rows share the same ${cols.join(", ")}`,
              ),
            );
          }
        }
        table.indexes.push(index);
        return ok(undefined);
      },
    },

    // ── Reads ──────────────────────────────────────────────────

    query: async function <T>(tableName: string, opts: TableQuery = {}) {
      const table = getTable(tableName);
      if (table == null) return err(collectionNotFound(tableName));
      const e = tableQueryError(opts, table.columns);
      if (e != null) return err(invalidQuery(e));

      const rows = [...matching(table, opts.where)];
      rows.sort(rowComparator(opts.orderBy));
      const offset = opts.offset ?? 0;
      const page = rows.slice(
        offset,
        opts.limit != null ? offset + opts.limit : undefined,
      );

      const columns = selectedColumns(opts.select, table.columns);
      return ok(
        page.map((r) =>
          _.cloneDeep({
            id: r.id,
            ...Object.fromEntries(columns.map((c) => [c.name, r[c.name]])),
          }),
        ) as T[],
      );
    },

    count: async function (tableName: string, opts: TableWhereOptions = {}) {
      const table = getTable(tableName);
      if (table == null) return err(collectionNotFound(tableName));
      const e = tableQueryError({ where: opts.where }, table.columns);
      if (e != null) return err(invalidQuery(e));
      return ok(matching(table, opts.where).length);
    },

    getById: async function <T>(tableName: string, id: string) {
      const table = getTable(tableName);
      if (table == null) return err(collectionNotFound(tableName));
      const row = table.rows.find((r) => r.id === id);
      if (row == null) return ok(null as T | null);
      return ok(_.cloneDeep(row) as T);
    },

    // ── Writes ─────────────────────────────────────────────────

    insert: async function (tableName: string, row: Record<string, unknown>) {
      const table = getTable(tableName);
      if (table == null) return err(collectionNotFound(tableName));
      const ids = insertRows(table, [row]);
      return ids.success ? ok(ids.value[0]!) : ids;
    },

    insertMany: async function (
      tableName: string,
      rows: Record<string, unknown>[],
    ) {
      const table = getTable(tableName);
      if (table == null) return err(collectionNotFound(tableName));
      return insertRows(table, rows);
    },

    update: async function (
      tableName: string,
      id: string,
      changes: Record<string, unknown>,
    ) {
      const table = getTable(tableName);
      if (table == null) return err(collectionNotFound(tableName));
      const c = checkUpdate(table.columns, id, changes);
      if ("error" in c) return err(invalidRow(c.error));

      const idx = table.rows.findIndex((r) => r.id === id);
      if (idx === -1) return ok(undefined);
      const oldRow = table.rows[idx]!;
      const newRow = { ...oldRow, ...c.value };
      const e = uniqueError(table, table.rows, newRow, id);
      if (e != null) return err(e);
      table.rows[idx] = newRow;
      notify(table, oldRow, newRow);
      return ok(undefined);
    },

    upsert: async function (tableName: string, row: Record<string, unknown>) {
      const table = getTable(tableName);
      if (table == null) return err(collectionNotFound(tableName));
      const c = checkInsert(table.columns, row);
      if ("error" in c) return err(invalidRow(c.error));

      const idx = table.rows.findIndex((r) => r.id === row.id);
      if (row.id == null || idx === -1) {
        const ids = insertRows(table, [row]);
        return ids.success ? ok(ids.value[0]!) : ids;
      }
      // An existing row is replaced whole
      const oldRow = table.rows[idx]!;
      const newRow = { ...c.value, id: row.id };
      const e = uniqueError(table, table.rows, newRow, row.id);
      if (e != null) return err(e);
      table.rows[idx] = newRow;
      notify(table, oldRow, newRow);
      return ok(row.id as string);
    },

    delete: async function (tableName: string, id: string) {
      const table = getTable(tableName);
      if (table == null) return err(collectionNotFound(tableName));
      const idx = table.rows.findIndex((r) => r.id === id);
      if (idx !== -1) {
        const [oldRow] = table.rows.splice(idx, 1);
        notify(table, oldRow!, null);
      }
      return ok(undefined);
    },

    deleteWhere: async function (
      tableName: string,
      opts: TableWhereOptions = {},
    ) {
      const table = getTable(tableName);
      if (table == null) return err(collectionNotFound(tableName));
      const e = tableQueryError({ where: opts.where }, table.columns);
      if (e != null) return err(invalidQuery(e));

      const doomed = new Set(matching(table, opts.where));
      table.rows = table.rows.filter((r) => !doomed.has(r));
      for (const row of [...doomed].sort(rowComparator(undefined))) {
        notify(table, row, null);
      }
      return ok(doomed.size);
    },

    // ── Subscriptions ──────────────────────────────────────────

    subscribe: async function (tableName: string, opts: TableQuery = {}) {
      const table = getTable(tableName);
      if (table == null) return err(collectionNotFound(tableName));
      const e = tableQueryError({ where: opts.where }, table.columns);
      if (e != null) return err(invalidQuery(e));

      const sId = uuidv4();

      table.subscriptions[sId] = {
        jsPredicate:
          opts.where != null
            ? parseJsFilter(tableWhere(opts.where, table.columns)!)
            : () => true,
      };

      return ok({
        close: () => {
          delete table.subscriptions[sId];
        },
        each: (
          onChange: (err: Error | null, change: SubscriptionChange) => void,
        ) => {
          if (table.subscriptions[sId] != null) {
            table.subscriptions[sId]!.onChange = onChange;
          }
        },
      });
    },
  };
}

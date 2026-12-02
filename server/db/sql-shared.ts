/**
 * Shared SQL utilities used by both SQLite and PostgreSQL backends,
 * for both CollectionDB and TableDB implementations.
 */
import _ from "lodash";
import type { ColumnDef, FilterObject } from "@bzr/bazaar-types";
import { getFilter, jsFilter } from "./filter/filter.ts";
import type { SubEntry } from "./collection/types.ts";

// ── Identifier quoting ──────────────────────────────────────────

/** Double-quote a SQL identifier, escaping embedded double-quotes. */
export const q = (name: string) => `"${name.replace(/"/g, '""')}"`;

/** Fully-qualified table: "schema"."table" */
export const fqt = (schema: string, table: string) =>
  `${q(schema)}.${q(table)}`;

/**
 * Renumber `?` placeholders to `$1`, `$2`, ... starting from `startIndex`.
 * A `?` inside a quoted string or identifier (e.g. a key) is left alone.
 */
export function renumberParams(sql: string, startIndex: number = 1): string {
  let idx = startIndex;
  return sql.replace(/'[^']*'|"[^"]*"|\?/g, (m) =>
    m === "?" ? `$${idx++}` : m,
  );
}

// ── JS filter predicate (used by subscriptions) ─────────────────

const parseJsFilter = getFilter(jsFilter);

/** Build a JS predicate function for in-memory subscription matching. */
export function buildJsPredicate(queryOptions: {
  filter?: FilterObject;
}): (el: Record<string, unknown>) => boolean {
  if (queryOptions.filter) {
    return parseJsFilter(queryOptions.filter);
  }
  return () => true;
}

/**
 * Send a change to the subscriptions it concerns. A filtered subscription
 * sees a row entering (oldDoc null), leaving (newDoc null) or changing.
 */
export function notifySubscribers(
  subs: Record<string, SubEntry> | undefined,
  oldDoc: Record<string, unknown> | null,
  newDoc: Record<string, unknown> | null,
): void {
  if (subs == null) return;
  const docId = newDoc?.id ?? oldDoc?.id;

  for (const sId in subs) {
    const sub = subs[sId]!;
    if (!sub.onChange) continue;

    if (sub.docId !== undefined) {
      if (docId !== sub.docId) continue;
      // A write that changed nothing isn't a change
      if (_.isEqual(oldDoc, newDoc)) continue;
      sub.onChange(null, { oldDoc, newDoc });
      continue;
    }

    if (sub.jsPredicate) {
      const oldMatches = oldDoc ? sub.jsPredicate(oldDoc) : false;
      const newMatches = newDoc ? sub.jsPredicate(newDoc) : false;

      if (!oldMatches && !newMatches) continue;

      if (oldMatches && newMatches) {
        if (!_.isEqual(oldDoc, newDoc)) {
          sub.onChange(null, { oldDoc, newDoc });
        }
      } else if (oldMatches && !newMatches) {
        sub.onChange(null, { oldDoc, newDoc: null });
      } else {
        sub.onChange(null, { oldDoc: null, newDoc });
      }
    }
  }
}

// ── ORDER BY (table — real columns) ─────────────────────────────

/**
 * ORDER BY in the shared order (db/order.ts): nulls first ascending, last
 * descending, then id. `collate` adds a collation for text columns.
 */
export function buildColumnOrderByClause(
  orderBy: Record<string, string> | undefined,
  collate: (column: string) => string = () => "",
): string {
  const terms = Object.entries(orderBy ?? {}).map(([column, dir]) =>
    dir === "desc"
      ? `${q(column)}${collate(column)} DESC NULLS LAST`
      : `${q(column)}${collate(column)} ASC NULLS FIRST`,
  );
  return `ORDER BY ${[...terms, `id${collate("id")} ASC`].join(", ")}`;
}

// ── SELECT clause (table — real columns) ────────────────────────

/** SELECT columns: the ones asked for (checked by the caller) and id, or all. */
export function selectedColumns(
  select: string[] | undefined,
  columns: ColumnDef[],
): ColumnDef[] {
  if (!select || select.length === 0) return columns;
  return columns.filter((c) => select.includes(c.name));
}

/** Build a SELECT clause for table queries. */
export function buildSelectClause(columns: ColumnDef[]): string {
  return ["id", ...columns.map((c) => c.name)].map(q).join(", ");
}

// ── Row parsing (table — real columns) ──────────────────────────

/**
 * Parse a raw SQL row into a typed record, applying per-column value conversion.
 * @param row - raw row from SQL query
 * @param columns - column definitions (excluding 'id')
 * @param parseValue - backend-specific value parser (e.g. SQLite boolean 1→true, PG date→ISO string)
 */
export function parseRow(
  row: Record<string, unknown>,
  columns: ColumnDef[],
  parseValue: (value: unknown, type: ColumnDef["type"]) => unknown,
): Record<string, unknown> {
  const result: Record<string, unknown> = { id: row.id };
  for (const col of columns) {
    result[col.name] = parseValue(row[col.name], col.type);
  }
  return result;
}

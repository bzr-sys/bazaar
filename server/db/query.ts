// ── Query checks ──────────────────────────────────────────────
// Every backend refuses the same queries with the same message.

import type { ColumnDef, CollectionGetAllOptions } from "@bzr/bazaar-types";
import { filterError, tableFilterError } from "./filter/filter.ts";
import { orderByError, rangeError } from "./order.ts";
import type { FilterObject } from "@bzr/bazaar-types";
import type { TableQuery } from "./table/types.ts";
import { columnValue } from "./table/schema-shared.ts";

/** Why a collection query is invalid, or null. */
export function collectionQueryError(
  o: CollectionGetAllOptions,
): string | null {
  return (
    (o.filter !== undefined ? filterError(o.filter) : null) ??
    orderByError(o.orderBy) ??
    rangeError({ startOffset: o.startOffset, endOffset: o.endOffset })
  );
}

/** Why a table query doesn't fit the table's columns, or null. */
export function tableQueryError(
  o: TableQuery,
  columns: ColumnDef[],
): string | null {
  const types = new Map(columns.map((c) => [c.name, c.type]));
  types.set("id", "string");
  if (o.where !== undefined) {
    const e = tableFilterError(o.where, columns);
    if (e != null) return e;
  }
  const e =
    orderByError(o.orderBy) ?? rangeError({ limit: o.limit, offset: o.offset });
  if (e != null) return e;
  for (const key of Object.keys(o.orderBy ?? {})) {
    const type = types.get(key);
    if (type == null) return `orderBy.${key}: no column ${key}`;
    if (type === "json") return `orderBy.${key}: json columns can't be ordered`;
  }
  for (const key of o.select ?? []) {
    if (!types.has(key)) return `select: no column ${key}`;
  }
  return null;
}

/**
 * A checked table filter with datetimes as stored (ISO text), so every
 * backend compares the same instant.
 */
export function tableWhere(
  where: FilterObject | undefined,
  columns: ColumnDef[],
): FilterObject | undefined {
  const datetimes = new Set(
    columns.filter((c) => c.type === "datetime").map((c) => c.name),
  );
  if (where == null || datetimes.size === 0) return where;
  const iso = (v: unknown) => {
    const c = columnValue("datetime", v);
    return "value" in c ? c.value : v;
  };
  const walk = (f: FilterObject): FilterObject =>
    Object.fromEntries<unknown>(
      Object.entries(f).map(([k, v]) => {
        if (k === "$and" || k === "$or")
          return [k, (v as FilterObject[]).map(walk)];
        if (k === "$not") return [k, walk(v as FilterObject)];
        if (!datetimes.has(k)) return [k, v];
        if (v === null || typeof v !== "object") return [k, iso(v)];
        return [
          k,
          Object.fromEntries(
            Object.entries(v).map(([op, o]) => [
              op,
              Array.isArray(o) ? o.map(iso) : iso(o),
            ]),
          ),
        ];
      }),
    ) as FilterObject;
  return walk(where);
}

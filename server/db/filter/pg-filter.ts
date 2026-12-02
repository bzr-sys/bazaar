// ── PG filter factories for getFilter() ───────────────────────
// One for JSONB documents (CollectionDB), one for typed columns (TableDB).
//
// Each method returns { sql: string, params: unknown[] } using ? placeholders.
// A post-processing step renumbers them to $1, $2, ... before executing.

import type { ColumnType } from "@bzr/bazaar-types";
import type { FilterType, Scalar } from "./filter.ts";
import { fieldPath } from "../fields.ts";

export type SqlFragment = { sql: string; params: unknown[] };

/** Escape a JSONB key for use in single-quoted SQL string context. */
export const escKey = (key: string) => key.replace(/'/g, "''");

/** A document field as jsonb, and as text. */
export function jsonbField(key: string): { json: string; text: string } {
  const path = fieldPath(key);
  if (path.length === 1 && typeof path[0] === "string") {
    return {
      json: `(data->'${escKey(path[0])}')`,
      text: `(data->>'${escKey(path[0])}')`,
    };
  }
  const elems = path.map((p) => `"${String(p).replace(/[\\"]/g, "\\$&")}"`);
  const arr = escKey(`{${elems.join(",")}}`);
  return { json: `(data#>'${arr}')`, text: `(data#>>'${arr}')` };
}

type Leaves = Omit<FilterType<SqlFragment>, "and" | "or" | "not" | "ne" | "in">;

/** and/or/not and the operators built from them. */
function withLogic(leaves: Leaves): FilterType<SqlFragment> {
  const or = (array: SqlFragment[]): SqlFragment => {
    if (array.length === 0) return { sql: "FALSE", params: [] };
    return {
      sql: `(${array.map((a) => a.sql).join(" OR ")})`,
      params: array.flatMap((a) => a.params),
    };
  };
  // A comparison with a missing field is NULL; NOT keeps it unmatched
  const not = (filter: SqlFragment): SqlFragment => ({
    sql: `(NOT COALESCE(${filter.sql}, FALSE))`,
    params: filter.params,
  });
  return {
    ...leaves,
    and: (array) => {
      if (array.length === 0) return { sql: "TRUE", params: [] };
      return {
        sql: `(${array.map((a) => a.sql).join(" AND ")})`,
        params: array.flatMap((a) => a.params),
      };
    },
    or,
    not,
    ne: (key, x) => not(leaves.eq(key, x)),
    in: (key, xs) => or(xs.map((x) => leaves.eq(key, x))),
  };
}

const jsonbCompare =
  (op: string) =>
  (key: string, x: string | number): SqlFragment => {
    const f = jsonbField(key);
    // jsonb orders strings by the database collation, JS by code point
    return typeof x === "number"
      ? {
          sql: `(${f.json} ${op} ?::jsonb AND jsonb_typeof(${f.json}) = 'number')`,
          params: [JSON.stringify(x)],
        }
      : {
          sql: `(${f.text} COLLATE "C" ${op} ? AND jsonb_typeof(${f.json}) = 'string')`,
          params: [x],
        };
  };

/** Filter for JSONB documents: values only match values of the same type. */
export const pgFilter = withLogic({
  eq: (key, x: Scalar) => {
    const f = jsonbField(key);
    if (x === null) return { sql: `${f.text} IS NULL`, params: [] };
    return { sql: `${f.json} = ?::jsonb`, params: [JSON.stringify(x)] };
  },
  gt: jsonbCompare(">"),
  ge: jsonbCompare(">="),
  lt: jsonbCompare("<"),
  le: jsonbCompare("<="),
  contains: (key, x) => {
    const f = jsonbField(key);
    return {
      sql: `(${f.json} @> ?::jsonb AND jsonb_typeof(${f.json}) = 'array')`,
      params: [JSON.stringify([x])],
    };
  },
  startsWith: (key, x) => {
    const f = jsonbField(key);
    return {
      sql: `(starts_with(${f.text}, ?) AND jsonb_typeof(${f.json}) = 'string')`,
      params: [x],
    };
  },
});

const q = (name: string) => `"${name.replace(/"/g, '""')}"`;

/**
 * Filter for typed columns. Values match their column's type (the TableDB
 * checks the filter against the schema first).
 */
export function createPgColumnFilter(
  columnType: (key: string) => ColumnType | undefined,
): FilterType<SqlFragment> {
  const compare =
    (op: string) =>
    (key: string, x: string | number): SqlFragment => ({
      // Text sorts by the database collation unless told otherwise
      sql: `${q(key)}${columnType(key) === "string" ? ' COLLATE "C"' : ""} ${op} ?`,
      params: [x],
    });
  return withLogic({
    eq: (key, x) =>
      x === null
        ? { sql: `${q(key)} IS NULL`, params: [] }
        : { sql: `${q(key)} = ?`, params: [x] },
    gt: compare(">"),
    ge: compare(">="),
    lt: compare("<"),
    le: compare("<="),
    contains: (key, x) => ({
      sql: `(${q(key)} @> ?::jsonb AND jsonb_typeof(${q(key)}) = 'array')`,
      params: [JSON.stringify([x])],
    }),
    startsWith: (key, x) => ({
      sql: `starts_with(${q(key)}, ?)`,
      params: [x],
    }),
  });
}

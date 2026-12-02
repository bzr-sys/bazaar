// ── Shared SQLite filter for getFilter() ────────────────────────
// Parameterized by field accessors so both CollectionDB (JSON documents)
// and TableDB (typed columns) can share a single implementation.

import type { FilterType, Scalar } from "./filter.ts";
export type SqlFragment = { sql: string; params: unknown[] };

export interface SqliteFields {
  /** A field's value as SQL. */
  value: (key: string) => string;
  /** The JSON_TYPE/JSON_EACH arguments that address a field holding JSON. */
  json: (key: string) => string;
  /**
   * Documents: a field can hold any JSON type, so check it matches the
   * value's. Table columns have one type, checked against the schema.
   */
  typed: boolean;
}

const JSON_TYPES: Record<string, string> = {
  number: "IN ('integer', 'real')",
  string: "= 'text'",
};

export function createSqliteFilter({
  value,
  json,
  typed,
}: SqliteFields): FilterType<SqlFragment> {
  const sameType = (key: string, x: string | number) =>
    typed ? ` AND JSON_TYPE(${json(key)}) ${JSON_TYPES[typeof x]}` : "";

  const compare =
    (op: string) =>
    (key: string, x: string | number): SqlFragment => ({
      sql: `(${value(key)} ${op} ?${sameType(key, x)})`,
      params: [x],
    });

  const eq = (key: string, x: Scalar): SqlFragment => {
    if (x === null) return { sql: `${value(key)} IS NULL`, params: [] };
    if (typeof x === "boolean") {
      return typed
        ? { sql: `JSON_TYPE(${json(key)}) = '${x}'`, params: [] }
        : { sql: `${value(key)} = ?`, params: [x ? 1 : 0] };
    }
    return compare("=")(key, x);
  };

  const or = (array: SqlFragment[]): SqlFragment => {
    if (array.length === 0) return { sql: "0", params: [] };
    return {
      sql: `(${array.map((a) => a.sql).join(" OR ")})`,
      params: array.flatMap((a) => a.params),
    };
  };

  // A comparison with a missing field is NULL; NOT keeps it unmatched
  const not = (filter: SqlFragment): SqlFragment => ({
    sql: `(NOT COALESCE(${filter.sql}, 0))`,
    params: filter.params,
  });

  return {
    and: (array) => {
      if (array.length === 0) return { sql: "1", params: [] };
      return {
        sql: `(${array.map((a) => a.sql).join(" AND ")})`,
        params: array.flatMap((a) => a.params),
      };
    },
    or,
    not,
    eq,
    ne: (key, x) => not(eq(key, x)),
    gt: compare(">"),
    ge: compare(">="),
    lt: compare("<"),
    le: compare("<="),
    contains: (key, x) => {
      const match =
        typeof x === "boolean"
          ? `type = '${x}'`
          : `type ${JSON_TYPES[typeof x]} AND value = ?`;
      return {
        sql: `(JSON_TYPE(${json(key)}) = 'array' AND EXISTS (SELECT 1 FROM JSON_EACH(${json(key)}) WHERE ${match}))`,
        params: typeof x === "boolean" ? [] : [x],
      };
    },
    in: (key, xs) => or(xs.map((x) => eq(key, x))),
    // LIKE ignores case
    startsWith: (key, x) => ({
      sql: `(substr(${value(key)}, 1, length(?)) = ?${typed ? ` AND JSON_TYPE(${json(key)}) = 'text'` : ""})`,
      params: [x, x],
    }),
  };
}

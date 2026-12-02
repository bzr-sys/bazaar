import type { ColumnDef, ColumnType } from "@bzr/bazaar-types";
import { BINARY_OPS } from "./operators.ts";
import { fieldGetter, maxFieldKeyLength } from "../fields.ts";
import { compareStrings } from "../order.ts";
import { columnValue } from "../table/schema-shared.ts";

// FilterComparison and FilterObject types are defined in @bzr/bazaar/types
// and re-exported from server/types/api-responses.ts

/**
 * One meaning for every backend (ARCHITECTURE.md → Filters). `jsFilter` is the reference;
 * the SQL filters must select exactly what it selects.
 */
export interface FilterType<T> {
  and: (array: T[]) => T;
  or: (array: T[]) => T;
  not: (filter: T) => T;
  eq: (key: string, value: Scalar) => T;
  ne: (key: string, value: Scalar) => T;
  gt: (key: string, value: string | number) => T;
  ge: (key: string, value: string | number) => T;
  lt: (key: string, value: string | number) => T;
  le: (key: string, value: string | number) => T;
  contains: (key: string, value: string | number | boolean) => T;
  in: (key: string, value: Scalar[]) => T;
  startsWith: (key: string, value: string) => T;
}

export type Scalar = string | number | boolean | null;

// ── Validation ──────────────────────────────────────────────────

/** Tokens that resolve to a list of IDs. */
const LIST_TOKENS = ["$teams", "$groups", "$purchases"];

const isPlainObject = (v: unknown): v is Record<string, unknown> =>
  typeof v === "object" &&
  v !== null &&
  [Object.prototype, null].includes(Object.getPrototypeOf(v));
const isValue = (v: unknown) =>
  typeof v === "string" ||
  typeof v === "boolean" ||
  (typeof v === "number" && Number.isFinite(v));
const isScalar = (v: unknown) => v === null || v === undefined || isValue(v);
const isOrdered = (v: unknown) =>
  typeof v === "string" || (typeof v === "number" && Number.isFinite(v));

const OPERANDS: Record<
  string,
  { check: (v: unknown, tokens: boolean) => boolean; expects: string }
> = {
  $eq: { check: isScalar, expects: "a string, number, boolean or null" },
  $ne: { check: isScalar, expects: "a string, number, boolean or null" },
  $gt: { check: isOrdered, expects: "a string or number" },
  $ge: { check: isOrdered, expects: "a string or number" },
  $lt: { check: isOrdered, expects: "a string or number" },
  $le: { check: isOrdered, expects: "a string or number" },
  $contains: { check: isValue, expects: "a string, number or boolean" },
  $startsWith: { check: (v) => typeof v === "string", expects: "a string" },
  $in: {
    check: (v, tokens) =>
      (Array.isArray(v) && v.every(isScalar)) ||
      (tokens && LIST_TOKENS.includes(v as string)),
    expects: "an array of strings, numbers, booleans or nulls",
  },
  $containsAny: {
    check: (v, tokens) =>
      (Array.isArray(v) && v.every(isValue)) ||
      (tokens && LIST_TOKENS.includes(v as string)),
    expects: "an array of strings, numbers or booleans",
  },
};

/**
 * Why a filter is invalid, or null if it's valid. `tokens`: allow list
 * tokens (`$teams`, …) where a list goes, i.e. before they're resolved.
 */
export function filterError(
  filter: unknown,
  opts: { tokens?: boolean } = {},
  path = "filter",
): string | null {
  if (!isPlainObject(filter)) return `${path} must be an object`;
  for (const [key, value] of Object.entries(filter)) {
    if (key.length > maxFieldKeyLength) {
      return `${path}: a key can be at most ${maxFieldKeyLength} characters`;
    }
    const at = `${path}.${key}`;
    if (key === "$and" || key === "$or") {
      if (!Array.isArray(value)) return `${at} must be an array of filters`;
      for (let i = 0; i < value.length; i++) {
        const e = filterError(value[i], opts, `${at}[${i}]`);
        if (e != null) return e;
      }
    } else if (key === "$not") {
      const e = filterError(value, opts, at);
      if (e != null) return e;
    } else if (key.startsWith("$")) {
      return `${at}: unknown operator`;
    } else if (isPlainObject(value)) {
      const ops = Object.entries(value);
      if (ops.length === 0) return `${at} has no operator`;
      for (const [op, operand] of ops) {
        const o = OPERANDS[op];
        if (o == null) return `${at}.${op}: unknown operator`;
        if (!o.check(operand, opts.tokens === true)) {
          return `${at}.${op} must be ${o.expects}`;
        }
      }
    } else if (LIST_TOKENS.includes(value as string)) {
      return `${at}: ${value as string} is a list, use { $in: "${value as string}" }`;
    } else if (!isScalar(value)) {
      return `${at} must be a string, number, boolean, null or an operator object`;
    }
  }
  return null;
}

/**
 * Most terms in a payload's filter: keys, operators and `$containsAny`
 * values. Each costs a path parse and a test on every change a
 * subscription sees.
 */
export const maxFilterTerms = 200;

/** A valid filter's terms (see `maxFilterTerms`). */
export function filterTerms(filter: Record<string, unknown>): number {
  let n = 0;
  for (const [key, value] of Object.entries(filter)) {
    n++;
    if (key === "$and" || key === "$or") {
      for (const f of value as Record<string, unknown>[]) n += filterTerms(f);
    } else if (key === "$not") {
      n += filterTerms(value as Record<string, unknown>);
    } else if (isPlainObject(value)) {
      for (const [op, operand] of Object.entries(value)) {
        n +=
          op === "$containsAny" && Array.isArray(operand) ? operand.length : 1;
      }
    }
  }
  return n;
}

const COLUMN_OPS: Record<ColumnType, string[]> = {
  string: ["$eq", "$ne", "$in", "$gt", "$ge", "$lt", "$le", "$startsWith"],
  datetime: ["$eq", "$ne", "$in", "$gt", "$ge", "$lt", "$le"],
  number: ["$eq", "$ne", "$in", "$gt", "$ge", "$lt", "$le"],
  boolean: ["$eq", "$ne", "$in"],
  json: ["$eq", "$ne", "$contains", "$containsAny"],
};

/** The JS type a column's values compare as (datetimes as ISO strings). */
const COLUMN_VALUE: Record<Exclude<ColumnType, "json">, string> = {
  string: "string",
  datetime: "string",
  number: "number",
  boolean: "boolean",
};

/**
 * Why a filter doesn't fit a table, or null: every key must be a
 * column, every operator one its type supports, every value of its type.
 */
export function tableFilterError(
  filter: Record<string, unknown>,
  columns: ColumnDef[],
  path = "filter",
): string | null {
  if (path === "filter") {
    const e = filterError(filter);
    if (e != null) return e;
  }
  const types = new Map<string, ColumnType>([["id", "string"]]);
  for (const c of columns) types.set(c.name, c.type);

  for (const [key, value] of Object.entries(filter)) {
    const at = `${path}.${key}`;
    if (key === "$and" || key === "$or") {
      const filters = value as Record<string, unknown>[];
      for (let i = 0; i < filters.length; i++) {
        const e = tableFilterError(filters[i]!, columns, `${at}[${i}]`);
        if (e != null) return e;
      }
      continue;
    }
    if (key === "$not") {
      const e = tableFilterError(value as Record<string, unknown>, columns, at);
      if (e != null) return e;
      continue;
    }
    const type = types.get(key);
    if (type == null) return `${at}: no column ${key}`;
    const ops = isPlainObject(value) ? value : { $eq: value };
    for (const [op, operand] of Object.entries(ops)) {
      if (!COLUMN_OPS[type].includes(op)) {
        return `${at}: ${op} doesn't apply to ${type} columns`;
      }
      if (op === "$contains" || op === "$containsAny") continue;
      for (const v of op === "$in" ? (operand as unknown[]) : [operand]) {
        if (v === null || v === undefined) continue;
        if (type === "json") return `${at}: json columns only compare to null`;
        const fits =
          type === "datetime"
            ? "value" in columnValue(type, v)
            : typeof v === COLUMN_VALUE[type];
        if (!fits) {
          const kind = type === "datetime" ? type : COLUMN_VALUE[type];
          return `${at}: ${JSON.stringify(v)} isn't a ${kind} (column ${key} is ${type})`;
        }
      }
    }
  }
  return null;
}

/** Thrown when a filter that reaches a backend is invalid. */
export class FilterError extends Error {}

// ── Parsing ─────────────────────────────────────────────────────

export const getFilter = function <T>(
  type: FilterType<T>,
): (filterObject: Record<string, unknown>) => T {
  const parseFilterObject = function (
    filterObject: Record<string, unknown>,
  ): T {
    const ands: T[] = [];
    for (const field in filterObject) {
      const value = filterObject[field];
      if (field === "$and") {
        ands.push(
          type.and((value as Record<string, unknown>[]).map(parseFilterObject)),
        );
        continue;
      }
      if (field === "$or") {
        ands.push(
          type.or((value as Record<string, unknown>[]).map(parseFilterObject)),
        );
        continue;
      }
      if (field === "$not") {
        ands.push(
          type.not(parseFilterObject(value as Record<string, unknown>)),
        );
        continue;
      }

      // Shorthand: { field: value } → eq(field, value)
      if (!isPlainObject(value)) {
        ands.push(type.eq(field, (value ?? null) as Scalar));
        continue;
      }

      for (const [op, operand] of Object.entries(value)) {
        if (op === "$containsAny") {
          ands.push(
            type.or(
              (operand as (string | number | boolean)[]).map((v) =>
                type.contains(field, v),
              ),
            ),
          );
          continue;
        }
        const method = BINARY_OPS[op]!;
        const opFn = type[method] as (key: string, value: unknown) => T;
        ands.push(opFn(field, method === "in" ? operand : (operand ?? null)));
      }
    }
    return type.and(ands);
  };

  return (filterObject) => {
    const e = filterError(filterObject);
    if (e != null) throw new FilterError(e);
    return parseFilterObject(filterObject);
  };
};

// ── The reference model ─────────────────────────────────────────

type JsPredicate = (el: Record<string, unknown>) => boolean;

const isAbsent = (v: unknown) => v === null || v === undefined;

/** Same type and value; null matches a null or missing field. */
const equals = (v: unknown, x: Scalar) => (isAbsent(x) ? isAbsent(v) : v === x);

/** Only values of the same type compare; strings by code point. */
const compare =
  (test: (order: number) => boolean) =>
  (key: string, x: string | number): JsPredicate => {
    const get = fieldGetter(key);
    return (el) => {
      const v = get(el);
      if (typeof v !== typeof x) return false;
      return test(
        typeof x === "string"
          ? compareStrings(v as string, x)
          : (v as number) - x,
      );
    };
  };

export const jsFilter: FilterType<JsPredicate> = {
  and: (array) => (el) => array.every((test) => test(el)),
  or: (array) => (el) => array.some((test) => test(el)),
  not: (filter) => (el) => !filter(el),
  eq: (key, x) => {
    const get = fieldGetter(key);
    return (el) => equals(get(el), x);
  },
  ne: (key, x) => {
    const get = fieldGetter(key);
    return (el) => !equals(get(el), x);
  },
  gt: compare((o) => o > 0),
  ge: compare((o) => o >= 0),
  lt: compare((o) => o < 0),
  le: compare((o) => o <= 0),
  contains: (key, x) => {
    const get = fieldGetter(key);
    return (el) => {
      const v = get(el);
      return Array.isArray(v) && v.some((e) => e === x);
    };
  },
  in: (key, xs) => {
    const get = fieldGetter(key);
    return (el) => {
      const v = get(el);
      return xs.some((x) => equals(v, x));
    };
  },
  startsWith: (key, x) => {
    const get = fieldGetter(key);
    return (el) => {
      const v = get(el);
      return typeof v === "string" && v.startsWith(x);
    };
  },
};

/**
 * Traverse object to replace patterns with values
 */
const traverse = function (
  obj: Record<string, unknown>,
  pattern: string,
  value: unknown,
): void {
  for (const key in obj) {
    if (obj[key] === pattern) {
      obj[key] = value;
      continue;
    }

    const arr = obj[key];
    if (Array.isArray(arr)) {
      for (const i in arr) {
        if (arr[i] === pattern) {
          arr[i] = value;
          continue;
        }

        if (typeof arr[i] === "object") {
          traverse(arr[i] as Record<string, unknown>, pattern, value);
          continue;
        }
      }
      continue;
    }

    if (typeof obj[key] === "object") {
      traverse(obj[key] as Record<string, unknown>, pattern, value);
      continue;
    }
  }
};

/**
 * Replace $user, $teams, $groups, $purchases with the actual ID or array of IDs
 */
export const setIds = function (
  filter: Record<string, unknown> | null | undefined,
  userId: string,
  teamIds: string[] = [],
  groupIds: string[] = [],
  purchaseIds: string[] = [],
): Record<string, unknown> | null | undefined {
  if (!filter) {
    return filter;
  }
  traverse(filter, "$user", userId);
  traverse(filter, "$teams", teamIds);
  traverse(filter, "$groups", groupIds);
  traverse(filter, "$purchases", purchaseIds);
  return filter;
};

/**
 * Replace $now with the actual time, as the ISO string it's stored as, so a
 * permission filter sees the same value before and after the write
 * Used for documents
 */
export const setCurrentTime = function (
  doc: Record<string, unknown> | null | undefined,
): Record<string, unknown> | null | undefined {
  if (!doc) {
    return doc;
  }
  traverse(doc, "$now", new Date().toISOString());
  return doc;
};

const parseFilter = getFilter(jsFilter);

export const matchFilter = function (
  doc: Record<string, unknown>,
  filter: Record<string, unknown> | null | undefined,
): boolean {
  return filterPredicate(filter)(doc);
};

/** `matchFilter` compiled once, for a filter tested on many documents. */
export const filterPredicate = function (
  filter: Record<string, unknown> | null | undefined,
): (doc: Record<string, unknown>) => boolean {
  return filter ? parseFilter(filter) : () => true;
};

export const mergeFilters = function (
  filters: (Record<string, unknown> | null | undefined)[],
): Record<string, unknown> | null {
  const validFilters = filters.filter((f): f is Record<string, unknown> => {
    return !!f;
  });
  switch (validFilters.length) {
    case 0:
      return null;
    case 1:
      return validFilters[0]!;
    default:
      return { $and: validFilters };
  }
};

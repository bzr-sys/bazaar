// ── Sort order and ranges ─────────────────────────────────────
// One order for every backend (ARCHITECTURE.md → Queries). The mock
// sorts with `rowComparator`; the SQL backends build the same order.

import type { OrderBy } from "@bzr/bazaar-types";
import { fieldValue, maxFieldKeyLength } from "./fields.ts";

/** Strings compare by code point, as SQLite (BINARY) and Postgres (COLLATE "C") do. */
export function compareStrings(a: string, b: string): number {
  if (a === b) return 0;
  const n = Math.min(a.length, b.length);
  for (let i = 0; i < n; i++) {
    const x = a.codePointAt(i)!;
    const y = b.codePointAt(i)!;
    if (x !== y) return x < y ? -1 : 1;
    if (x > 0xffff) i++;
  }
  return a.length < b.length ? -1 : 1;
}

/**
 * Where a value's type sorts: missing or null first, then numbers,
 * strings, booleans, arrays, objects.
 */
export function typeRank(v: unknown): number {
  if (v === null || v === undefined) return 0;
  if (typeof v === "number") return 1;
  if (typeof v === "string") return 2;
  if (typeof v === "boolean") return 3;
  return Array.isArray(v) ? 4 : 5;
}

/** Order of two values; arrays and objects tie with their own kind. */
export function compareValues(a: unknown, b: unknown): number {
  const rank = typeRank(a);
  const diff = rank - typeRank(b);
  if (diff !== 0) return diff;
  if (rank === 1) return Math.sign((a as number) - (b as number));
  if (rank === 2) return compareStrings(a as string, b as string);
  if (rank === 3) return Number(a) - Number(b);
  return 0;
}

/** Each orderBy key in turn (desc reverses it), then id ascending. */
export function rowComparator(
  orderBy: OrderBy | undefined,
): (a: Record<string, unknown>, b: Record<string, unknown>) => number {
  const keys = Object.entries(orderBy ?? {});
  return (a, b) => {
    for (const [key, dir] of keys) {
      const c = compareValues(fieldValue(a, key), fieldValue(b, key));
      if (c !== 0) return dir === "desc" ? -c : c;
    }
    return compareStrings(String(a.id), String(b.id));
  };
}

/** Why an orderBy is invalid, or null. */
export function orderByError(orderBy: unknown): string | null {
  if (orderBy === undefined) return null;
  if (
    typeof orderBy !== "object" ||
    orderBy === null ||
    Array.isArray(orderBy)
  ) {
    return "orderBy must be an object";
  }
  for (const [key, dir] of Object.entries(orderBy)) {
    if (key.length > maxFieldKeyLength) {
      return `orderBy: a key can be at most ${maxFieldKeyLength} characters`;
    }
    if (dir !== "asc" && dir !== "desc") {
      return `orderBy.${key} must be "asc" or "desc"`;
    }
  }
  return null;
}

/** Why offsets or a limit are invalid, or null: each must be a whole number ≥ 0. */
export function rangeError(range: Record<string, unknown>): string | null {
  for (const [name, v] of Object.entries(range)) {
    if (v !== undefined && !(Number.isInteger(v) && (v as number) >= 0)) {
      return `${name} must be a whole number ≥ 0`;
    }
  }
  return null;
}

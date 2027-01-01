// ── Sort order ───────────────────────────────────────────────────
// The server's order (its `server/db/order.ts`), so a live list sorts as
// `getAll` with the same `orderBy` does. `test/unit/live-order.test.ts`
// checks the two agree.

import type { OrderBy } from "../types/index.js";

const isPlainObject = (v: unknown): v is Record<string, unknown> =>
  typeof v === "object" &&
  v !== null &&
  [Object.prototype, null].includes(Object.getPrototypeOf(v));

/** `a.b` is field b of field a, `tags[0]` the first element of tags. */
function fieldPath(key: string): (string | number)[] {
  return key.split(".").flatMap((part) => {
    const [, name, indexes] = /^(.*?)((?:\[\d+\])*)$/.exec(part)!;
    const idx = [...indexes!.matchAll(/\[(\d+)\]/g)].map((m) => Number(m[1]));
    return [name!, ...idx];
  });
}

function readPath(doc: unknown, path: (string | number)[]): unknown {
  let v = doc;
  for (const p of path) {
    if (typeof p === "number" ? !Array.isArray(v) : !isPlainObject(v)) {
      return undefined;
    }
    v = (v as Record<string | number, unknown>)[p];
  }
  return v instanceof Date ? v.toISOString() : v;
}

/** Strings compare by code point, as the server's databases do. */
function compareStrings(a: string, b: string): number {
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

/** Missing or null first, then numbers, strings, booleans, arrays, objects. */
function typeRank(v: unknown): number {
  if (v === null || v === undefined) return 0;
  if (typeof v === "number") return 1;
  if (typeof v === "string") return 2;
  if (typeof v === "boolean") return 3;
  return Array.isArray(v) ? 4 : 5;
}

function compareValues(a: unknown, b: unknown): number {
  const rank = typeRank(a);
  const diff = rank - typeRank(b);
  if (diff !== 0) return diff;
  if (rank === 1) return Math.sign((a as number) - (b as number));
  if (rank === 2) return compareStrings(a as string, b as string);
  if (rank === 3) return Number(a) - Number(b);
  return 0;
}

/** Each orderBy key in turn (desc reverses it), then id ascending. */
export function docComparator(
  orderBy: OrderBy | undefined,
): (a: { id: string }, b: { id: string }) => number {
  const keys = Object.entries(orderBy ?? {}).map(
    ([key, dir]) => [fieldPath(key), dir] as const,
  );
  return (a, b) => {
    for (const [path, dir] of keys) {
      const c = compareValues(readPath(a, path), readPath(b, path));
      if (c !== 0) return dir === "desc" ? -c : c;
    }
    return compareStrings(String(a.id), String(b.id));
  };
}

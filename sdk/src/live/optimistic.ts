import type { BazaarApp } from "../index.js";
import type { Doc } from "../types/index.js";

/**
 * A live store holding docs of one collection on one owner. `apply` changes
 * its copy of doc `id` at once (`null`: removes it), and returns how to
 * undo that, or null when it doesn't hold the doc.
 */
export type Holder<T extends Doc = Doc> = {
  apply(id: string, change: (doc: T) => T | null): (() => void) | null;
};

const holders = new WeakMap<BazaarApp, Map<string, Set<Holder>>>();

const keyOf = (ownerId: string | undefined, name: string) =>
  `${ownerId ?? ""}\n${name}`;

/** @returns The function that stops holding */
export function hold<T extends Doc>(
  bzr: BazaarApp,
  name: string,
  ownerId: string | undefined,
  holder: Holder<T>,
): () => void {
  let byKey = holders.get(bzr);
  if (byKey === undefined) {
    byKey = new Map();
    holders.set(bzr, byKey);
  }
  const key = keyOf(ownerId, name);
  let set = byKey.get(key);
  if (set === undefined) {
    set = new Set();
    byKey.set(key, set);
  }
  const s = set;
  const m = byKey;
  s.add(holder as Holder);
  return () => {
    s.delete(holder as Holder);
    if (s.size === 0 && m.get(key) === s) m.delete(key);
  };
}

/**
 * Shows `change` at once in every live store of this page holding the doc,
 * runs `write`, and undoes the change if the write fails. A store whose doc
 * changed again meanwhile (e.g. someone else's change arrived) keeps that.
 */
export async function optimistic<T extends Doc, R>(
  bzr: BazaarApp,
  name: string,
  ownerId: string | undefined,
  id: string,
  change: (doc: T) => T | null,
  write: () => Promise<R>,
): Promise<R> {
  const undos: (() => void)[] = [];
  for (const h of holders.get(bzr)?.get(keyOf(ownerId, name)) ?? []) {
    const undo = (h as Holder<T>).apply(id, change);
    if (undo) undos.push(undo);
  }
  try {
    return await write();
  } catch (e) {
    for (const undo of undos) undo();
    throw e;
  }
}

const isPlainObject = (v: unknown): v is Record<string, unknown> =>
  typeof v === "object" &&
  v !== null &&
  [Object.prototype, null].includes(Object.getPrototypeOf(v));

/** `$now` anywhere in `v` as the current time, as the server stores it */
function withNow(v: unknown, now: string): unknown {
  if (v === "$now") return now;
  if (Array.isArray(v)) return v.map((x) => withNow(x, now));
  if (isPlainObject(v)) {
    return Object.fromEntries(
      Object.entries(v).map(([k, x]) => [k, withNow(x, now)]),
    );
  }
  return v;
}

function merge(doc: unknown, changes: Record<string, unknown>): unknown {
  const out: Record<string, unknown> = isPlainObject(doc) ? { ...doc } : {};
  for (const [k, v] of Object.entries(changes)) {
    // Left out, as on the server
    if (v === undefined && k in out) continue;
    out[k] = isPlainObject(v) && isPlainObject(out[k]) ? merge(out[k], v) : v;
  }
  return out;
}

/**
 * A doc with `changes`, as `updateOne` stores it: nested objects merge,
 * arrays and other values replace, `$now` is the current time.
 */
export function merged<T>(doc: T, changes: unknown): T {
  const c = withNow(changes, new Date().toISOString());
  return (isPlainObject(c) ? merge(doc, c) : doc) as T;
}

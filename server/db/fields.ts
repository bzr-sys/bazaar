// ── Field paths ─────────────────────────────────────────────────
// How filters and orderBy keys address a document's fields.

const isPlainObject = (v: unknown): v is Record<string, unknown> =>
  typeof v === "object" &&
  v !== null &&
  [Object.prototype, null].includes(Object.getPrototypeOf(v));

/**
 * Longest filter or orderBy key. Parsing a key's path gets slow on long ones,
 * and that blocks the process (socket messages can be 1 MB).
 */
export const maxFieldKeyLength = 256;

/**
 * A key as a path into the document: `a.b` is field b of field a,
 * `tags[0]` the first element of tags.
 */
export function fieldPath(key: string): (string | number)[] {
  return key.split(".").flatMap((part) => {
    const [, name, indexes] = /^(.*?)((?:\[\d+\])*)$/.exec(part)!;
    const idx = [...indexes!.matchAll(/\[(\d+)\]/g)].map((m) => Number(m[1]));
    return [name!, ...idx];
  });
}

export function fieldValue(doc: Record<string, unknown>, key: string): unknown {
  return fieldGetter(key)(doc);
}

/** Reads a key's field, its path parsed once (filters run on every change). */
export function fieldGetter(
  key: string,
): (doc: Record<string, unknown>) => unknown {
  const path = fieldPath(key);
  return (doc) => readPath(doc, path);
}

function readPath(
  doc: Record<string, unknown>,
  path: (string | number)[],
): unknown {
  let v: unknown = doc;
  for (const p of path) {
    if (typeof p === "number" ? !Array.isArray(v) : !isPlainObject(v)) {
      return undefined;
    }
    v = (v as Record<string | number, unknown>)[p];
  }
  // A Date compares as the ISO text SQL stores
  return v instanceof Date ? v.toISOString() : v;
}

/**
 * The DB model: collections and one table in plain maps, as rules.ts says
 * they behave. Filters select what `jsFilter` selects (the filter
 * reference, checked in filter-equivalence.test.ts); everything else is
 * worked out here. Errors are their type only: backends are compared with
 * each other for messages.
 */
import { isDeepStrictEqual } from "node:util";
import type { ColumnDef, ColumnType } from "@bzr/bazaar-types";
import { getFilter, jsFilter } from "../../db/filter/filter.ts";
import { columnOps, operands } from "./rules.ts";

type Doc = Record<string, unknown>;
export type Answer = { value: unknown } | { error: string };
type Change = { oldDoc: Doc | null; newDoc: Doc | null };

const matches = getFilter(jsFilter);
const clone = <T>(v: T): T => structuredClone(v);
const ok = (value: unknown = null): Answer => ({ value });
const fail = (error: string): Answer => ({ error });

// ── Order (rules.ts → order, typeOrder) ─────────────────────────

function rank(v: unknown): number {
  if (v === null || v === undefined) return 0;
  if (typeof v === "number") return 1;
  if (typeof v === "string") return 2;
  if (typeof v === "boolean") return 3;
  return Array.isArray(v) ? 4 : 5;
}

function codePoints(a: string, b: string): number {
  const x = [...a].map((c) => c.codePointAt(0)!);
  const y = [...b].map((c) => c.codePointAt(0)!);
  for (let i = 0; i < Math.min(x.length, y.length); i++) {
    if (x[i] !== y[i]) return x[i]! < y[i]! ? -1 : 1;
  }
  return x.length - y.length;
}

function compare(a: unknown, b: unknown): number {
  const d = rank(a) - rank(b);
  if (d !== 0) return d;
  if (typeof a === "number") return Math.sign(a - (b as number));
  if (typeof a === "string") return codePoints(a, b as string);
  if (typeof a === "boolean") return Number(a) - Number(b);
  return 0;
}

/** A field by path: `a.b`, `t[0]` */
function field(doc: Doc, path: string): unknown {
  let v: unknown = doc;
  for (const part of path.split(/\.|\[(\d+)\]/).filter(Boolean)) {
    if (v == null || typeof v !== "object") return undefined;
    v = (v as Record<string, unknown>)[part];
  }
  return v;
}

function sorted(docs: Doc[], orderBy?: Record<string, string>): Doc[] {
  return [...docs].sort((a, b) => {
    for (const [key, dir] of Object.entries(orderBy ?? {})) {
      const c = compare(field(a, key), field(b, key));
      if (c !== 0) return dir === "desc" ? -c : c;
    }
    return codePoints(String(a.id), String(b.id));
  });
}

// ── Checks (rules.ts → range, query, operands) ──────────────────

const whole = (...vs: unknown[]) =>
  vs.every(
    (v) => v === undefined || (Number.isInteger(v) && (v as number) >= 0),
  );
const orderOk = (orderBy: unknown) =>
  orderBy === undefined ||
  (typeof orderBy === "object" &&
    orderBy !== null &&
    !Array.isArray(orderBy) &&
    Object.values(orderBy).every((d) => d === "asc" || d === "desc"));

const isValue = (v: unknown) =>
  typeof v === "string" ||
  typeof v === "boolean" ||
  (typeof v === "number" && Number.isFinite(v));
const isScalar = (v: unknown) => v === null || isValue(v);
const takes: Record<
  (typeof operands)[keyof typeof operands],
  (v: unknown) => boolean
> = {
  scalar: isScalar,
  value: isValue,
  ordered: (v) =>
    typeof v === "string" || (typeof v === "number" && Number.isFinite(v)),
  string: (v) => typeof v === "string",
  "list of scalars": (v) => Array.isArray(v) && v.every(isScalar),
  "list of values": (v) => Array.isArray(v) && v.every(isValue),
};
const isObject = (v: unknown): v is Doc =>
  v != null && typeof v === "object" && !Array.isArray(v);

/** Each key's operators and operands; null if the filter isn't one */
function leaves(filter: unknown): [string, string, unknown][] | null {
  if (!isObject(filter)) return null;
  const out: [string, string, unknown][] = [];
  for (const [key, value] of Object.entries(filter)) {
    if (key === "$and" || key === "$or") {
      if (!Array.isArray(value)) return null;
      for (const f of value) {
        const l = leaves(f);
        if (l == null) return null;
        out.push(...l);
      }
    } else if (key === "$not") {
      const l = leaves(value);
      if (l == null) return null;
      out.push(...l);
    } else if (key.startsWith("$")) {
      return null;
    } else if (isObject(value)) {
      if (Object.keys(value).length === 0) return null;
      for (const [op, operand] of Object.entries(value)) {
        const kind = operands[op as keyof typeof operands];
        if (kind == null || !takes[kind](operand)) return null;
        out.push([key, op, operand]);
      }
    } else if (!isScalar(value)) {
      return null;
    } else {
      out.push([key, "$eq", value]);
    }
  }
  return out;
}

const ISO =
  /^\d{4}-\d{2}-\d{2}(T\d{2}:\d{2}(:\d{2}(\.\d{1,9})?)?(Z|[+-]\d{2}:\d{2}))?$/;

/** A value as a column of `type` stores it (rules.ts → columnValues) */
function stored(type: ColumnType, v: unknown): { value: unknown } | null {
  if (v === null || v === undefined) return { value: null };
  switch (type) {
    case "string":
      return typeof v === "string" ? { value: v } : null;
    case "number":
      return typeof v === "number" && Number.isFinite(v) ? { value: v } : null;
    case "boolean":
      return typeof v === "boolean" ? { value: v } : null;
    case "datetime": {
      if (typeof v !== "string" || !ISO.test(v)) return null;
      const d = new Date(v);
      return isNaN(d.getTime()) ? null : { value: d.toISOString() };
    }
    case "json":
      return { value: clone(v) };
  }
}

// ── The model ──────────────────────────────────────────────────

type Sub =
  | { kind: "all"; collection: string; filter?: Doc; current: Doc[] }
  | { kind: "one"; collection: string; id: string; current: Doc | null }
  | { kind: "table"; where?: Doc };

export class Model {
  collections = new Map<string, Map<string, Doc>>();
  columns: ColumnDef[];
  rows = new Map<string, Doc>();
  /** Whether a column was added, removed or renamed */
  columnsChanged = false;
  /** Changes each subscription got, by its name */
  changes = new Map<string, Change[]>();
  private subs = new Map<string, Sub>();

  constructor(collections: string[], columns: ColumnDef[]) {
    for (const c of collections) this.collections.set(c, new Map());
    this.columns = columns.map((c) => ({ ...c }));
  }

  // ── Collections ──

  private docs(name: string) {
    return this.collections.get(name);
  }

  /** Run `write` on collection `name`, then tell its subscribers */
  private write(name: string, write: (docs: Map<string, Doc>) => Answer) {
    const docs = this.docs(name);
    if (docs == null) return fail("COLLECTION_NOT_FOUND");
    const answer = write(docs);
    for (const [subName, sub] of this.subs) {
      if (sub.kind === "table" || sub.collection !== name) continue;
      const got = this.changes.get(subName)!;
      if (sub.kind === "one") {
        const now = docs.get(sub.id) ?? null;
        if (!isDeepStrictEqual(now ?? null, sub.current)) {
          got.push({ oldDoc: sub.current, newDoc: clone(now) });
          sub.current = clone(now);
        }
        continue;
      }
      const now = this.select(docs, sub.filter);
      const before = new Map(sub.current.map((d) => [d.id as string, d]));
      const after = new Map(now.map((d) => [d.id as string, d]));
      for (const id of [...new Set([...before.keys(), ...after.keys()])].sort(
        codePoints,
      )) {
        const [o, n] = [before.get(id) ?? null, after.get(id) ?? null];
        if (!isDeepStrictEqual(o, n)) {
          got.push({ oldDoc: o, newDoc: clone(n) });
        }
      }
      sub.current = clone(now);
    }
    return answer;
  }

  private select(docs: Map<string, Doc>, filter?: Doc) {
    return [...docs.values()].filter(filter ? matches(filter) : () => true);
  }

  createCollection(name: string): Answer {
    if (this.collections.has(name)) return ok(false);
    this.collections.set(name, new Map());
    return ok(true);
  }
  dropCollection(name: string): Answer {
    this.collections.delete(name);
    return ok();
  }
  listCollections(): Answer {
    return ok([...this.collections.keys()].sort(codePoints));
  }

  getOne(name: string, id: string): Answer {
    const docs = this.docs(name);
    if (docs == null) return fail("COLLECTION_NOT_FOUND");
    return ok(clone(docs.get(id) ?? null));
  }
  getMany(name: string, ids: string[]): Answer {
    const docs = this.docs(name);
    if (docs == null) return fail("COLLECTION_NOT_FOUND");
    return ok(
      ids.filter((id) => docs.has(id)).map((id) => clone(docs.get(id))),
    );
  }
  getAll(
    name: string,
    q: {
      filter?: Doc;
      orderBy?: Record<string, string>;
      startOffset?: number;
      endOffset?: number;
    } = {},
  ): Answer {
    const docs = this.docs(name);
    if (docs == null) return fail("COLLECTION_NOT_FOUND");
    if (
      (q.filter !== undefined && leaves(q.filter) == null) ||
      !orderOk(q.orderBy) ||
      !whole(q.startOffset, q.endOffset)
    ) {
      return fail("INVALID_QUERY");
    }
    const all = sorted(this.select(docs, q.filter), q.orderBy);
    return ok(clone(all.slice(q.startOffset ?? 0, q.endOffset)));
  }
  insertOne(name: string, doc: Doc): Answer {
    return this.write(name, (docs) => {
      if (docs.has(doc.id as string)) return fail("DUPLICATE_ID");
      docs.set(doc.id as string, clone(doc));
      return ok(doc.id);
    });
  }
  updateOne(name: string, doc: Doc): Answer {
    const merge = (into: Doc, from: Doc) => {
      for (const [k, v] of Object.entries(from)) {
        if (v === undefined) continue;
        if (isObject(v) && isObject(into[k])) merge(into[k] as Doc, v);
        else into[k] = clone(v);
      }
    };
    return this.write(name, (docs) => {
      const old = docs.get(doc.id as string);
      if (old != null) merge(old, doc);
      return ok();
    });
  }
  replaceOne(name: string, doc: Doc): Answer {
    return this.write(name, (docs) => {
      if (docs.has(doc.id as string)) docs.set(doc.id as string, clone(doc));
      return ok();
    });
  }
  deleteOne(name: string, id: string): Answer {
    return this.write(name, (docs) => {
      docs.delete(id);
      return ok();
    });
  }
  deleteAll(name: string, filter?: Doc): Answer {
    if (
      this.docs(name) != null &&
      filter !== undefined &&
      leaves(filter) == null
    ) {
      return fail("INVALID_QUERY");
    }
    return this.write(name, (docs) => {
      for (const d of this.select(docs, filter)) docs.delete(d.id as string);
      return ok();
    });
  }
  subscribeAll(subName: string, name: string, filter?: Doc): Answer {
    const docs = this.docs(name);
    if (docs == null) return fail("COLLECTION_NOT_FOUND");
    if (filter !== undefined && leaves(filter) == null)
      return fail("INVALID_QUERY");
    this.subs.set(subName, {
      kind: "all",
      collection: name,
      filter,
      current: clone(this.select(docs, filter)),
    });
    this.changes.set(subName, []);
    return ok(true);
  }
  subscribeOne(subName: string, name: string, id: string): Answer {
    const docs = this.docs(name);
    if (docs == null) return fail("COLLECTION_NOT_FOUND");
    this.subs.set(subName, {
      kind: "one",
      collection: name,
      id,
      current: clone(docs.get(id) ?? null),
    });
    this.changes.set(subName, []);
    return ok(true);
  }

  // ── The table ──

  private column(name: string) {
    return this.columns.find((c) => c.name === name);
  }

  /** The row to store, or null if it doesn't fit (rules.ts → row) */
  private checkRow(row: Doc): Doc | null {
    if (Object.keys(row).some((k) => k !== "id" && this.column(k) == null))
      return null;
    if (row.id != null && typeof row.id !== "string") return null;
    const out: Doc = { id: row.id };
    for (const col of this.columns) {
      const given = row[col.name] === undefined ? col.default : row[col.name];
      const v = stored(col.type, given);
      if (v == null || (v.value === null && col.required === true)) return null;
      out[col.name] = v.value;
    }
    return out;
  }

  private checkChanges(id: string, changes: Doc): Doc | null {
    const out: Doc = {};
    for (const [k, v] of Object.entries(changes)) {
      if (k === "id") {
        if (v !== id) return null;
        continue;
      }
      const col = this.column(k);
      if (col == null) return null;
      if (v === undefined) continue;
      const s = stored(col.type, v);
      if (s == null || (s.value === null && col.required === true)) return null;
      out[k] = s.value;
    }
    return out;
  }

  /** The filter with datetimes as stored, or null if it doesn't fit the table */
  private where(where: Doc | undefined): { where?: Doc } | null {
    if (where === undefined) return {};
    const l = leaves(where);
    if (l == null) return null;
    for (const [key, op, operand] of l) {
      const type = key === "id" ? "string" : this.column(key)?.type;
      if (type == null || !(columnOps[type] as readonly string[]).includes(op))
        return null;
      if (op === "$contains" || op === "$containsAny") continue;
      for (const v of op === "$in" ? (operand as unknown[]) : [operand]) {
        if (v === null) continue;
        if (type === "json") return null;
        const fits =
          type === "datetime"
            ? stored(type, v) != null
            : typeof v ===
              (type === "number"
                ? "number"
                : type === "boolean"
                  ? "boolean"
                  : "string");
        if (!fits) return null;
      }
    }
    const iso = (v: unknown) =>
      typeof v === "string" ? (stored("datetime", v)?.value ?? v) : v;
    const walk = (f: Doc): Doc =>
      Object.fromEntries(
        Object.entries(f).map(([k, v]) => {
          if (k === "$and" || k === "$or") return [k, (v as Doc[]).map(walk)];
          if (k === "$not") return [k, walk(v as Doc)];
          if (this.column(k)?.type !== "datetime") return [k, v];
          if (!isObject(v)) return [k, iso(v)];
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
      );
    return { where: walk(where) };
  }

  /** Change the table's rows, then tell its subscribers, in ID order (`inOrder`: as given) */
  private writeRows(changes: Change[], inOrder = false) {
    for (const c of changes) {
      const id = (c.newDoc?.id ?? c.oldDoc?.id) as string;
      if (c.newDoc == null) this.rows.delete(id);
      else this.rows.set(id, c.newDoc);
    }
    const ordered = inOrder
      ? changes
      : [...changes].sort((a, b) =>
          codePoints(
            String(a.newDoc?.id ?? a.oldDoc?.id),
            String(b.newDoc?.id ?? b.oldDoc?.id),
          ),
        );
    for (const [subName, sub] of this.subs) {
      if (sub.kind !== "table") continue;
      const holds = (d: Doc | null) =>
        d != null && (sub.where == null || matches(sub.where)(d));
      for (const { oldDoc, newDoc } of ordered) {
        const [o, n] = [holds(oldDoc), holds(newDoc)];
        if (!o && !n) continue;
        if (o && n && isDeepStrictEqual(oldDoc, newDoc)) continue;
        this.changes.get(subName)!.push({
          oldDoc: o ? clone(oldDoc) : null,
          newDoc: n ? clone(newDoc) : null,
        });
      }
    }
  }

  query(
    q: {
      where?: Doc;
      orderBy?: Record<string, string>;
      select?: string[];
      limit?: number;
      offset?: number;
    } = {},
  ): Answer {
    const w = this.where(q.where);
    if (w == null || !orderOk(q.orderBy) || !whole(q.limit, q.offset))
      return fail("INVALID_QUERY");
    for (const key of Object.keys(q.orderBy ?? {})) {
      const type = key === "id" ? "string" : this.column(key)?.type;
      if (type == null || type === "json") return fail("INVALID_QUERY");
    }
    if ((q.select ?? []).some((k) => k !== "id" && this.column(k) == null))
      return fail("INVALID_QUERY");
    const rows = sorted(
      [...this.rows.values()].filter(w.where ? matches(w.where) : () => true),
      q.orderBy,
    );
    const offset = q.offset ?? 0;
    const page = rows.slice(
      offset,
      q.limit != null ? offset + q.limit : undefined,
    );
    const cols =
      (q.select?.length ?? 0) > 0
        ? this.columns.filter((c) => q.select!.includes(c.name))
        : this.columns;
    return ok(
      page.map((r) =>
        clone({
          id: r.id,
          ...Object.fromEntries(cols.map((c) => [c.name, r[c.name]])),
        }),
      ),
    );
  }
  count(where?: Doc): Answer {
    const w = this.where(where);
    if (w == null) return fail("INVALID_QUERY");
    return ok(
      [...this.rows.values()].filter(w.where ? matches(w.where) : () => true)
        .length,
    );
  }
  getById(id: string): Answer {
    return ok(clone(this.rows.get(id) ?? null));
  }
  insertMany(rows: Doc[]): Answer {
    const checked = rows.map((r) => this.checkRow(r));
    if (checked.some((r) => r == null)) return fail("INVALID_ROW");
    const ids = new Set(this.rows.keys());
    for (const r of checked) {
      if (ids.has(r!.id as string)) return fail("DUPLICATE_ID");
      ids.add(r!.id as string);
    }
    this.writeRows(
      checked.map((r) => ({ oldDoc: null, newDoc: r })),
      true,
    );
    return ok(checked.map((r) => r!.id));
  }
  insert(row: Doc): Answer {
    const a = this.insertMany([row]);
    return "value" in a ? ok((a.value as unknown[])[0]) : a;
  }
  update(id: string, changes: Doc): Answer {
    const c = this.checkChanges(id, changes);
    if (c == null) return fail("INVALID_ROW");
    const old = this.rows.get(id);
    if (old != null)
      this.writeRows([{ oldDoc: old, newDoc: { ...old, ...c } }]);
    return ok();
  }
  upsert(row: Doc): Answer {
    const c = this.checkRow(row);
    if (c == null) return fail("INVALID_ROW");
    const old = this.rows.get(row.id as string);
    if (old == null) return this.insert(row);
    this.writeRows([{ oldDoc: old, newDoc: c }]);
    return ok(row.id);
  }
  delete(id: string): Answer {
    const old = this.rows.get(id);
    if (old != null) this.writeRows([{ oldDoc: old, newDoc: null }]);
    return ok();
  }
  deleteWhere(where?: Doc): Answer {
    const w = this.where(where);
    if (w == null) return fail("INVALID_QUERY");
    const doomed = [...this.rows.values()].filter(
      w.where ? matches(w.where) : () => true,
    );
    this.writeRows(doomed.map((d) => ({ oldDoc: d, newDoc: null })));
    return ok(doomed.length);
  }
  subscribe(subName: string, where?: Doc): Answer {
    const w = this.where(where);
    if (w == null) return fail("INVALID_QUERY");
    this.subs.set(subName, { kind: "table", where: w.where });
    this.changes.set(subName, []);
    return ok(true);
  }

  describeTable(): Answer {
    return ok(clone(this.columns));
  }
  addColumn(col: ColumnDef): Answer {
    if (col.name === "id" || this.column(col.name) != null)
      return fail("INVALID_SCHEMA");
    if (col.required === true && col.default == null)
      return fail("INVALID_SCHEMA");
    const d =
      col.default === undefined
        ? { value: undefined }
        : stored(col.type, col.default);
    if (d == null) return fail("INVALID_SCHEMA");
    const out: ColumnDef = { name: col.name, type: col.type };
    if (col.required === true) out.required = true;
    if (d.value != null) out.default = d.value;
    this.columns.push(out);
    this.columnsChanged = true;
    for (const r of this.rows.values()) r[col.name] = d.value ?? null;
    return ok();
  }
  removeColumn(name: string): Answer {
    if (this.column(name) == null) return fail("INVALID_SCHEMA");
    this.columns = this.columns.filter((c) => c.name !== name);
    this.columnsChanged = true;
    for (const r of this.rows.values()) delete r[name];
    return ok();
  }
  renameColumn(from: string, to: string): Answer {
    if (this.column(from) == null || to === "id" || this.column(to) != null)
      return fail("INVALID_SCHEMA");
    this.column(from)!.name = to;
    this.columnsChanged = true;
    for (const r of this.rows.values()) {
      r[to] = r[from];
      delete r[from];
    }
    return ok();
  }
}

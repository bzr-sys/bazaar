/**
 * FullStore<T> and typed store factories for CollectionDB and TableDB.
 *
 * createCollectionStore and createTableStore build typed stores directly
 * from the DB interfaces — no intermediate adapter layer. A table store
 * reads and writes rows as documents: fields that aren't set are absent.
 */
import type { CollectionDB } from "../db/collection/types.ts";
import type { TableDB } from "../db/table/types.ts";
import type {
  ColumnDef,
  CollectionGetAllOptions,
  CollectionQueryOptions,
} from "@bzr/bazaar-types";
import type { SubscriptionCursor } from "../types/api.ts";
import type { Result } from "../types/result.ts";
import type { DbError } from "../types/db-error.ts";
import { externalError } from "../types/db-error.ts";
import { ok, err } from "../types/result.ts";

// ── FullStore ───────────────────────────────────────────────────────

/** All store methods typed over a single record type. Use Pick<> to narrow. */
export interface FullStore<T> {
  getById(id: string): Promise<Result<T | null, DbError>>;
  getMany(ids: string[]): Promise<Result<T[] | null, DbError>>;
  getAll(options?: CollectionGetAllOptions): Promise<Result<T[], DbError>>;
  insert(
    doc: Partial<T>,
    options?: { genId?: () => string },
  ): Promise<Result<string, DbError>>;
  update(doc: Partial<T> & { id: string }): Promise<Result<unknown, DbError>>;
  delete(id: string): Promise<Result<unknown, DbError>>;
  deleteAll(
    options?: CollectionQueryOptions,
  ): Promise<Result<unknown, DbError>>;
  subscribeAll(
    options?: CollectionGetAllOptions,
  ): Promise<Result<SubscriptionCursor, DbError>>;
}

// ── Helpers ─────────────────────────────────────────────────────────

function pickMethods<T, K extends keyof FullStore<T>>(
  all: FullStore<T>,
  methods: readonly K[],
): Pick<FullStore<T>, K> {
  const store = {} as Pick<FullStore<T>, K>;
  for (const m of methods) {
    (store as Record<string, unknown>)[m as string] = all[m];
  }
  return store;
}

// ── CollectionDB store factory ──────────────────────────────────────

export function createCollectionStore<T, K extends keyof FullStore<T>>(
  db: CollectionDB,
  name: string,
  methods: readonly K[],
): Pick<FullStore<T>, K> {
  return pickMethods<T, K>(
    {
      getById: (id) => db.getOne<T>(name, id),
      getMany: (ids) => db.getMany<T>(name, ids),
      getAll: (opts) => db.getAll<T>(name, opts),
      insert: (doc, opts) =>
        db.insertOne(name, doc as Record<string, unknown>, opts),
      update: (doc) => db.updateOne(name, doc as Record<string, unknown>),
      delete: (id) => db.deleteOne(name, id),
      deleteAll: (opts) => db.deleteAll(name, opts),
      subscribeAll: (opts) => db.subscribeAll(name, opts),
    },
    methods,
  );
}

// ── TableDB store factory ───────────────────────────────────────────

function toQuery(opts?: CollectionGetAllOptions) {
  if (!opts) return undefined;
  const { startOffset, endOffset } = opts;
  return {
    where: opts.filter,
    orderBy: opts.orderBy,
    limit: endOffset != null ? endOffset - (startOffset ?? 0) : undefined,
    offset: startOffset,
  };
}

function toWhere(opts?: CollectionQueryOptions) {
  if (!opts) return undefined;
  return { where: opts.filter };
}

async function toUnknownAsync<E>(
  p: Promise<Result<void | number, E>>,
): Promise<Result<unknown, E>> {
  const r = await p;
  return r.success ? ok(r.value) : r;
}

/**
 * A row as a document: unset (null) columns are left out, and so are columns
 * the schema doesn't name (left on old tables by fields since removed).
 */
function toDoc<T>(
  row: Record<string, unknown> | null,
  known: Set<string>,
): T | null {
  if (row == null) return null;
  const doc: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(row)) {
    if (v !== null && known.has(k)) doc[k] = v;
  }
  return doc as T;
}

export function createTableStore<T, K extends keyof FullStore<T>>(
  db: TableDB,
  name: string,
  columns: ColumnDef[],
  methods: readonly K[],
): Pick<FullStore<T>, K> {
  const known = new Set(["id", ...columns.map((c) => c.name)]);

  /** The doc's set fields; an error for a field the table has no column for. */
  function toRow(doc: object): Result<Record<string, unknown>, DbError> {
    const row: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(doc)) {
      if (!known.has(k)) {
        return err(
          externalError(new Error(`Table \`${name}\` has no column \`${k}\``)),
        );
      }
      if (v !== undefined) row[k] = v;
    }
    return ok(row);
  }

  return pickMethods<T, K>(
    {
      getById: async (id) => {
        const r = await db.getById<Record<string, unknown>>(name, id);
        return r.success ? ok(toDoc<T>(r.value, known)) : r;
      },
      getMany: async (ids) => {
        const r = await db.query<Record<string, unknown>>(name, {
          where: { id: { $in: ids } },
        });
        return r.success ? ok(r.value.map((row) => toDoc<T>(row, known)!)) : r;
      },
      getAll: async (opts) => {
        const r = await db.query<Record<string, unknown>>(name, toQuery(opts));
        return r.success ? ok(r.value.map((row) => toDoc<T>(row, known)!)) : r;
      },
      insert: async (doc, opts) => {
        const row = toRow(doc);
        if (!row.success) return row;
        if (opts?.genId) row.value.id = opts.genId();
        return db.insert(name, row.value);
      },
      update: async (doc) => {
        const row = toRow(doc);
        if (!row.success) return row;
        return toUnknownAsync(db.update(name, doc.id, row.value));
      },
      delete: (id) => toUnknownAsync(db.delete(name, id)),
      deleteAll: (opts) => toUnknownAsync(db.deleteWhere(name, toWhere(opts))),
      subscribeAll: async (opts) => {
        const r = await db.subscribe(name, toQuery(opts));
        if (!r.success) return r;
        const cursor = r.value;
        return ok({
          close: () => cursor.close(),
          each: (cb) =>
            cursor.each((e, change) =>
              cb(e, {
                oldDoc: toDoc(change.oldDoc, known),
                newDoc: toDoc(change.newDoc, known),
              }),
            ),
        });
      },
    },
    methods,
  );
}

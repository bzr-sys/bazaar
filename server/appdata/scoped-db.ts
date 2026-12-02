/**
 * Permission-scoped wrappers for CollectionDB and TableDB.
 *
 * When a permissionFilter exists, these wrappers enforce it on every
 * data operation — reads check fetched docs, writes check the doc as it
 * is and as they would leave it, and subscriptions filter change events.
 * DDL operations
 * pass through (already guarded by the permission type check).
 *
 * When no permissionFilter exists (owner access), the raw DB is
 * returned directly — zero overhead.
 */
import type { CollectionDB, CollectionSchema } from "../db/collection/types.ts";
import type {
  TableDB,
  TableSchema,
  TableQuery,
  TableWhereOptions,
} from "../db/table/types.ts";
import type { SubscriptionCursor, SubscriptionChange } from "../types/api.ts";
import type { Result } from "../types/result.ts";
import type { DbError } from "../types/db-error.ts";
import { ok } from "../types/result.ts";
import { filterPredicate, matchFilter } from "../db/filter/filter.ts";
import type {
  CollectionGetAllOptions,
  CollectionQueryOptions,
} from "@bzr/bazaar-types";
import {
  mergeGetAllOpts,
  mergeQueryOpts,
  mergeTableQuery,
  mergeWhereOpts,
  checkFetchedDoc,
  checkExistingDoc,
  checkNewDoc,
  checkChangedDoc,
  checkMergedDoc,
} from "./scope-helpers.ts";
import { checkInsert, checkUpdate } from "../db/table/schema-shared.ts";

// ── Scoped CollectionDB ─────────────────────────────────────────────

export function scopeCollectionDB(
  db: CollectionDB,
  permissionFilter: Record<string, unknown> | undefined,
  userId: string,
): CollectionDB {
  if (!permissionFilter) return db;
  return new FilteredCollectionDB(db, permissionFilter, userId);
}

class FilteredCollectionDB implements CollectionDB {
  private db: CollectionDB;
  private pf: Record<string, unknown>;
  private userId: string;

  constructor(db: CollectionDB, pf: Record<string, unknown>, userId: string) {
    this.db = db;
    this.pf = pf;
    this.userId = userId;
  }

  get name(): string {
    return this.db.name;
  }
  get schema(): CollectionSchema {
    return this.db.schema;
  }
  close = () => this.db.close();

  getOne = async <T = Record<string, unknown>>(
    collectionName: string,
    docId: string,
  ): Promise<Result<T | null, DbError>> => {
    return checkFetchedDoc(
      await this.db.getOne<T>(collectionName, docId),
      this.pf,
      "Requested doc does not match permission filter",
    );
  };

  getMany = async <T = Record<string, unknown>>(
    collectionName: string,
    docIds: string[],
  ): Promise<Result<T[] | null, DbError>> => {
    const result = await this.db.getMany<T>(collectionName, docIds);
    if (!result.success || !result.value) return result;
    return ok(
      result.value.filter((doc) =>
        matchFilter(doc as Record<string, unknown>, this.pf),
      ),
    );
  };

  getAll = async <T = Record<string, unknown>>(
    collectionName: string,
    opts?: CollectionGetAllOptions,
  ): Promise<Result<T[], DbError>> => {
    return this.db.getAll<T>(collectionName, mergeGetAllOpts(opts, this.pf));
  };

  insertOne = async (
    collectionName: string,
    doc: Record<string, unknown>,
    options?: { genId?: () => string; conflict?: "replace" },
  ): Promise<Result<string, DbError>> => {
    const deny = checkNewDoc(
      doc,
      this.pf,
      "Inserted doc does not match permission filter",
    );
    if (deny) return deny;
    return this.db.insertOne(collectionName, doc, options);
  };

  updateOne = async (
    collectionName: string,
    doc: Record<string, unknown>,
  ): Promise<Result<unknown, DbError>> => {
    const check = checkExistingDoc(
      await this.db.getOne<Record<string, unknown>>(
        collectionName,
        doc.id as string,
      ),
      this.pf,
      "Doc does not match permission filter",
    );
    if (!check.success) return check;
    const deny = checkMergedDoc(
      check.value,
      doc,
      this.pf,
      this.userId,
      "Updated doc does not match permission filter",
    );
    if (deny) return deny;
    return this.db.updateOne(collectionName, doc);
  };

  replaceOne = async (
    collectionName: string,
    doc: Record<string, unknown>,
  ): Promise<Result<unknown, DbError>> => {
    const check = checkExistingDoc(
      await this.db.getOne<Record<string, unknown>>(
        collectionName,
        doc.id as string,
      ),
      this.pf,
      "Doc does not match permission filter",
    );
    if (!check.success) return check;
    const deny = checkChangedDoc(
      check.value,
      doc,
      this.pf,
      this.userId,
      "Updated doc does not match permission filter",
    );
    if (deny) return deny;
    return this.db.replaceOne(collectionName, doc);
  };

  deleteOne = async (
    collectionName: string,
    docId: string,
  ): Promise<Result<unknown, DbError>> => {
    const check = checkExistingDoc(
      await this.db.getOne(collectionName, docId),
      this.pf,
      "Doc does not match permission filter",
    );
    if (!check.success) return check;
    return this.db.deleteOne(collectionName, docId);
  };

  deleteAll = async (
    collectionName: string,
    opts?: CollectionQueryOptions,
  ): Promise<Result<unknown, DbError>> => {
    return this.db.deleteAll(collectionName, mergeQueryOpts(opts, this.pf));
  };

  subscribeOne = async (
    collectionName: string,
    docId: string,
  ): Promise<Result<SubscriptionCursor, DbError>> => {
    const result = await this.db.subscribeOne(collectionName, docId);
    if (!result.success) return result;
    return ok(this.wrapCursor(result.value));
  };

  subscribeAll = async (
    collectionName: string,
    opts?: CollectionGetAllOptions,
  ): Promise<Result<SubscriptionCursor, DbError>> => {
    return this.db.subscribeAll(collectionName, mergeGetAllOpts(opts, this.pf));
  };

  /** Filter subscription events — unique to CollectionDB (subscribeOne). */
  private wrapCursor(cursor: SubscriptionCursor): SubscriptionCursor {
    const matches = filterPredicate(this.pf);
    return {
      ...cursor,
      each(fn: (err: Error | null, change: SubscriptionChange) => void) {
        cursor.each((e, change) => {
          if (e) {
            fn(e, change);
            return;
          }
          if (change.oldDoc && !matches(change.oldDoc)) return;
          if (change.newDoc && !matches(change.newDoc)) return;
          fn(e, change);
        });
      },
    };
  }
}

// ── Scoped TableDB ──────────────────────────────────────────────────

export function scopeTableDB(
  db: TableDB,
  permissionFilter: Record<string, unknown> | undefined,
  userId: string,
): TableDB {
  if (!permissionFilter) return db;
  return new FilteredTableDB(db, permissionFilter, userId);
}

class FilteredTableDB implements TableDB {
  private db: TableDB;
  private pf: Record<string, unknown>;
  private userId: string;

  constructor(db: TableDB, pf: Record<string, unknown>, userId: string) {
    this.db = db;
    this.pf = pf;
    this.userId = userId;
  }

  get name(): string {
    return this.db.name;
  }
  get schema(): TableSchema {
    return this.db.schema;
  }
  close = () => this.db.close();

  /**
   * Check rows as the backend would store them: defaults set, values
   * normalized. One it would refuse (no such table, doesn't fit) is left for
   * it to refuse.
   */
  private async checkNewRows(
    tableName: string,
    rows: Record<string, unknown>[],
    msg: string,
  ): Promise<Result<never, DbError> | null> {
    const columns = await this.db.schema.describeTable(tableName);
    if (!columns.success) return columns;
    if (columns.value == null) return null;
    for (const row of rows) {
      const c = checkInsert(columns.value, row);
      const deny = "value" in c ? checkNewDoc(c.value, this.pf, msg) : null;
      if (deny) return deny;
    }
    return null;
  }

  query = async <T = Record<string, unknown>>(
    tableName: string,
    opts?: TableQuery,
  ): Promise<Result<T[], DbError>> => {
    return this.db.query<T>(tableName, mergeTableQuery(opts, this.pf));
  };

  count = async (
    tableName: string,
    opts?: TableWhereOptions,
  ): Promise<Result<number, DbError>> => {
    return this.db.count(tableName, mergeWhereOpts(opts, this.pf));
  };

  getById = async <T = Record<string, unknown>>(
    tableName: string,
    id: string,
  ): Promise<Result<T | null, DbError>> => {
    return checkFetchedDoc(
      await this.db.getById<T>(tableName, id),
      this.pf,
      "Requested row does not match permission filter",
    );
  };

  insert = async (
    tableName: string,
    row: Record<string, unknown>,
  ): Promise<Result<string, DbError>> => {
    const deny = await this.checkNewRows(
      tableName,
      [row],
      "Inserted row does not match permission filter",
    );
    if (deny) return deny;
    return this.db.insert(tableName, row);
  };

  insertMany = async (
    tableName: string,
    rows: Record<string, unknown>[],
  ): Promise<Result<string[], DbError>> => {
    const deny = await this.checkNewRows(
      tableName,
      rows,
      "Inserted row does not match permission filter",
    );
    if (deny) return deny;
    return this.db.insertMany(tableName, rows);
  };

  update = async (
    tableName: string,
    id: string,
    changes: Record<string, unknown>,
  ): Promise<Result<void, DbError>> => {
    const check = checkExistingDoc(
      await this.db.getById<Record<string, unknown>>(tableName, id),
      this.pf,
      "Row does not match permission filter",
    );
    if (!check.success) return check;
    const columns = await this.db.schema.describeTable(tableName);
    if (!columns.success) return columns;
    const c = checkUpdate(columns.value ?? [], id, changes);
    // Changes that don't fit are left for the backend to refuse
    if ("value" in c) {
      const deny = checkChangedDoc(
        check.value,
        { ...check.value, ...c.value },
        this.pf,
        this.userId,
        "Updated row does not match permission filter",
      );
      if (deny) return deny;
    }
    return this.db.update(tableName, id, changes);
  };

  upsert = async (
    tableName: string,
    row: Record<string, unknown>,
  ): Promise<Result<string, DbError>> => {
    if (row.id == null || row.id === "") {
      const deny = await this.checkNewRows(
        tableName,
        [row],
        "Updated row does not match permission filter",
      );
      return deny ?? this.db.upsert(tableName, row);
    }
    const check = checkExistingDoc(
      await this.db.getById<Record<string, unknown>>(
        tableName,
        row.id as string,
      ),
      this.pf,
      "Row does not match permission filter",
    );
    if (!check.success) return check;
    const columns = await this.db.schema.describeTable(tableName);
    if (!columns.success) return columns;
    const c = checkInsert(columns.value ?? [], row);
    // A row that doesn't fit is left for the backend to refuse
    if ("value" in c) {
      const deny = checkChangedDoc(
        check.value,
        c.value,
        this.pf,
        this.userId,
        "Updated row does not match permission filter",
      );
      if (deny) return deny;
    }
    return this.db.upsert(tableName, row);
  };

  delete = async (
    tableName: string,
    id: string,
  ): Promise<Result<void, DbError>> => {
    const check = checkExistingDoc(
      await this.db.getById(tableName, id),
      this.pf,
      "Row does not match permission filter",
    );
    if (!check.success) return check;
    return this.db.delete(tableName, id);
  };

  deleteWhere = async (
    tableName: string,
    opts?: TableWhereOptions,
  ): Promise<Result<number, DbError>> => {
    return this.db.deleteWhere(tableName, mergeWhereOpts(opts, this.pf));
  };

  subscribe = async (
    tableName: string,
    opts?: TableQuery,
  ): Promise<Result<SubscriptionCursor, DbError>> => {
    return this.db.subscribe(tableName, mergeTableQuery(opts, this.pf));
  };
}

import type {
  AnyDoc,
  CollectionGetAllOptions,
  CollectionQueryOptions,
} from "@bzr/bazaar-types";
import { EntityType } from "@bzr/bazaar-types";
import type {
  SubscriptionCursor,
  SubscriptionChange,
} from "../../types/api.ts";
import type { Result } from "../../types/result.ts";
import type { DbError } from "../../types/db-error.ts";
export type { AnyDoc };
export { EntityType };

export type SubscribeListener = (change: {
  new_val?: AnyDoc | null;
  old_val?: AnyDoc | null;
}) => void;

/**
 * Database adapter interface.
 * Each instance is bound to a single database (no dbName parameter).
 * Implemented by db/collection/mock.ts, sqlite.ts, postgres.ts.
 */
/** DDL operations for collections. */
export interface CollectionSchema {
  createCollection: (
    collectionName: string,
  ) => Promise<Result<boolean, DbError>>;
  dropCollection: (collectionName: string) => Promise<Result<void, DbError>>;
  listCollections: () => Promise<Result<string[], DbError>>;
}

export interface CollectionDB {
  readonly name: string;
  close: () => Promise<void>;
  schema: CollectionSchema;

  getOne: <T = AnyDoc>(
    collectionName: string,
    docId: string,
  ) => Promise<Result<T | null, DbError>>;
  getMany: <T = AnyDoc>(
    collectionName: string,
    docIds: string[],
  ) => Promise<Result<T[] | null, DbError>>;
  getAll: <T = AnyDoc>(
    collectionName: string,
    queryOptions?: CollectionGetAllOptions,
  ) => Promise<Result<T[], DbError>>;

  insertOne: (
    collectionName: string,
    doc: Record<string, unknown>,
    options?: { genId?: () => string; conflict?: "replace" },
  ) => Promise<Result<string, DbError>>;
  updateOne: (
    collectionName: string,
    doc: Record<string, unknown>,
  ) => Promise<Result<unknown, DbError>>;
  replaceOne: (
    collectionName: string,
    doc: Record<string, unknown>,
  ) => Promise<Result<unknown, DbError>>;
  deleteOne: (
    collectionName: string,
    docId: string,
  ) => Promise<Result<unknown, DbError>>;
  deleteAll: (
    collectionName: string,
    queryOptions?: CollectionQueryOptions,
  ) => Promise<Result<unknown, DbError>>;

  subscribeOne: (
    collectionName: string,
    docId: string,
  ) => Promise<Result<SubscriptionCursor, DbError>>;
  subscribeAll: (
    collectionName: string,
    queryOptions?: CollectionGetAllOptions,
  ) => Promise<Result<SubscriptionCursor, DbError>>;
  getStats?: () => Promise<unknown>;
  setIndices?: (collectionName: string, indexDefs: IndexDef) => Promise<void>;
}

/** Subscription entry shared by postgres and sqlite CollectionDB adapters. */
export interface SubEntry {
  docId?: string;
  jsPredicate?: (doc: Record<string, unknown>) => boolean;
  onChange?: (err: Error | null, change: SubscriptionChange) => void;
}

/** Index definition shared by all CollectionDB adapters. */
export type IndexDef = Record<string, string | string[]>;

import { uuidv4, uuidv7 } from "uuidv7";
import _ from "lodash";
import { mergeDoc } from "./merge.ts";

import type { CollectionDB, IndexDef } from "../names.ts";
import { getFilter, jsFilter } from "../filter/filter.ts";
import type {
  Doc,
  CollectionGetAllOptions,
  CollectionQueryOptions,
} from "@bzr/bazaar-types";
import type { SubscriptionCursor } from "../../types/index.ts";
import { ok, err } from "../../types/result.ts";
import type { Result } from "../../types/result.ts";
import type { DbError } from "../../types/db-error.ts";
import {
  collectionNotFound,
  duplicateId,
  keyGenFailed,
  invalidQuery,
} from "../../types/db-error.ts";
import { collectionQueryError } from "../query.ts";
import { compareStrings, rowComparator } from "../order.ts";

interface MockSubscription {
  docId?: string;
  filter?: (el: Record<string, unknown>) => boolean;
  onChange?: (
    err: Error | null,
    change: {
      oldDoc: Record<string, unknown> | null;
      newDoc: Record<string, unknown> | null;
    },
  ) => void;
  current?: Record<string, unknown> | Record<string, unknown>[] | null;
}

export interface MockCollection {
  docs: Record<string, unknown>[];
  subscriptions: Record<string, MockSubscription>;
}

const parseFilter = getFilter(jsFilter);

/**
 * Creates a mock CollectionDB instance bound to a specific in-memory store.
 */
export function createMockCollectionDb(
  dbName: string,
  store: Record<string, MockCollection>,
): CollectionDB & { getStats: () => Promise<Record<string, unknown>[]> } {
  const validate = function (collectionName: string): Result<void, DbError> {
    if (store[collectionName] == null) {
      return err(collectionNotFound(collectionName));
    }
    return ok(undefined);
  };

  const updateSubscriptions = async function (
    collectionName: string,
  ): Promise<void> {
    const col = store[collectionName];
    if (col == null) {
      return;
    }

    for (const sId in col.subscriptions) {
      const sub = col.subscriptions[sId];
      if (!sub || !sub.onChange) {
        continue;
      }
      if (sub.docId !== undefined) {
        const collection = col.docs;
        const idx = collection.findIndex(
          (r: Record<string, unknown>) => r.id === sub.docId,
        );

        if (idx > -1) {
          if (_.isEqual(collection[idx], sub.current)) {
            continue;
          }

          sub.onChange(null, {
            oldDoc: sub.current as Record<string, unknown> | null,
            newDoc: _.cloneDeep(collection[idx]!),
          });
          sub.current = _.cloneDeep(collection[idx]) as Record<string, unknown>;
        } else {
          if (sub.current === null) {
            continue;
          }
          sub.onChange(null, {
            oldDoc: sub.current as Record<string, unknown> | null,
            newDoc: null,
          });
          sub.current = null;
        }
        continue;
      }

      const collection = col.docs.filter(sub.filter!);
      const keys = new Set<string>();
      const oldDocs: Record<string, Record<string, unknown>> = {};
      const newDocs: Record<string, Record<string, unknown>> = {};
      for (const doc of sub.current as Record<string, unknown>[]) {
        oldDocs[doc.id as string] = doc;
        keys.add(doc.id as string);
      }
      for (const doc of collection) {
        newDocs[doc.id as string] = doc;
        keys.add(doc.id as string);
      }

      // Changes of one write go out in id order
      for (const key of [...keys].sort(compareStrings)) {
        if (oldDocs[key] != null && newDocs[key] != null) {
          if (!_.isEqual(oldDocs[key], newDocs[key])) {
            await sub.onChange(null, {
              oldDoc: oldDocs[key]!,
              newDoc: _.cloneDeep(newDocs[key]!),
            });
          }
          continue;
        }
        if (oldDocs[key] != null) {
          await sub.onChange(null, {
            oldDoc: oldDocs[key]!,
            newDoc: null,
          });
          continue;
        }
        if (newDocs[key] != null) {
          await sub.onChange(null, {
            oldDoc: null,
            newDoc: _.cloneDeep(newDocs[key]!),
          });
          continue;
        }
      }
      sub.current = _.cloneDeep(collection);
    }
  };

  return {
    name: dbName,
    close: async function (): Promise<void> {
      return;
    },
    getOne: async function <T = Doc>(collectionName: string, docId: string) {
      const v = validate(collectionName);
      if (!v.success) return v;

      const collection = store[collectionName]!.docs;
      const idx = collection.findIndex(
        (d: Record<string, unknown>) => d.id === docId,
      );
      if (idx > -1) {
        return ok(_.cloneDeep(collection[idx]) as T);
      }
      return ok(null as T | null);
    },
    getMany: async function <T = Doc>(
      collectionName: string,
      docIds: string[],
    ) {
      const v = validate(collectionName);
      if (!v.success) return v;

      const collection = store[collectionName]!.docs;
      const docs: Record<string, unknown>[] = [];
      for (const docId of docIds) {
        const idx = collection.findIndex(
          (d: Record<string, unknown>) => d.id === docId,
        );
        if (idx > -1) {
          docs.push(collection[idx]!);
        }
      }
      return ok(_.cloneDeep(docs) as T[]);
    },
    getAll: async function <T = Doc>(
      collectionName: string,
      queryOptions: CollectionGetAllOptions = {},
    ) {
      const { startOffset, endOffset, orderBy, filter } = queryOptions;
      const v = validate(collectionName);
      if (!v.success) return v;

      const e = collectionQueryError(queryOptions);
      if (e != null) return err(invalidQuery(e));

      const docs = store[collectionName]!.docs.filter(
        filter ? parseFilter(filter as Record<string, unknown>) : () => true,
      );
      docs.sort(rowComparator(orderBy));
      return ok(_.cloneDeep(docs.slice(startOffset ?? 0, endOffset)) as T[]);
    },
    subscribeOne: async function (collectionName: string, docId: string) {
      const v = validate(collectionName);
      if (!v.success) return v;
      const col1 = store[collectionName]!;

      const sId = uuidv4();

      col1.subscriptions[sId] = {};
      const sub1 = col1.subscriptions[sId]!;

      const collection = col1.docs;

      sub1.docId = docId;
      const idx = collection.findIndex(
        (r: Record<string, unknown>) => r.id === docId,
      );
      if (idx > -1) {
        sub1.current = _.cloneDeep(collection[idx]) as Record<string, unknown>;
      } else {
        sub1.current = null;
      }

      const cursor: SubscriptionCursor = {
        close: function () {
          const c = store[collectionName];
          if (c?.subscriptions[sId] != null) {
            delete c.subscriptions[sId];
          }
        },
        each: function (
          onChange: (
            err: Error | null,
            change: {
              newDoc: Record<string, unknown> | null;
              oldDoc: Record<string, unknown> | null;
            },
          ) => void,
        ) {
          const c = store[collectionName];
          const s = c?.subscriptions[sId];
          if (s != null) {
            s.onChange = (
              err: Error | null,
              change: {
                oldDoc: Record<string, unknown> | null;
                newDoc: Record<string, unknown> | null;
              },
            ) => {
              onChange(
                err,
                change != null
                  ? { newDoc: change.newDoc, oldDoc: change.oldDoc }
                  : { newDoc: null, oldDoc: null },
              );
            };
          }
        },
      };
      return ok(cursor);
    },
    subscribeAll: async function (
      collectionName: string,
      queryOptions: CollectionGetAllOptions = {},
    ) {
      const { filter } = queryOptions;
      const v = validate(collectionName);
      if (!v.success) return v;
      const e = collectionQueryError({ filter });
      if (e != null) return err(invalidQuery(e));
      const col2 = store[collectionName]!;

      const sId = uuidv4();

      col2.subscriptions[sId] = {};
      const sub2 = col2.subscriptions[sId]!;

      let collection = col2.docs;

      const combinedFilter = filter
        ? parseFilter(filter as Record<string, unknown>)
        : () => true;
      collection = collection.filter(combinedFilter);
      sub2.filter = combinedFilter;
      sub2.current = _.cloneDeep(collection);

      const cursor: SubscriptionCursor = {
        close: function () {
          const c = store[collectionName];
          if (c?.subscriptions[sId] != null) {
            delete c.subscriptions[sId];
          }
        },
        each: function (
          onChange: (
            err: Error | null,
            change: {
              newDoc: Record<string, unknown> | null;
              oldDoc: Record<string, unknown> | null;
            },
          ) => void,
        ) {
          const c = store[collectionName];
          const s = c?.subscriptions[sId];
          if (s != null) {
            s.onChange = (
              err: Error | null,
              change: {
                oldDoc: Record<string, unknown> | null;
                newDoc: Record<string, unknown> | null;
              },
            ) => {
              onChange(
                err,
                change != null
                  ? { newDoc: change.newDoc, oldDoc: change.oldDoc }
                  : { newDoc: null, oldDoc: null },
              );
            };
          }
        },
      };
      return ok(cursor);
    },
    insertOne: async function (
      collectionName: string,
      doc: Record<string, unknown>,
      options: { genId?: () => string; conflict?: string } = {},
    ) {
      const v = validate(collectionName);
      if (!v.success) return v;
      const col = store[collectionName]!;

      let genId: () => string = uuidv7;
      if (options.genId) {
        genId = options.genId;
        delete options.genId;
      }
      let generated = false;
      if (doc.id == null) {
        doc.id = genId();
        generated = true;
      }

      for (let failsafe = 0; failsafe < 10; failsafe++) {
        let duplicate = false;
        for (const i in col.docs) {
          if (col.docs[i]!.id === doc.id) {
            if (options.conflict === "replace") {
              col.docs[i] = _.cloneDeep(doc);
              await updateSubscriptions(collectionName);
              return ok(doc.id as string);
            }
            if (!generated) {
              return err(duplicateId());
            }
            duplicate = true;
            break;
          }
        }

        if (duplicate) {
          doc.id = genId();
          continue;
        }

        col.docs.push(_.cloneDeep(doc));
        await updateSubscriptions(collectionName);
        return ok(doc.id as string);
      }

      return err(keyGenFailed());
    },
    updateOne: async function (
      collectionName: string,
      doc: Record<string, unknown>,
    ) {
      const v = validate(collectionName);
      if (!v.success) return v;
      const col = store[collectionName]!;

      const inx = col.docs.findIndex(
        (r: Record<string, unknown>) => r.id === doc.id,
      );

      if (inx > -1) {
        mergeDoc(col.docs[inx]!, doc);
        await updateSubscriptions(collectionName);
      }
      return ok(undefined);
    },
    replaceOne: async function (
      collectionName: string,
      doc: Record<string, unknown>,
    ) {
      const v = validate(collectionName);
      if (!v.success) return v;
      const col = store[collectionName]!;

      const inx = col.docs.findIndex(
        (r: Record<string, unknown>) => r.id === doc.id,
      );
      if (inx > -1) {
        col.docs[inx] = _.cloneDeep(doc);
        await updateSubscriptions(collectionName);
      }
      return ok(undefined);
    },
    deleteOne: async function (collectionName: string, docId: string) {
      const v = validate(collectionName);
      if (!v.success) return v;
      const col = store[collectionName]!;

      col.docs = col.docs.filter(
        (r: Record<string, unknown>) => r.id !== docId,
      );
      await updateSubscriptions(collectionName);
      return ok(undefined);
    },
    deleteAll: async function (
      collectionName: string,
      queryOptions: CollectionQueryOptions = {},
    ) {
      const { filter } = queryOptions;
      const v = validate(collectionName);
      if (!v.success) return v;
      const e = collectionQueryError({ filter });
      if (e != null) return err(invalidQuery(e));
      const col = store[collectionName]!;

      const matchFilter = filter
        ? parseFilter(filter as Record<string, unknown>)
        : () => true;

      col.docs = col.docs.filter((el) => !matchFilter(el));
      await updateSubscriptions(collectionName);
      return ok(undefined);
    },
    schema: {
      createCollection: async function (collectionName: string) {
        if (store[collectionName] != null) {
          return ok(false);
        }
        store[collectionName] = {
          docs: [],
          subscriptions: {},
        };
        return ok(true);
      },
      dropCollection: async function (collectionName: string) {
        delete store[collectionName];
        return ok(undefined as void);
      },
      listCollections: async function () {
        return ok(Object.getOwnPropertyNames(store).sort(compareStrings));
      },
    },
    getStats: async function (): Promise<Record<string, unknown>[]> {
      return [];
    },
    setIndices: async function (
      _collectionName: string,
      _indexDefs: IndexDef,
    ): Promise<void> {
      // No-op for mock adapter
    },
  };
}

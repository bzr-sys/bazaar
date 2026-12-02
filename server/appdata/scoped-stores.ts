/**
 * Permission-scoped wrapper for AppDbStores.
 *
 * Wraps each store method to enforce the permissionFilter. When no
 * filter exists, returns the stores unchanged.
 */
import type { AppDbStores } from "../appdb/types.ts";
import type { Result } from "../types/result.ts";
import type { DbError } from "../types/db-error.ts";
import type {
  CollectionGetAllOptions,
  CollectionQueryOptions,
} from "@bzr/bazaar-types";
import {
  mergeGetAllOpts,
  mergeQueryOpts,
  checkFetchedDoc,
  checkExistingDoc,
  checkNewDoc,
  checkMergedDoc,
} from "./scope-helpers.ts";

export function scopeAppDbStores(
  stores: AppDbStores,
  permissionFilter: Record<string, unknown> | undefined,
  userId: string,
): AppDbStores {
  if (!permissionFilter) return stores;
  const pf = permissionFilter;

  function scopeGetById<T>(
    original: (id: string) => Promise<Result<T | null, DbError>>,
  ): (id: string) => Promise<Result<T | null, DbError>> {
    return async (id) =>
      checkFetchedDoc(
        await original(id),
        pf,
        "Doc does not match permission filter",
      );
  }

  function scopeGetAll<T>(
    original: (opts?: CollectionGetAllOptions) => Promise<Result<T[], DbError>>,
  ): (opts?: CollectionGetAllOptions) => Promise<Result<T[], DbError>> {
    return (opts) => original(mergeGetAllOpts(opts, pf));
  }

  function scopeInsert(
    original: (
      doc: Record<string, unknown>,
      opts?: { genId?: () => string },
    ) => Promise<Result<string, DbError>>,
  ): typeof original {
    return async (doc, opts) => {
      const deny = checkNewDoc(
        doc,
        pf,
        "Inserted doc does not match permission filter",
      );
      if (deny) return deny;
      return original(doc, opts);
    };
  }

  function scopeUpdate<D extends { id: string }>(
    getById: (id: string) => Promise<Result<unknown | null, DbError>>,
    original: (doc: D) => Promise<Result<unknown, DbError>>,
  ): typeof original {
    return async (doc) => {
      const check = checkExistingDoc(
        await getById(doc.id),
        pf,
        "Doc does not match permission filter",
      );
      if (!check.success) return check;
      const deny = checkMergedDoc(
        check.value as Record<string, unknown>,
        doc,
        pf,
        userId,
        "Updated doc does not match permission filter",
      );
      if (deny) return deny;
      return original(doc);
    };
  }

  function scopeDelete(
    getById: (id: string) => Promise<Result<unknown | null, DbError>>,
    original: (id: string) => Promise<Result<unknown, DbError>>,
  ): typeof original {
    return async (id) => {
      const check = checkExistingDoc(
        await getById(id),
        pf,
        "Doc does not match permission filter",
      );
      if (!check.success) return check;
      return original(id);
    };
  }

  // Use the raw stores' getById for pre-mutation checks
  const rawPermGetById = stores.permissions.getById;
  const rawGroupGetById = stores.groups.getById;
  const rawFileGetById = stores.files.getById;

  return {
    permissions: {
      getById: scopeGetById(stores.permissions.getById),
      getAll: scopeGetAll(stores.permissions.getAll),
      insert: scopeInsert(stores.permissions.insert),
      delete: scopeDelete(rawPermGetById, stores.permissions.delete),
      deleteAll: (opts?: CollectionQueryOptions) =>
        stores.permissions.deleteAll(mergeQueryOpts(opts, pf)),
    },
    groups: {
      getById: scopeGetById(stores.groups.getById),
      getAll: scopeGetAll(stores.groups.getAll),
      insert: scopeInsert(stores.groups.insert),
      update: scopeUpdate(rawGroupGetById, stores.groups.update),
      delete: scopeDelete(rawGroupGetById, stores.groups.delete),
    },
    files: {
      getById: scopeGetById(stores.files.getById),
      getAll: scopeGetAll(stores.files.getAll),
      insert: scopeInsert(stores.files.insert),
      update: scopeUpdate(rawFileGetById, stores.files.update),
      delete: scopeDelete(rawFileGetById, stores.files.delete),
      subscribeAll: (opts?: CollectionGetAllOptions) =>
        stores.files.subscribeAll(mergeGetAllOpts(opts, pf)),
    },
  };
}

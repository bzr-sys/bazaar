/**
 * React hooks for Bazaar: live data, subscribed while the component that
 * uses it is mounted.
 *
 * ```ts
 * // bazaar.ts
 * export const bzr = new BazaarApp({ ... })
 * export const { useCollection, useDoc, useShared } = createBazaar(bzr)
 * ```
 * @module
 */
import { useMemo, useSyncExternalStore } from "react";
import type { BazaarApp } from "../index.js";
import type {
  AnyDoc,
  DeepPartial,
  Doc,
  FilterObject,
  GrantedPermission,
  OrderBy,
} from "../types/index.js";
import {
  liveDoc,
  liveList,
  writes,
  type DocState,
  type ListOptions,
  type ListState,
  type Writes,
} from "../live/collection.js";
import {
  liveShared,
  type SharedDoc,
  type SharedState,
} from "../live/shared.js";
import type { Store } from "../live/store.js";

export type { ListOptions, Writes, SharedDoc };

const idleList: ListState<never> = { docs: [], loading: false, error: null };
const idleDoc: DocState<never> = { doc: null, loading: false, error: null };
const noSubscribe = () => () => {};

/**
 * Follows the store `make` returns, a new one each time the value of `deps`
 * changes (compared as JSON, so a filter written inline is fine).
 */
function useStore<S>(deps: unknown[], make: () => Store<S> | null, idle: S): S {
  const key = JSON.stringify(deps);
  // Only `key` tells when to make a new one
  const store = useMemo(make, [key]);
  return useSyncExternalStore(
    store?.subscribe ?? noSubscribe,
    store?.get ?? (() => idle),
    store?.get ?? (() => idle),
  );
}

/** The hooks, on `bzr` */
export function createBazaar(bzr: BazaarApp) {
  /**
   * The docs of a collection that match `filter`, live and sorted by
   * `orderBy` (then ID), as `getAll` sorts. Plus writes to that collection.
   */
  function useCollection<T extends Doc = AnyDoc>(
    name: string,
    filter: FilterObject = {},
    options: ListOptions = {},
  ): ListState<T> & Writes<T> {
    const state = useStore(
      [name, filter, options],
      () => liveList<T>(bzr, name, filter, options),
      idleList as ListState<T>,
    );
    const write = useMemo(
      () => writes<T>(bzr, name, options.ownerId),
      [name, options.ownerId],
    );
    return { ...state, ...write };
  }

  /** One doc, live; none while `id` is null or undefined */
  function useDoc<T extends Doc = AnyDoc>(
    name: string,
    id: string | null | undefined,
    options: { ownerId?: string } = {},
  ) {
    const state = useStore(
      [name, id, options],
      () => (id == null ? null : liveDoc<T>(bzr, name, id, options)),
      idleDoc as DocState<T>,
    );
    const write = useMemo(() => {
      const w = writes<T>(bzr, name, options.ownerId);
      const docId = () => {
        if (id == null) throw new Error("useDoc: no doc ID");
        return id;
      };
      return {
        update: (changes: DeepPartial<T>) => w.update(docId(), changes),
        replace: (doc: Omit<T, "id"> | T) => w.replace(docId(), doc),
        remove: () => w.remove(docId()),
      };
    }, [name, id, options.ownerId]);
    return { ...state, ...write };
  }

  /**
   * What other owners share with the user in a collection, merged and
   * sorted: each doc with its owner and what the user may do with it.
   * Sharing and unsharing show up by themselves.
   */
  function useShared<T extends Doc = AnyDoc>(
    name: string,
    options: { filter?: FilterObject; orderBy?: OrderBy } = {},
  ): SharedState<T> & { writesFor(ownerId: string): Writes<T> } {
    const state = useStore(
      [name, options],
      () => liveShared<T>(bzr, name, options),
      idleShared as SharedState<T>,
    );
    const writesFor = useMemo(
      () => (ownerId: string) => writes<T>(bzr, name, ownerId),
      [name],
    );
    return { ...state, writesFor };
  }

  return { useCollection, useDoc, useShared };
}

const idleShared: SharedState<never> = {
  docs: [],
  grants: [] as readonly GrantedPermission[],
  loading: false,
  error: null,
};

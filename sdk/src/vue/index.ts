/**
 * Vue composables for Bazaar: live data as refs, subscribed while the
 * component (or effect scope, e.g. a Pinia store) that uses it lives.
 *
 * ```ts
 * // bazaar.ts
 * export const bzr = new BazaarApp({ ... })
 * export const { useCollection, useDoc, useShared } = createBazaar(bzr)
 * ```
 * @module
 */
import {
  computed,
  getCurrentScope,
  onScopeDispose,
  shallowRef,
  toValue,
  watch,
  type ComputedRef,
  type MaybeRefOrGetter,
} from "vue";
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
  type ListOptions,
  type Writes,
} from "../live/collection.js";
import { liveShared, type SharedDoc } from "../live/shared.js";
import type { Store } from "../live/store.js";

export type { ListOptions, Writes, SharedDoc };

/**
 * Follows the store `make` returns, anew each time the value of `key`
 * changes; none while `make` returns null.
 */
function follow<S>(
  key: () => unknown,
  make: () => Store<S> | null,
  idle: S,
): { value: S } {
  const state = shallowRef<S>(idle);
  let leave: (() => void) | undefined;
  const stop = watch(
    () => JSON.stringify(key()),
    () => {
      leave?.();
      leave = undefined;
      const store = make();
      if (store === null) {
        state.value = idle;
        return;
      }
      state.value = store.get();
      leave = store.subscribe(() => (state.value = store.get()));
    },
    { immediate: true, flush: "sync" },
  );
  if (getCurrentScope()) {
    onScopeDispose(() => {
      stop();
      leave?.();
    });
  }
  return state;
}

type Refs<S> = { readonly [K in keyof S]: ComputedRef<S[K]> };

function refs<S extends object>(state: { value: S }, keys: (keyof S)[]) {
  const out = {} as Record<keyof S, ComputedRef<unknown>>;
  for (const k of keys) out[k] = computed(() => state.value[k]);
  return out as Refs<S>;
}

/**
 * The composables, on `bzr`. Their arguments may be refs or getters: the
 * subscription follows them.
 */
export function createBazaar(bzr: BazaarApp) {
  /**
   * The docs of a collection that match `filter`, live and sorted by
   * `orderBy` (then ID), as `getAll` sorts. Plus writes to that collection.
   */
  function useCollection<T extends Doc = AnyDoc>(
    name: MaybeRefOrGetter<string>,
    filter: MaybeRefOrGetter<FilterObject> = {},
    options: MaybeRefOrGetter<ListOptions> = {},
  ) {
    const state = follow(
      () => [toValue(name), toValue(filter), toValue(options)],
      () => liveList<T>(bzr, toValue(name), toValue(filter), toValue(options)),
      { docs: [] as readonly T[], loading: false, error: null as unknown },
    );
    const to = () => writes<T>(bzr, toValue(name), toValue(options).ownerId);
    const write: Writes<T> = {
      insert: (doc) => to().insert(doc),
      update: (id, changes) => to().update(id, changes),
      replace: (id, doc) => to().replace(id, doc),
      remove: (id) => to().remove(id),
    };
    return { ...refs(state, ["docs", "loading", "error"]), ...write };
  }

  /** One doc, live; none while `id` is null or undefined */
  function useDoc<T extends Doc = AnyDoc>(
    name: MaybeRefOrGetter<string>,
    id: MaybeRefOrGetter<string | null | undefined>,
    options: MaybeRefOrGetter<{ ownerId?: string }> = {},
  ) {
    const state = follow(
      () => [toValue(name), toValue(id), toValue(options)],
      () => {
        const docId = toValue(id);
        return docId == null
          ? null
          : liveDoc<T>(bzr, toValue(name), docId, toValue(options));
      },
      { doc: null as T | null, loading: false, error: null as unknown },
    );
    const to = () => {
      const docId = toValue(id);
      if (docId == null) throw new Error("useDoc: no doc ID");
      return {
        w: writes<T>(bzr, toValue(name), toValue(options).ownerId),
        docId,
      };
    };
    return {
      ...refs(state, ["doc", "loading", "error"]),
      update: (changes: DeepPartial<T>) => {
        const { w, docId } = to();
        return w.update(docId, changes);
      },
      replace: (doc: Omit<T, "id"> | T) => {
        const { w, docId } = to();
        return w.replace(docId, doc);
      },
      remove: () => {
        const { w, docId } = to();
        return w.remove(docId);
      },
    };
  }

  /**
   * What other owners share with the user in a collection, merged and
   * sorted: each doc with its owner and what the user may do with it.
   * Sharing and unsharing show up by themselves.
   */
  function useShared<T extends Doc = AnyDoc>(
    name: MaybeRefOrGetter<string>,
    options: MaybeRefOrGetter<{
      filter?: FilterObject;
      orderBy?: OrderBy;
    }> = {},
  ) {
    const state = follow(
      () => [toValue(name), toValue(options)],
      () => liveShared<T>(bzr, toValue(name), toValue(options)),
      {
        docs: [] as readonly SharedDoc<T>[],
        grants: [] as readonly GrantedPermission[],
        loading: false,
        error: null as unknown,
      },
    );
    return {
      ...refs(state, ["docs", "grants", "loading", "error"]),
      /** Writes to the collection in `ownerId`'s database */
      writesFor: (ownerId: string) => writes<T>(bzr, toValue(name), ownerId),
    };
  }

  return { useCollection, useDoc, useShared };
}

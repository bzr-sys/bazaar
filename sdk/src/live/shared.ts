import type { BazaarApp } from "../index.js";
import type {
  AnyDoc,
  Doc,
  FilterObject,
  GrantedPermission,
  OrderBy,
  PermissionType,
} from "../types/index.js";
import { runSubscription } from "./collection.js";
import { hold } from "./optimistic.js";
import { docComparator } from "./order.js";
import { lazyStore, type Store } from "./store.js";

/** A doc another owner shares with the user */
export type SharedDoc<T> = {
  /** Whose database it's in */
  ownerId: string;
  /** What the user may do with it: of every grant that reaches it */
  types: PermissionType[];
  doc: T;
};

export type SharedState<T> = {
  /** Sorted by `orderBy`, then by ID and owner */
  docs: readonly SharedDoc<T>[];
  /** The user's grants on the collection */
  grants: readonly GrantedPermission[];
  /** Until the grants and the docs they reach are read */
  loading: boolean;
  error: unknown;
};

type Entry<T> = { ownerId: string; doc: T; grants: Set<string> };

function both(a: FilterObject | undefined, b: FilterObject): FilterObject {
  const has = (f: FilterObject | undefined): f is FilterObject =>
    f !== undefined && Object.keys(f).length > 0;
  if (has(a) && has(b)) return { $and: [a, b] };
  return has(a) ? a : b;
}

/**
 * What other owners share with the user in a collection, merged: one
 * subscription per grant, on a context per owner. Grants that come or go
 * (shared, unshared, changed) come and go in `docs`.
 */
export function liveShared<T extends Doc = AnyDoc>(
  bzr: BazaarApp,
  name: string,
  options: { filter?: FilterObject; orderBy?: OrderBy } = {},
): Store<SharedState<T>> {
  const filter = options.filter ?? {};
  const cmp = docComparator(options.orderBy);
  return lazyStore<SharedState<T>>(
    { docs: [], grants: [], loading: true, error: null },
    (set) => {
      let stopped = false;
      const grants = new Map<string, GrantedPermission>();
      const stops = new Map<string, () => void>();
      const entries = new Map<string, Entry<T>>();
      let loading = true;
      /** Grants whose first read isn't in yet */
      const starting = new Set<string>();
      let grantsRead = false;
      let error: unknown = null;

      const emit = () => {
        if (stopped) return;
        if (loading && grantsRead && starting.size === 0) loading = false;
        if (loading) return;
        const docs = [...entries.values()]
          .sort(
            (a, b) =>
              cmp(a.doc, b.doc) ||
              (a.ownerId < b.ownerId ? -1 : a.ownerId > b.ownerId ? 1 : 0),
          )
          .map((e) => ({
            ownerId: e.ownerId,
            types: [
              ...new Set(
                [...e.grants].flatMap(
                  (g) => grants.get(g)?.permission.types ?? [],
                ),
              ),
            ],
            doc: e.doc,
          }));
        set({ docs, grants: [...grants.values()], loading, error });
      };

      const keyOf = (ownerId: string, id: string) => `${ownerId}\n${id}`;
      const put = (g: GrantedPermission, doc: T) => {
        const key = keyOf(g.ownerId, doc.id);
        const entry = entries.get(key);
        if (entry) {
          entry.doc = doc;
          entry.grants.add(g.id);
        } else {
          entries.set(key, {
            ownerId: g.ownerId,
            doc,
            grants: new Set([g.id]),
          });
        }
      };
      const drop = (g: GrantedPermission, id: string) => {
        const key = keyOf(g.ownerId, id);
        const entry = entries.get(key);
        if (!entry) return;
        entry.grants.delete(g.id);
        if (entry.grants.size === 0) entries.delete(key);
      };

      /** Per owner: this store's docs of theirs, for writes shown at once */
      const held = new Map<string, () => void>();
      const holdOwner = (ownerId: string) => {
        if (held.has(ownerId)) return;
        held.set(
          ownerId,
          hold<T>(bzr, name, ownerId, {
            apply(id, change) {
              const key = keyOf(ownerId, id);
              const entry = entries.get(key);
              if (entry === undefined) return null;
              const old = entry.doc;
              const next = change(old);
              if (next === null) entries.delete(key);
              else entry.doc = next;
              emit();
              return () => {
                if (next === null) {
                  if (entries.has(key)) return;
                  entries.set(key, entry);
                } else {
                  if (entry.doc !== next) return;
                  entry.doc = old;
                }
                emit();
              };
            },
          }),
        );
      };
      const releaseOwner = (ownerId: string) => {
        if ([...grants.values()].some((g) => g.ownerId === ownerId)) return;
        held.get(ownerId)?.();
        held.delete(ownerId);
      };

      const follow = (g: GrantedPermission) => {
        grants.set(g.id, g);
        holdOwner(g.ownerId);
        starting.add(g.id);
        let started = false;
        const done = () => {
          started = true;
          starting.delete(g.id);
          emit();
        };
        stops.set(
          g.id,
          runSubscription<T>(
            bzr,
            name,
            g.ownerId,
            (c, l) => c.subscribeAll(both(g.permission.filter, filter), l),
            {
              onInitial: (doc) => put(g, doc),
              onAdd: (doc) => (put(g, doc), started && emit()),
              onChange: (_old, doc) => (put(g, doc), started && emit()),
              onDelete: (doc) => (drop(g, doc.id), started && emit()),
              onError: (e) => ((error = e), emit()),
            },
            done,
            (e) => {
              error = e;
              done();
            },
          ),
        );
      };

      const unfollow = (g: GrantedPermission) => {
        stops.get(g.id)?.();
        stops.delete(g.id);
        starting.delete(g.id);
        grants.delete(g.id);
        for (const [key, entry] of entries) {
          entry.grants.delete(g.id);
          if (entry.grants.size === 0) entries.delete(key);
        }
        releaseOwner(g.ownerId);
      };

      const unsubscribe = bzr.permissions.granted
        .subscribe(
          { collectionName: name },
          {
            onInitial: (g) => !stopped && follow(g),
            onAdd: (g) => !stopped && (follow(g), emit()),
            onChange: (old, g) =>
              !stopped && (unfollow(old), follow(g), emit()),
            onDelete: (g) => !stopped && (unfollow(g), emit()),
            onError: (e) => ((error = e), emit()),
          },
        )
        .then(
          (unsub) => {
            grantsRead = true;
            emit();
            return unsub;
          },
          (e: unknown) => {
            grantsRead = true;
            error = e;
            emit();
            return undefined;
          },
        );

      return () => {
        stopped = true;
        for (const stop of stops.values()) stop();
        stops.clear();
        for (const unhold of held.values()) unhold();
        held.clear();
        void unsubscribe.then((unsub) => unsub?.()).catch(() => {});
      };
    },
  );
}

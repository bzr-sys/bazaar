import type { BazaarApp, CollectionAPI } from "../index.js";
import type {
  AnyDoc,
  DeepPartial,
  Doc,
  FilterObject,
  OrderBy,
  SubscribeListener,
} from "../types/index.js";
import { holdContext } from "./contexts.js";
import { hold, merged, optimistic, type Holder } from "./optimistic.js";
import { docComparator } from "./order.js";
import { lazyStore, type Store } from "./store.js";

export type ListState<T> = {
  /** Sorted by `orderBy`, then by ID */
  docs: readonly T[];
  /** Until the first read is in */
  loading: boolean;
  /** Why subscribing, or restoring the subscription after a reconnect, failed */
  error: unknown;
};

export type DocState<T> = {
  /** `null` when there's no such doc */
  doc: T | null;
  loading: boolean;
  error: unknown;
};

export type ListOptions = {
  orderBy?: OrderBy;
  /** Another owner's database, e.g. a team's. Default: the user's own */
  ownerId?: string;
};

/**
 * Writes to one collection of one owner. `update`, `replace` and `remove`
 * show at once in the page's live lists and docs, and are undone there if
 * the server refuses them; `insert` shows once the server has it.
 */
export type Writes<T extends Doc> = {
  /** @returns The doc ID */
  insert(doc: Omit<T, "id"> | T): Promise<string>;
  update(id: string, changes: DeepPartial<T>): Promise<unknown>;
  replace(id: string, doc: Omit<T, "id"> | T): Promise<unknown>;
  remove(id: string): Promise<unknown>;
};

/** The collection, on the owner's database, held until `release` */
export function holdCollection<T extends Doc>(
  bzr: BazaarApp,
  name: string,
  ownerId: string | undefined,
): { collection: Promise<CollectionAPI<T>>; release: () => void } {
  if (ownerId === undefined) {
    return {
      collection: Promise.resolve(bzr.collection<T>(name)),
      release: () => {},
    };
  }
  const { context, release } = holdContext(bzr, ownerId);
  return { collection: context.then((c) => c.collection<T>(name)), release };
}

export function writes<T extends Doc>(
  bzr: BazaarApp,
  name: string,
  ownerId: string | undefined,
): Writes<T> {
  const run = async <R>(f: (c: CollectionAPI<T>) => Promise<R>) => {
    const { collection, release } = holdCollection<T>(bzr, name, ownerId);
    try {
      return await f(await collection);
    } finally {
      release();
    }
  };
  const at = <R>(
    id: string,
    change: (doc: T) => T | null,
    write: () => Promise<R>,
  ) => optimistic<T, R>(bzr, name, ownerId, id, change, write);
  return {
    insert: (doc) => run((c) => c.insertOne(doc)),
    update: (id, changes) =>
      at(
        id,
        (d) => merged(d, changes),
        () => run((c) => c.updateOne(id, changes)),
      ),
    replace: (id, doc) =>
      at(
        id,
        () => merged({ id } as T, doc),
        () => run((c) => c.replaceOne(id, doc)),
      ),
    remove: (id) =>
      at(
        id,
        () => null,
        () => run((c) => c.deleteOne(id)),
      ),
  };
}

/**
 * A subscription that starts with its store and ends with it: subscribes
 * with `listener`, and unsubscribes and lets go of the context when stopped,
 * also when it stops before subscribing finished.
 */
export function runSubscription<T extends Doc>(
  bzr: BazaarApp,
  name: string,
  ownerId: string | undefined,
  subscribe: (
    c: CollectionAPI<T>,
    l: SubscribeListener<T>,
  ) => Promise<() => Promise<unknown>>,
  listener: SubscribeListener<T>,
  onStarted: () => void,
  onFailed: (e: unknown) => void,
): () => void {
  let stopped = false;
  const { collection, release } = holdCollection<T>(bzr, name, ownerId);
  // Nothing reaches the store once it stopped
  const guarded: SubscribeListener<T> = {};
  for (const key of Object.keys(listener) as (keyof SubscribeListener<T>)[]) {
    const f = listener[key] as ((...a: unknown[]) => void) | undefined;
    (guarded as Record<string, unknown>)[key] = (...a: unknown[]) => {
      if (!stopped) f?.(...a);
    };
  }
  const unsubscribe = collection
    .then((c) => subscribe(c, guarded))
    .then(
      (unsub) => {
        if (!stopped) onStarted();
        return unsub;
      },
      (e: unknown) => {
        if (!stopped) onFailed(e);
        return undefined;
      },
    );
  return () => {
    stopped = true;
    void unsubscribe
      .then((unsub) => unsub?.())
      .catch(() => {})
      .finally(release);
  };
}

/** Index where `doc` goes in the sorted `docs` */
function indexFor<T>(docs: readonly T[], doc: T, cmp: (a: T, b: T) => number) {
  let lo = 0;
  let hi = docs.length;
  while (lo < hi) {
    const mid = (lo + hi) >>> 1;
    if (cmp(docs[mid]!, doc) <= 0) lo = mid + 1;
    else hi = mid;
  }
  return lo;
}

/**
 * Sorted docs, kept in order as they change. Each change makes a new array,
 * so frameworks see it changed.
 */
export class SortedDocs<T extends Doc> {
  docs: readonly T[] = [];
  private cmp: (a: T, b: T) => number;
  /** Docs from the first read come unsorted: sorted once, when needed */
  private sorted = true;

  constructor(orderBy: OrderBy | undefined) {
    this.cmp = docComparator(orderBy);
  }

  initial(doc: T): void {
    (this.docs as T[]).push(doc);
    this.sorted = false;
  }

  put(doc: T): void {
    const docs = this.without(doc.id);
    docs.splice(indexFor(docs, doc, this.cmp), 0, doc);
    this.docs = docs;
  }

  remove(id: string): void {
    this.docs = this.without(id);
  }

  find(id: string): T | undefined {
    return this.docs.find((d) => d.id === id);
  }

  /** The docs, sorted */
  get(): readonly T[] {
    if (!this.sorted) {
      this.docs = [...this.docs].sort(this.cmp);
      this.sorted = true;
    }
    return this.docs;
  }

  private without(id: string): T[] {
    const docs = [...this.get()];
    const i = docs.findIndex((d) => d.id === id);
    if (i >= 0) docs.splice(i, 1);
    return docs;
  }
}

/** The docs of a collection that match `filter`, live and sorted */
export function liveList<T extends Doc = AnyDoc>(
  bzr: BazaarApp,
  name: string,
  filter: FilterObject = {},
  options: ListOptions = {},
): Store<ListState<T>> {
  return lazyStore<ListState<T>>(
    { docs: [], loading: true, error: null },
    (set) => {
      const sorted = new SortedDocs<T>(options.orderBy);
      let loading = true;
      let error: unknown = null;
      const emit = () => set({ docs: sorted.get(), loading, error });
      const changed = () => {
        if (!loading) emit();
      };
      const unhold = hold<T>(bzr, name, options.ownerId, {
        apply(id, change) {
          const old = sorted.find(id);
          if (old === undefined) return null;
          const next = change(old);
          if (next === null) sorted.remove(id);
          else sorted.put(next);
          changed();
          return () => {
            const now = sorted.find(id);
            if (next === null ? now !== undefined : now !== next) return;
            sorted.put(old);
            changed();
          };
        },
      });
      const stop = runSubscription<T>(
        bzr,
        name,
        options.ownerId,
        (c, l) => c.subscribeAll(filter, l),
        {
          onInitial: (doc) => sorted.initial(doc),
          onAdd: (doc) => (sorted.put(doc), changed()),
          onChange: (_old, doc) => (sorted.put(doc), changed()),
          onDelete: (doc) => (sorted.remove(doc.id), changed()),
          onError: (e) => ((error = e), emit()),
        },
        () => ((loading = false), emit()),
        (e) => ((loading = false), (error = e), emit()),
      );
      return () => (unhold(), stop());
    },
  );
}

/** One doc, live */
export function liveDoc<T extends Doc = AnyDoc>(
  bzr: BazaarApp,
  name: string,
  id: string,
  options: { ownerId?: string } = {},
): Store<DocState<T>> {
  return lazyStore<DocState<T>>(
    { doc: null, loading: true, error: null },
    (set) => {
      let doc: T | null = null;
      let loading = true;
      let error: unknown = null;
      const emit = () => set({ doc, loading, error });
      const changed = () => {
        if (!loading) emit();
      };
      const holder: Holder<T> = {
        apply(docId, change) {
          const old = doc;
          if (old === null || docId !== id) return null;
          const next = change(old);
          doc = next;
          changed();
          return () => {
            if (doc !== next) return;
            doc = old;
            changed();
          };
        },
      };
      const unhold = hold<T>(bzr, name, options.ownerId, holder);
      const stop = runSubscription<T>(
        bzr,
        name,
        options.ownerId,
        (c, l) => c.subscribeOne(id, l),
        {
          onInitial: (d) => (doc = d),
          onAdd: (d) => ((doc = d), changed()),
          onChange: (_old, d) => ((doc = d), changed()),
          onDelete: () => ((doc = null), changed()),
          onError: (e) => ((error = e), emit()),
        },
        () => ((loading = false), emit()),
        (e) => ((loading = false), (error = e), emit()),
      );
      return () => (unhold(), stop());
    },
  );
}

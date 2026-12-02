/**
 * Whose rows a store method reads or writes. A store method
 * (bazaar/stores.ts) is defined once, over this server's tables, with its
 * partition: an owner's rows (a user, team or org), a lookup that may find
 * its row in any partition, or a query over all of them. Core runs
 * every method on its own tables. A deployment that spreads accounts over
 * several servers gives `createBazaarStores` a `Route` that sends each call
 * where its rows are.
 */
import type { AppData } from "../appdata/index.ts";
import type { Result } from "../types/result.ts";
import type { DbError } from "../types/db-error.ts";
import type { LocalStores } from "./local.ts";
import type { BazaarStores } from "./stores.ts";

export interface StoreContext {
  /** This server's tables */
  local: LocalStores;
  /** The stores, for methods built on others */
  stores: BazaarStores;
  /** What store methods need of the app DBs */
  appData: () => Pick<AppData, "open" | "localPermission">;
}

export type Run<A extends unknown[], T> = (
  ctx: StoreContext,
  ...args: A
) => Promise<Result<T, DbError>>;

/** ID of the user, team or org whose rows the call touches */
export type Owner<A extends unknown[]> = (args: A) => string | undefined;

export type Partition<A extends unknown[]> =
  | { kind: "local" }
  | { kind: "owner"; owner: Owner<A>; writes?: boolean }
  | { kind: "ownerLive"; owner: Owner<A> }
  | { kind: "found"; cacheMs?: number; missMs?: number }
  | { kind: "all"; cacheMs?: number }
  | { kind: "eachOwner"; cacheMs?: number }
  | { kind: "eachFound" };

export interface Method<A extends unknown[], T> {
  at: Partition<A>;
  run: Run<A, T>;
}

/** Rows of this server alone, or a method built on other methods */
export const local = <A extends unknown[], T>(
  run: Run<A, T>,
): Method<A, T> => ({ at: { kind: "local" }, run });

/** The rows of the user, team or org `owner` names (of the call's arguments) */
export const byOwner = <A extends unknown[], T>(
  run: Run<A, T>,
  owner: Owner<NoInfer<A>>,
): Method<A, T> => ({ at: { kind: "owner", owner }, run });

/** Like `byOwner`, for a write */
export const byOwnerWrite = <A extends unknown[], T>(
  run: Run<A, T>,
  owner: Owner<NoInfer<A>>,
): Method<A, T> => ({ at: { kind: "owner", owner, writes: true }, run });

/** Like `byOwner`, for a live subscription: it runs where the caller is connected */
export const byOwnerLive = <A extends unknown[], T>(
  run: Run<A, T>,
  owner: Owner<NoInfer<A>>,
): Method<A, T> => ({ at: { kind: "ownerLive", owner }, run });

/**
 * A lookup by an ID or token that names no owner: the first answer (not
 * null). A routed answer may be reused for `cacheMs`, none for `missMs`.
 */
export const found = <A extends unknown[], T>(
  run: Run<A, T | null>,
  opts: { cacheMs?: number; missMs?: number } = {},
): Method<A, T | null> => ({ at: { kind: "found", ...opts }, run });

/** A query across owners: the lists of all partitions joined */
export const fromAll = <A extends unknown[], T>(
  run: Run<A, T[]>,
  opts: { cacheMs?: number } = {},
): Method<A, T[]> => ({ at: { kind: "all", ...opts }, run });

/** The first argument lists users, teams or orgs: each by its owner, the answers (by ID) merged */
export const eachByOwner = <R extends unknown[], T>(
  run: Run<[string[], ...R], Map<string, T>>,
  opts: { cacheMs?: number } = {},
): Method<[string[], ...R], Map<string, T>> => ({
  at: { kind: "eachOwner", cacheMs: opts.cacheMs },
  run,
});

/** The first argument lists IDs that name no owner: each found wherever it is */
export const eachFound = <T>(
  run: Run<[string[]], Map<string, T>>,
): Method<[string[]], Map<string, T>> => ({ at: { kind: "eachFound" }, run });

export type Defs = Record<string, Record<string, Method<never, unknown>>>;

type Callable<M> =
  M extends Method<infer A, infer T>
    ? (...args: A) => Promise<Result<T, DbError>>
    : never;

export type Bound<D> = {
  [S in keyof D]: { [K in keyof D[S]]: Callable<D[S][K]> };
};

/** Sends a call of `store.method` where its rows are */
export type Route = (
  ctx: StoreContext,
  store: string,
  method: string,
  def: Method<unknown[], unknown>,
) => (...args: unknown[]) => Promise<Result<unknown, DbError>>;

/** Every call on this server's tables */
export const runHere: Route =
  (ctx, _store, _method, def) =>
  (...args) =>
    def.run(ctx, ...args);

/** The callable stores of `defs` */
export function bind<D extends Defs>(
  defs: D,
  ctx: StoreContext,
  route: Route = runHere,
): Bound<D> {
  const stores: Record<string, Record<string, unknown>> = {};
  for (const [store, methods] of Object.entries(defs)) {
    stores[store] = {};
    for (const [name, def] of Object.entries(methods)) {
      stores[store][name] = route(
        ctx,
        store,
        name,
        def as unknown as Method<unknown[], unknown>,
      );
    }
  }
  return stores as Bound<D>;
}

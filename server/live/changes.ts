/**
 * Changes to what users belong to, bought or may access, for what's open on
 * this server: subscriptions that follow them, and clients told to reload.
 *
 * - `usersChanged`: a user's orgs or teams, or purchases, changed
 *   (`live/watch.ts` sees their rows written here). Tells this server's
 *   listeners, then `extensions.onUsersChanged`, which may tell other
 *   servers: they call `usersChangedHere`.
 * - `appAccessChanged`: an app DB's `_permissions` or `_groups` were written.
 * - `watchAccess`: either of them, for one user and DB, debounced.
 */
import type { ServerConfig } from "../types/config.ts";

/**
 * - `orgs`: the orgs (or teams) they're in, or one of them, changed
 * - `purchases`: their purchases changed
 * - `access`: what their `$teams` or `$purchases` resolve to may have changed
 */
export const usersChangeKinds = ["orgs", "purchases", "access"] as const;
export type UsersChangeKind = (typeof usersChangeKinds)[number];

export interface UsersChange {
  userIds: string[];
  what: UsersChangeKind[];
}

type UsersListener = (change: UsersChange) => void;
type AppListener = (dbName: string) => void;

interface Hub {
  users: Set<UsersListener>;
  apps: Set<AppListener>;
}

/** How long `watchAccess` waits for more changes before calling back */
export const ACCESS_DEBOUNCE_MS = 100;

const hubs = new WeakMap<ServerConfig, Hub>();

function hub(config: ServerConfig): Hub {
  let found = hubs.get(config);
  if (found == null) {
    found = { users: new Set(), apps: new Set() };
    hubs.set(config, found);
  }
  return found;
}

/** Tell this server's listeners, then the deployment's `onUsersChanged` */
export function usersChanged(config: ServerConfig, change: UsersChange): void {
  if (change.userIds.length === 0 || change.what.length === 0) return;
  usersChangedHere(config, change);
  void Promise.resolve(config.extensions?.onUsersChanged?.(change)).catch(
    () => undefined,
  );
}

/** Tell this server's listeners only: for a change another server saw */
export function usersChangedHere(
  config: ServerConfig,
  change: UsersChange,
): void {
  for (const listener of [...hub(config).users]) listener(change);
}

/** Calls `listener` on each change to users; returns the function that stops it */
export function onUsersChanged(
  config: ServerConfig,
  listener: UsersListener,
): () => void {
  const users = hub(config).users;
  users.add(listener);
  return () => users.delete(listener);
}

/** An app DB's `_permissions` or `_groups` were written on this server */
export function appAccessChanged(config: ServerConfig, dbName: string): void {
  for (const listener of [...hub(config).apps]) listener(dbName);
}

/** Calls `listener` after writes to an app DB's `_permissions` or `_groups` */
export function onAppAccessChanged(
  config: ServerConfig,
  listener: AppListener,
): () => void {
  const apps = hub(config).apps;
  apps.add(listener);
  return () => apps.delete(listener);
}

/**
 * Calls `onChange` (debounced) when what `userId` may access in `dbName`
 * may have changed: their teams or purchases, or the DB's grants or groups.
 * Returns the function that stops it.
 */
export function watchAccess(
  config: ServerConfig,
  { userId, dbName }: { userId: string; dbName: string },
  onChange: () => void,
): () => void {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const soon = () => {
    if (timer !== undefined) return;
    timer = setTimeout(() => {
      timer = undefined;
      onChange();
    }, ACCESS_DEBOUNCE_MS);
    timer.unref?.();
  };
  const stopUsers = onUsersChanged(config, (change) => {
    if (change.what.includes("access") && change.userIds.includes(userId)) {
      soon();
    }
  });
  const stopApps = onAppAccessChanged(config, (name) => {
    if (name === dbName) soon();
  });
  return () => {
    clearTimeout(timer);
    stopUsers();
    stopApps();
  };
}

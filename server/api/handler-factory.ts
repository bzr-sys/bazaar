/**
 * Factory functions for Socket.IO API handlers.
 *
 * Eliminates repeated boilerplate (validation, reserved-name checks,
 * storage-quota checks, permission checks) so each handler only
 * contains its unique business logic.
 */
import type Joi from "joi";
import type {
  ServerConfig,
  BazaarSocket,
  ApiCallback,
  SubscriptionCursor,
  SubscriptionChange,
} from "../types/index.ts";
import type { CollectionDB } from "../db/collection/types.ts";
import type { TableDB } from "../db/table/types.ts";
import type { AppDbStores } from "../appdb/types.ts";
import type { BazaarStores } from "../bazaar/stores.ts";
import type { Result } from "../types/result.ts";
import type { DbError } from "../types/db-error.ts";
import { reservedCollectionName } from "../db/names.ts";
import {
  reservedCollectionNameError,
  dbErrorToApiError,
  requestLimitError,
} from "../errors/api.ts";
import { validatePayload } from "../errors/validation.ts";
import { uuidv4 } from "uuidv7";
import {
  maxSubscriptionsPerSocket,
  maxSubscriptionsPerUser,
} from "../limits/constants.ts";
import type { ScopedAppDb, PermissionTarget } from "../appdata/index.ts";
import {
  onUsersChanged,
  watchAccess,
  type UsersChangeKind,
} from "../live/changes.ts";
import {
  checkStorageQuota,
  checkBlobStorageQuota,
} from "../db/lifecycle/quota.ts";

// ── Types ────────────────────────────────────────────────────────────

/** Context passed to business logic once the app DB is open. */
export interface HandlerContext<T> {
  value: T;
  socket: BazaarSocket;
  stores: BazaarStores;
  config: ServerConfig;
  /** Permission-scoped CollectionDB. Filter enforcement is automatic. */
  db: CollectionDB;
  /** Permission-scoped AppDbStores. Filter enforcement is automatic. */
  appStores: AppDbStores;
  /** Whether the caller's permission lets a new doc like this in */
  allowsNew: (doc: Record<string, unknown>) => boolean;
  callback: ApiCallback;
}

/** The handler context plus the app data it was built from. */
interface OpenedAppDb<T> {
  ctx: HandlerContext<T>;
  appDb: ScopedAppDb;
  /** What the caller sees, as a string: see `ScopedAppDb.scopeOf` */
  scope: string;
  /** Opens it again with the caller's permissions now; null once they have none */
  reopen: () => Promise<OpenedAppDb<T> | null>;
}

/** Extended context for table handlers that also resolves a TableDB. */
export interface TableHandlerContext<T> extends HandlerContext<T> {
  /** Permission-scoped TableDB. Filter enforcement is automatic. */
  tableDb: TableDB;
}

/** Pipeline configuration shared by all factory functions. */
export interface HandlerOptions<T> {
  schema: Joi.ObjectSchema<T>;
  event: string;
  permissionType: string;
  permissionTarget: PermissionTarget | ((value: T) => PermissionTarget);
  checkReservedName?: (value: T) => string | undefined;
  checkStorageQuota?: boolean;
  checkBlobStorageQuota?: boolean;
}

/** Context for bazaar-DB-only handlers (no app DB, no permission checks). */
export interface BazaarHandlerContext<T> {
  value: T;
  socket: BazaarSocket;
  stores: BazaarStores;
  config: ServerConfig;
  callback: ApiCallback;
}

/** Options for bazaar-DB-only handlers. */
export interface BazaarHandlerOptions<T> {
  schema: Joi.ObjectSchema<T>;
  event: string;
}

type SocketHandler = (
  this: BazaarSocket,
  payload: unknown,
  callback: ApiCallback,
) => Promise<void>;

type HandlerFactory = (config: ServerConfig) => SocketHandler;

// ── Shared checks ────────────────────────────────────────────────────

/**
 * Validate the payload, check permissions and quota, then open the app DB
 * scoped to the caller. On failure, answers the callback and returns null.
 */
async function checkAndOpenAppDb<
  T extends { ownerId?: string; filter?: Record<string, unknown> },
>(
  options: HandlerOptions<T>,
  config: ServerConfig,
  socket: BazaarSocket,
  payload: unknown,
  callback: ApiCallback,
): Promise<OpenedAppDb<T> | null> {
  const { stores } = config;

  // 1. Validate
  const value = validatePayload<T>(
    options.schema,
    payload,
    callback,
    options.event,
  );
  if (!value) return null;

  // 2. Reserved name check
  if (options.checkReservedName) {
    const name = options.checkReservedName(value);
    if (name != null && name !== "" && reservedCollectionName(name)) {
      callback(reservedCollectionNameError);
      return null;
    }
  }

  // 3. Permission check
  const target =
    typeof options.permissionTarget === "function"
      ? options.permissionTarget(value)
      : options.permissionTarget;

  const request = {
    userId: socket.userId,
    appId: socket.appId,
    ownerId: value.ownerId,
    target,
    type: options.permissionType,
  };
  const result = await config.appData.openFor({
    ...request,
    caller: { type: "socket", socketId: socket.id },
  });
  if (!result.success) {
    callback({ error: result.error });
    return null;
  }
  const appDb = result.value;

  // 4. Storage quota check, after the permission check: refused writes
  // must not fill the owner's count
  if (options.checkStorageQuota === true) {
    const spaceResult = await checkStorageQuota(
      stores,
      socket.userId,
      value.ownerId,
      {
        bytes: Buffer.byteLength(JSON.stringify(value)),
        appData: config.appData,
      },
    );
    if (!spaceResult.success) {
      callback({ error: spaceResult.error });
      return null;
    }
  }

  // 4b. Blob storage quota check
  if (options.checkBlobStorageQuota === true) {
    const blobResult = await checkBlobStorageQuota(
      stores,
      socket.userId,
      value.ownerId,
    );
    if (!blobResult.success) {
      callback({ error: blobResult.error });
      return null;
    }
  }

  // As the caller sent it: tokens resolve again when their access changes
  const filter =
    value.filter == null ? undefined : structuredClone(value.filter);
  const opened = (appDb: ScopedAppDb): OpenedAppDb<T> => {
    const resolved = { ...value };
    if (filter != null) {
      resolved.filter = structuredClone(filter);
      appDb.resolveTokens(resolved.filter);
    }
    return {
      appDb,
      scope: appDb.scopeOf(filter),
      reopen: async () => {
        const again = await config.appData.openFor({
          ...request,
          caller: { type: "rest" },
        });
        return again.success ? opened(again.value) : null;
      },
      ctx: {
        value: resolved,
        socket,
        stores,
        config,
        db: appDb.db,
        appStores: appDb.stores,
        allowsNew: appDb.allowsNew,
        callback,
      },
    };
  };
  return opened(appDb);
}

// ── createHandler ────────────────────────────────────────────────────

export function createHandler<T extends { ownerId?: string }>(
  options: HandlerOptions<T>,
  businessLogic: (ctx: HandlerContext<T>) => Promise<void>,
): HandlerFactory {
  return function (config: ServerConfig): SocketHandler {
    return async function (
      this: BazaarSocket,
      payload: unknown,
      callback: ApiCallback,
    ): Promise<void> {
      const opened = await checkAndOpenAppDb(
        options,
        config,
        this,
        payload,
        callback,
      );
      if (!opened) return;
      await businessLogic(opened.ctx);
    };
  };
}

// ── createBazaarHandler ──────────────────────────────────────────────

/**
 * Factory for handlers that operate only on the bazaar system DB.
 * Provides validation + stores context with no app DB, permissions, or ownerId.
 */
export function createBazaarHandler<T>(
  options: BazaarHandlerOptions<T>,
  businessLogic: (ctx: BazaarHandlerContext<T>) => Promise<void>,
): HandlerFactory {
  return function (config: ServerConfig): SocketHandler {
    return async function (
      this: BazaarSocket,
      payload: unknown,
      callback: ApiCallback,
    ): Promise<void> {
      const value = validatePayload<T>(
        options.schema,
        payload,
        callback,
        options.event,
      );
      if (value == null) return;
      await businessLogic({
        value,
        socket: this,
        stores: config.stores,
        config,
        callback,
      });
    };
  };
}

// ── Shared helpers ──────────────────────────────────────────────────

async function withTableDb<T>({
  ctx,
  appDb,
}: OpenedAppDb<T>): Promise<TableHandlerContext<T>> {
  return { ...ctx, tableDb: await appDb.tableDb() };
}

/**
 * Closes the cursor and answers with an error when the socket, or the user's
 * sockets for this app on this server, hold their most subscriptions. Call
 * right before adding to `changefeeds`, with no await in between, so a burst
 * can't pass the check together.
 */
export function refuseOverSubscriptionCap(
  socket: BazaarSocket,
  cursor: SubscriptionCursor,
  callback: ApiCallback,
): boolean {
  const message = overSubscriptionCap(socket);
  if (message == null) return false;
  cursor.close();
  callback({ error: requestLimitError({ message, limit: "subscriptions" }) });
  return true;
}

function overSubscriptionCap(socket: BazaarSocket): string | null {
  if (Object.keys(socket.changefeeds).length >= maxSubscriptionsPerSocket) {
    return `A connection can hold ${maxSubscriptionsPerSocket} subscriptions. Unsubscribe from some first.`;
  }
  // Every socket of the user is in this room (server.ts)
  let held = 0;
  for (const id of socket.nsp.adapter.rooms.get(`user:${socket.userId}`) ??
    []) {
    const other = socket.nsp.sockets.get(id) as BazaarSocket | undefined;
    if (other?.appId !== socket.appId) continue;
    held += Object.keys(other.changefeeds ?? {}).length;
  }
  if (held >= maxSubscriptionsPerUser) {
    return `You can hold ${maxSubscriptionsPerUser} subscriptions in this app across connections. Unsubscribe from some first.`;
  }
  return null;
}

/**
 * Send the cursor's changes to the socket, in order, as the caller may see
 * them now. Each change, and each change to what the caller may access
 * (`watchAccess`), opens the DB again with the caller's permissions:
 *
 * - same scope: the change is sent
 * - another scope (their grants, teams, groups or purchases changed): the
 *   cursor is built again under the same handle, and `{ resync: true }`
 *   tells the client to load again
 * - no permission left: the subscription ends with `{ ended: true }`
 */
function wireSubscription<T>(
  first: OpenedAppDb<T>,
  cursor: SubscriptionCursor,
  build: (
    opened: OpenedAppDb<T>,
  ) => Promise<Result<SubscriptionCursor, DbError>>,
): void {
  const { socket, config } = first.ctx;
  if (refuseOverSubscriptionCap(socket, cursor, first.ctx.callback)) return;
  const subscriptionHandle = uuidv4();
  let current = { opened: first, cursor };
  let closed = false;
  let sending = Promise.resolve();

  const stopWatching = watchAccess(
    config,
    { userId: socket.userId, dbName: first.appDb.name },
    () => check(null, current.cursor),
  );
  const handle: SubscriptionCursor = {
    close: () => {
      closed = true;
      stopWatching();
      current.cursor.close();
    },
    each: () => undefined,
  };
  const end = () => {
    if (socket.changefeeds[subscriptionHandle] === handle) {
      delete socket.changefeeds[subscriptionHandle];
    }
    handle.close();
    socket.emit(subscriptionHandle, { ended: true });
  };

  const check = (
    change: SubscriptionChange | null,
    from: SubscriptionCursor,
  ) => {
    sending = sending.then(async () => {
      // A change of a cursor built before the scope changed: the client loads again
      if (closed || from !== current.cursor) return;
      const fresh = await current.opened.reopen().catch(() => null);
      if (closed) return;
      if (fresh == null) return end();
      if (fresh.scope === current.opened.scope) {
        if (change != null) socket.emit(subscriptionHandle, change);
        return;
      }
      const built = await build(fresh).catch(() => null);
      if (built?.success !== true) return end();
      if (closed) return built.value.close();
      const old = current.cursor;
      current = { opened: fresh, cursor: built.value };
      listen(built.value);
      old.close();
      socket.emit(subscriptionHandle, { resync: true });
    });
  };
  const listen = (c: SubscriptionCursor) =>
    c.each((err, change) => {
      if (change != null) check(change, c);
    });

  listen(cursor);
  socket.changefeeds[subscriptionHandle] = handle;
  first.ctx.callback({ data: subscriptionHandle });
}

// ── createTableHandler ───────────────────────────────────────────────

export function createTableHandler<T extends { ownerId?: string }>(
  options: HandlerOptions<T>,
  businessLogic: (ctx: TableHandlerContext<T>) => Promise<void>,
): HandlerFactory {
  return function (config: ServerConfig): SocketHandler {
    return async function (
      this: BazaarSocket,
      payload: unknown,
      callback: ApiCallback,
    ): Promise<void> {
      const opened = await checkAndOpenAppDb(
        options,
        config,
        this,
        payload,
        callback,
      );
      if (!opened) return;

      const tableCtx = await withTableDb(opened);

      await businessLogic(tableCtx);
    };
  };
}

// ── createSubscriptionHandler ────────────────────────────────────────

export function createSubscriptionHandler<T extends { ownerId?: string }>(
  options: HandlerOptions<T>,
  buildSubscription: (
    ctx: HandlerContext<T>,
  ) => Promise<Result<SubscriptionCursor, DbError>>,
): HandlerFactory {
  return function (config: ServerConfig): SocketHandler {
    return async function (
      this: BazaarSocket,
      payload: unknown,
      callback: ApiCallback,
    ): Promise<void> {
      const opened = await checkAndOpenAppDb(
        options,
        config,
        this,
        payload,
        callback,
      );
      if (!opened) return;

      const build = (o: OpenedAppDb<T>) => buildSubscription(o.ctx);
      const subResult = await build(opened);
      if (!subResult.success) {
        callback({ error: dbErrorToApiError(subResult.error) });
        return;
      }

      wireSubscription(opened, subResult.value, build);
    };
  };
}

// ── createTableSubscriptionHandler ───────────────────────────────────

export function createTableSubscriptionHandler<T extends { ownerId?: string }>(
  options: HandlerOptions<T>,
  buildSubscription: (
    ctx: TableHandlerContext<T>,
  ) => Promise<Result<SubscriptionCursor, DbError>>,
): HandlerFactory {
  return function (config: ServerConfig): SocketHandler {
    return async function (
      this: BazaarSocket,
      payload: unknown,
      callback: ApiCallback,
    ): Promise<void> {
      const opened = await checkAndOpenAppDb(
        options,
        config,
        this,
        payload,
        callback,
      );
      if (!opened) return;

      const build = async (o: OpenedAppDb<T>) =>
        buildSubscription(await withTableDb(o));
      const subResult = await build(opened);
      if (!subResult.success) {
        callback({ error: dbErrorToApiError(subResult.error) });
        return;
      }

      wireSubscription(opened, subResult.value, build);
    };
  };
}

// ── User changes ─────────────────────────────────────────────────────

/**
 * A subscription to the caller's own changes of `kind` (their orgs, their
 * purchases): `{ resync: true }` on the handle tells the client to load again.
 */
export function subscribeToOwnChanges(
  config: ServerConfig,
  socket: BazaarSocket,
  kind: UsersChangeKind,
  callback: ApiCallback,
): void {
  let stop = () => undefined as unknown;
  const handle: SubscriptionCursor = {
    close: () => stop(),
    each: () => undefined,
  };
  if (refuseOverSubscriptionCap(socket, handle, callback)) return;
  const subscriptionHandle = uuidv4();
  stop = onUsersChanged(config, (change) => {
    if (change.what.includes(kind) && change.userIds.includes(socket.userId)) {
      socket.emit(subscriptionHandle, { resync: true });
    }
  });
  socket.changefeeds[subscriptionHandle] = handle;
  callback({ data: subscriptionHandle });
}

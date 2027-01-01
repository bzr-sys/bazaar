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
} from "../types/index.ts";
import type { CollectionDB } from "../db/collection/types.ts";
import type { TableDB } from "../db/table/types.ts";
import type { AppDbStores } from "../appdb/types.ts";
import type { BazaarStores } from "../bazaar/stores.ts";
import {
  dataRefusal,
  isDataEvent,
  isLinkCreate,
  linksElsewhereMessage,
} from "../node/node.ts";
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
  /** Whether the caller still has the permission it was opened with */
  stillAllowed: () => Promise<boolean>;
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

  // Not this server's data: a data node's owners, or the user's own elsewhere
  const link = config.node == null && isLinkCreate(options.event);
  const refusal =
    config.node != null || isDataEvent(options.event) || link
      ? await dataRefusal(
          config,
          socket.userId,
          value.ownerId,
          socket.dataAt ?? null,
        )
      : null;
  if (refusal != null) {
    callback({
      error: link ? { ...refusal, message: linksElsewhereMessage } : refusal,
    });
    return null;
  }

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
  // A data node keeps its owners' data with no limits of this server's
  if (options.checkStorageQuota === true && config.node == null) {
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
  if (options.checkBlobStorageQuota === true && config.node == null) {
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

  appDb.resolveTokens(value.filter);

  return {
    appDb,
    stillAllowed: async () =>
      (await config.appData.openFor({ ...request, caller: { type: "rest" } }))
        .success,
    ctx: {
      value,
      socket,
      stores,
      config,
      db: appDb.db,
      appStores: appDb.stores,
      allowsNew: appDb.allowsNew,
      callback,
    },
  };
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
 * Send the cursor's changes to the socket, in order. Each change re-checks
 * the permission first: once it's gone, the subscription ends.
 */
function wireSubscription<T>(
  cursor: SubscriptionCursor,
  ctx: HandlerContext<T>,
  stillAllowed: () => Promise<boolean>,
): void {
  const { socket } = ctx;
  if (refuseOverSubscriptionCap(socket, cursor, ctx.callback)) return;
  const subscriptionHandle = uuidv4();
  let sending = Promise.resolve();

  cursor.each((err, changes) => {
    if (changes == null) return;
    sending = sending.then(async () => {
      if (socket.changefeeds[subscriptionHandle] !== cursor) return;
      if (!(await stillAllowed().catch(() => false))) {
        delete socket.changefeeds[subscriptionHandle];
        await cursor.close();
        return;
      }
      socket.emit(subscriptionHandle, changes);
    });
  });

  ctx.socket.changefeeds[subscriptionHandle] = cursor;
  ctx.callback({ data: subscriptionHandle });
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

      const subResult = await buildSubscription(opened.ctx);
      if (!subResult.success) {
        callback({ error: dbErrorToApiError(subResult.error) });
        return;
      }

      wireSubscription(subResult.value, opened.ctx, opened.stillAllowed);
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

      const tableCtx = await withTableDb(opened);

      const subResult = await buildSubscription(tableCtx);
      if (!subResult.success) {
        callback({ error: dbErrorToApiError(subResult.error) });
        return;
      }

      wireSubscription(subResult.value, tableCtx, opened.stillAllowed);
    };
  };
}

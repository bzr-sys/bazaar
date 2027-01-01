import { io, Socket } from "socket.io-client";

import type { BazaarMessage, Doc, SubscribeListener } from "../types/index.js";
import {
  answeredError,
  BazaarError,
  deepEqual,
  ErrorTypes,
  isLimitError,
} from "../utils/index.js";
import { tokenKeyName } from "../constants/index.js";
import { renewBeforeMs, type ServerToken } from "../auth/server-tokens.js";

/** How long a call waits for a connection */
const connectTimeoutMs = 10_000;
/** How long a call waits for its answer, e.g. when the socket drops meanwhile */
const answerTimeoutMs = 30_000;
/** How long until connecting again after the server failed to let us in */
const serverErrorRetryMs = 5_000;
/** How long until a failed renewal of a server token is tried again */
const renewRetryMs = 30_000;

type Change<T> = { newDoc: T | null; oldDoc: T | null };

/**
 * One Socket.IO connection to a Bazaar server. Everything on that server shares
 * it: the user's own DB and every context, as each call names its owner.
 * @internal
 */
export class Connection {
  /** Called when the socket connects, also after a reconnect */
  onConnect: () => Promise<void>;

  /**
   * Called when the server refuses this user (invalid or expired token, profile
   * incomplete), with the refusal's error type if it has one. Not called for
   * network or server failures, which are retried.
   */
  onConnectError: (message: string, type?: number) => Promise<void>;

  /**
   * Called when a connected socket is lost, other than by closing it. After a
   * network failure it keeps trying by itself
   */
  onDisconnect?: () => Promise<void>;

  /** Called for every call refused over a limit, before the call rejects. `call` names the call */
  onLimitReached?: (error: BazaarError, call: string) => void;

  /** Called for every call that went through. `call` names the call */
  onAnswered?: (call: string) => void;

  /** Called when the last owner is released on a connection that may close */
  private onIdle?: () => void;

  /**
   * A token for this server, when it isn't the user's own: the login token
   * stays with its issuer. Without it, the login token.
   */
  private serverToken?: (fresh: boolean) => Promise<ServerToken>;
  /** A refused server token was swapped again since the last connect */
  private swappedAfterRefusal = false;
  /** The next attempt swaps for a new server token */
  private swapNext = false;
  /** Why the last server token couldn't be had, if so */
  private tokenFailure?: { message: string; type?: number };
  private renewTimer?: ReturnType<typeof setTimeout>;

  /** The server this connects to. Null before a login named one. */
  readonly uri: () => string | null;
  private socket?: Socket;
  private lastError?: string;
  private retryTimer?: ReturnType<typeof setTimeout>;
  /** Tries again now, when the app is back in front or the device back online */
  private wake?: () => void;
  private subscriptions = new Set<Subscription<never>>();
  private owners = new Map<string, number>();

  constructor(
    uri: () => string | null,
    onConnect: () => Promise<void>,
    onConnectError: (message: string, type?: number) => Promise<void>,
    onIdle?: () => void,
    serverToken?: (fresh: boolean) => Promise<ServerToken>,
  ) {
    this.uri = uri;
    this.onConnect = onConnect;
    this.onConnectError = onConnectError;
    this.onIdle = onIdle;
    this.serverToken = serverToken;
  }

  /**
   * Whether this connects to the user's own server, which takes the login
   * token. Other servers take server tokens.
   */
  get isHomeServer(): boolean {
    return this.serverToken === undefined;
  }

  /**
   * The token this server takes: a server token, or the stored login token.
   * `fresh`: a new server token, not the one held
   */
  async token(fresh = false): Promise<string | null> {
    if (this.serverToken === undefined) {
      return localStorage.getItem(tokenKeyName);
    }
    const held = await this.serverToken(fresh);
    this.renewAt(held.expiresAt);
    return held.token;
  }

  /** Sends the server a new server token before the one it has runs out */
  private renewAt(expiresAt: number): void {
    clearTimeout(this.renewTimer);
    this.renewTimer = setTimeout(
      () => void this.renew(),
      Math.max(0, expiresAt - renewBeforeMs - Date.now()),
    );
  }

  private async renew(): Promise<void> {
    // Connecting again takes a new one anyway
    if (this.serverToken === undefined || !this.connected) return;
    try {
      const held = await this.serverToken(false);
      await this.emit("v1:serverToken:renew", { token: held.token });
      this.renewAt(held.expiresAt);
    } catch {
      // Else the server ends the socket at expiry, and it connects again
      this.renewTimer = setTimeout(() => void this.renew(), renewRetryMs);
    }
  }

  /**
   * Connects with the stored auth token, if any.
   */
  connect(): void {
    const login = localStorage.getItem(tokenKeyName);
    const uri = this.uri();
    if (login === null || uri === null) {
      return;
    }

    this.close();
    // Asked on every attempt: a server token may have run out meanwhile
    const socket = io(uri, {
      auth: (send) => {
        this.token(this.swapNext).then(
          (token) => {
            this.swapNext = false;
            this.tokenFailure = undefined;
            send({ token: token ?? "" });
          },
          (e: unknown) => {
            this.tokenFailure = {
              message: (e as Error).message,
              type: (e as { type?: number }).type,
            };
            send({ token: "" });
          },
        );
      },
    });
    this.socket = socket;

    let connectedBefore = false;
    socket.on("connect", async () => {
      this.lastError = undefined;
      this.swappedAfterRefusal = false;
      if (connectedBefore) await this.restoreSubscriptions();
      connectedBefore = true;
      await this.onConnect();
    });

    socket.on("disconnect", async (reason) => {
      // Closed on purpose: no news
      if (reason === "io client disconnect") return;
      await this.onDisconnect?.();
    });

    socket.on("connect_error", async (error) => {
      const failure = this.tokenFailure;
      this.lastError = failure?.message ?? error.message;

      // A network failure: the socket keeps trying by itself
      if (socket.active === true) return;

      // The server failed to let us in, which says nothing about the user.
      // A refused socket doesn't try again by itself. A server token the
      // issuer refused is the refusal; offline or the issuer failing, a failure
      const type =
        failure !== undefined
          ? failure.type
          : (error as { data?: { type?: number } }).data?.type;
      if (type === ErrorTypes.Unspecified || type === ErrorTypes.Offline) {
        this.retryTimer = setTimeout(
          () => socket.connect(),
          serverErrorRetryMs,
        );
        return;
      }

      // A server token refused, e.g. its issuer has a new key: swap again, once
      if (
        failure === undefined &&
        this.serverToken !== undefined &&
        !this.swappedAfterRefusal
      ) {
        this.swappedAfterRefusal = true;
        this.swapNext = true;
        socket.connect();
        return;
      }

      let errorMessage = this.lastError;
      if (errorMessage.includes("Unauthorized")) {
        errorMessage = "Unauthorized";
      } else if (errorMessage.includes("TokenExpiredError")) {
        errorMessage = "Token expired";
      }
      await this.onConnectError(errorMessage, type);
    });

    // A socket waits out its backoff before it tries again, up to seconds,
    // while a phone that just woke up or got its network back can connect now
    this.wake = () => {
      if (document.visibilityState !== "visible") return;
      if (socket.connected || !socket.active) return;
      // connect() alone waits for the backoff: start over
      socket.disconnect().connect();
    };
    window.addEventListener("online", this.wake);
    document.addEventListener("visibilitychange", this.wake);
  }

  /** Closes the socket. Subscriptions on it are gone. */
  close(): void {
    clearTimeout(this.retryTimer);
    clearTimeout(this.renewTimer);
    if (this.wake !== undefined) {
      window.removeEventListener("online", this.wake);
      document.removeEventListener("visibilitychange", this.wake);
      this.wake = undefined;
    }
    this.socket?.close();
    this.socket = undefined;
    this.subscriptions.clear();
  }

  /** A context of this owner uses the connection. */
  retainOwner(ownerId: string): void {
    this.owners.set(ownerId, (this.owners.get(ownerId) ?? 0) + 1);
  }

  /**
   * A context of this owner is done with the connection. After the last one,
   * the server can close the owner's DB, or the connection isn't needed at all.
   */
  releaseOwner(ownerId: string): void {
    const count = (this.owners.get(ownerId) ?? 0) - 1;
    if (count > 0) {
      this.owners.set(ownerId, count);
      return;
    }
    this.owners.delete(ownerId);
    if (this.onIdle) {
      if (this.owners.size > 0) return;
      this.close();
      this.onIdle();
      return;
    }
    if (this.connected) {
      this.emit("v1:releaseContext", { ownerId }).catch(() => {});
    }
  }

  /** Waits until connected. @returns The socket's ID */
  async ready(): Promise<string> {
    const socket = this.socket;
    if (socket === undefined) {
      throw new BazaarError(
        ErrorTypes.Unspecified,
        "Uninitialized data API. Possible unauthenticated request",
      );
    }
    if (socket.connected) return socket.id!;
    // No network at all: no use waiting for it
    if (socket.active && navigator.onLine === false) {
      throw new BazaarError(ErrorTypes.Offline, "No network connection");
    }

    return new Promise((resolve, reject) => {
      const onConnect = () => {
        clearTimeout(timer);
        resolve(socket.id!);
      };
      const timer = setTimeout(() => {
        socket.off("connect", onConnect);
        const reason = this.lastError == null ? "" : `: ${this.lastError}`;
        // Still trying: the server can't be reached. Else it refused the user
        const type = socket.active
          ? ErrorTypes.Offline
          : ErrorTypes.Unspecified;
        reject(
          new BazaarError(type, `Timeout waiting for on connect${reason}`),
        );
      }, connectTimeoutMs);
      socket.once("connect", onConnect);
    });
  }

  get socketId(): string | undefined {
    return this.socket?.id;
  }

  get connected(): boolean {
    return this.socket?.connected ?? false;
  }

  /**
   * Promisifies a Data API emit event
   *
   * @param event - A Data API event name, like `v1:collections:create`
   * @param payload -
   */
  async emit<T>(event: string, payload: unknown): Promise<T> {
    await this.ready();
    return new Promise<T>((resolve, reject) => {
      this.socket!.timeout(answerTimeoutMs).emit(
        event,
        payload,
        (
          timeout: Error | null,
          response: {
            error?: Parameters<typeof answeredError>[0] & { message: string };
            [key: string]: unknown;
          },
        ) => {
          if (timeout != null) {
            // Lost the server meanwhile, or it didn't answer
            const type = this.connected
              ? ErrorTypes.Unspecified
              : ErrorTypes.Offline;
            reject(
              new BazaarError(type, `No answer from Bazaar (event: ${event})`),
            );
          } else if (response.error !== undefined) {
            reject(
              this.refused(
                answeredError(
                  response.error,
                  `${response.error.message} (event: ${event})`,
                ),
                event,
              ),
            );
          } else {
            this.onAnswered?.(event);
            resolve(response as T);
          }
        },
      );
    });
  }

  /** Tells `onLimitReached` about a refusal over a limit. @returns The error */
  refused<E>(error: E, call: string): E {
    if (isLimitError(error)) this.onLimitReached?.(error, call);
    return error;
  }

  /** Marks a subscription to be restored when the socket reconnects. */
  add<T extends Doc>(subscription: Subscription<T>): void {
    this.subscriptions.add(subscription as unknown as Subscription<never>);
  }

  remove<T extends Doc>(subscription: Subscription<T>): void {
    this.subscriptions.delete(subscription as unknown as Subscription<never>);
  }

  on<T>(handle: string, listener: (change: Change<T>) => void): void {
    this.socket?.on(handle, listener);
  }

  off<T>(handle: string, listener: (change: Change<T>) => void): void {
    this.socket?.off(handle, listener);
  }

  private async restoreSubscriptions(): Promise<void> {
    await Promise.all(
      [...this.subscriptions].map((subscription) =>
        subscription.run().catch(async (e: unknown) => {
          if (await subscription.followOwner(e)) return;
          // E.g. the permission is gone. Tried again on the next reconnect.
          subscription.failed(e);
        }),
      ),
    );
  }
}

/**
 * A subscription that lasts over reconnects, and misses nothing around its reads.
 *
 * It subscribes first and reads then, holding back changes during the read. It
 * knows the docs it reported, so a repeated change is no news and, after a
 * reconnect, the docs read tell what changed while disconnected.
 * @internal
 */
export class Subscription<T extends Doc> {
  private connection: Connection;
  private subscribeEvent: string;
  private unsubscribeEvent: string;
  private payload: unknown;
  private load: () => Promise<T[]>;
  private listener: SubscribeListener<T>;
  /** After a failed restore: moves this along if its owner moved */
  readonly followOwner: (e: unknown) => Promise<boolean>;

  private handle?: string;
  private known = new Map<string, T>();
  private heldBack: Change<T>[] | null = null;
  private loaded = false;
  /** Counts runs: an older one still going stops when it sees a newer one */
  private runs = 0;

  constructor(
    connection: Connection,
    subscribeEvent: string,
    unsubscribeEvent: string,
    payload: unknown,
    load: () => Promise<T[]>,
    listener: SubscribeListener<T>,
    followOwner: (e: unknown) => Promise<boolean> = async () => false,
  ) {
    this.connection = connection;
    this.subscribeEvent = subscribeEvent;
    this.unsubscribeEvent = unsubscribeEvent;
    this.payload = payload;
    this.load = load;
    this.listener = listener;
    this.followOwner = followOwner;
  }

  async start(): Promise<void> {
    const socketId = await this.connection.ready();
    await this.run();
    this.connection.add(this);
    // Reconnected meanwhile, before it was marked to be restored
    if (this.connection.socketId !== socketId) await this.run();
  }

  /** Subscribes and catches up with what the server has. */
  async run(): Promise<void> {
    const run = ++this.runs;
    this.detach();

    const { data: handle } = await this.connection.emit<{ data: string }>(
      this.subscribeEvent,
      this.payload,
    );
    if (run !== this.runs) return;

    this.handle = handle;
    this.heldBack = [];
    this.connection.on(handle, this.onChange);

    let docs: T[];
    try {
      docs = await this.load();
    } catch (e) {
      this.detach();
      throw e;
    }
    if (run !== this.runs) return;

    this.catchUp(docs);
    const heldBack = this.heldBack ?? [];
    this.heldBack = null;
    heldBack.forEach(this.apply);
  }

  /** Couldn't be restored: tells the listener, or the console if it doesn't listen */
  failed(error: unknown): void {
    if (this.listener.onError) {
      this.listener.onError(error);
      return;
    }
    console.error("Could not restore a subscription:", error);
  }

  /** Goes on at another server, reporting what changed meanwhile. */
  async moveTo(connection: Connection): Promise<void> {
    this.detach();
    this.connection.remove(this);
    this.connection = connection;
    connection.add(this);
    await this.run();
  }

  /** @returns The server's message */
  async close(): Promise<string> {
    this.runs++;
    this.connection.remove(this);
    const handle = this.handle;
    this.detach();
    if (handle === undefined || !this.connection.connected) {
      return "Unsubscribed";
    }
    const response = await this.connection.emit<BazaarMessage>(
      this.unsubscribeEvent,
      handle,
    );
    return response.message;
  }

  private detach(): void {
    if (this.handle !== undefined) {
      this.connection.off(this.handle, this.onChange);
    }
    this.handle = undefined;
    this.heldBack = null;
  }

  private catchUp(docs: T[]): void {
    if (!this.loaded) {
      this.loaded = true;
      for (const doc of docs) {
        this.known.set(doc.id, doc);
        this.listener.onInitial?.(doc);
      }
      return;
    }
    const ids = new Set(docs.map((doc) => doc.id));
    for (const [id, doc] of this.known) {
      if (!ids.has(id)) this.apply({ oldDoc: doc, newDoc: null });
    }
    for (const doc of docs) {
      this.apply({ oldDoc: null, newDoc: doc });
    }
  }

  private onChange = (change: Change<T>): void => {
    if (this.heldBack !== null) {
      this.heldBack.push(change);
      return;
    }
    this.apply(change);
  };

  private apply = ({ oldDoc, newDoc }: Change<T>): void => {
    const id = (newDoc ?? oldDoc)?.id;
    if (id === undefined) return;
    const known = this.known.get(id);

    if (newDoc === null) {
      if (known === undefined) return;
      this.known.delete(id);
      this.listener.onDelete?.(known);
      return;
    }
    this.known.set(id, newDoc);
    if (known === undefined) {
      this.listener.onAdd?.(newDoc);
    } else if (!deepEqual(known, newDoc)) {
      this.listener.onChange?.(known, newDoc);
    }
  };
}

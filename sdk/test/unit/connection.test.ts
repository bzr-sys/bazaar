import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { EventEmitter } from "node:events";
import { BazaarError, ErrorTypes } from "../../src/utils/index";

class FakeSocket extends EventEmitter {
  active = true;
  connected = false;
  id = "s1";
  connect = vi.fn();
  close = vi.fn();
  disconnect = vi.fn((): FakeSocket => this);
  ack: (cb: (err: Error | null, response?: unknown) => void) => void = (cb) =>
    cb(new Error("operation has timed out"));
  timeoutMs?: number;
  timeout(ms: number) {
    this.timeoutMs = ms;
    return {
      emit: (
        _event: string,
        _payload: unknown,
        cb: (err: Error | null, r?: unknown) => void,
      ) => this.ack(cb),
    };
  }
}

const sockets: FakeSocket[] = [];
vi.mock("socket.io-client", () => ({
  io: () => {
    const socket = new FakeSocket();
    sockets.push(socket);
    return socket;
  },
}));

const { Connection } = await import("../../src/api/connection");
const { BazaarApp } = await import("../../src/index");

function setup() {
  const onConnect = vi.fn(async () => {});
  const onConnectError = vi.fn(async () => {});
  const connection = new Connection(
    () => "http://x",
    onConnect,
    onConnectError,
  );
  connection.connect();
  return { connection, onConnect, onConnectError, socket: sockets.at(-1)! };
}

const connectError = (message: string, data?: unknown) =>
  Object.assign(new Error(message), { data });

describe("Connection", () => {
  beforeEach(() => {
    vi.useFakeTimers();
    localStorage.setItem("bazaar_token", "t");
  });
  afterEach(() => {
    vi.useRealTimers();
    localStorage.clear();
  });

  it("doesn't connect without a server", () => {
    const before = sockets.length;
    new Connection(
      () => null,
      async () => {},
      async () => {},
    ).connect();
    expect(sockets.length).toBe(before);
  });

  it("doesn't connect without a token", () => {
    localStorage.clear();
    const before = sockets.length;
    new Connection(
      () => "http://x",
      async () => {},
      async () => {},
    ).connect();
    expect(sockets.length).toBe(before);
  });

  it("a network failure isn't a refusal: the socket keeps trying", () => {
    const { socket, onConnectError } = setup();
    socket.emit("connect_error", connectError("xhr poll error"));
    expect(onConnectError).not.toHaveBeenCalled();
    expect(socket.connect).not.toHaveBeenCalled();
  });

  it("the server refusing the user is reported", () => {
    const { socket, onConnectError } = setup();
    socket.active = false;
    socket.emit(
      "connect_error",
      connectError("UnauthorizedRequestError: Unauthorized request"),
    );
    expect(onConnectError).toHaveBeenCalledExactlyOnceWith(
      "Unauthorized",
      undefined,
    );
  });

  it("an incomplete profile is reported", () => {
    const { socket, onConnectError } = setup();
    socket.active = false;
    socket.emit(
      "connect_error",
      connectError("Finish your profile", { type: 31 }),
    );
    expect(onConnectError).toHaveBeenCalledExactlyOnceWith(
      "Finish your profile",
      31,
    );
  });

  it("a failure on the server's side isn't a refusal: it tries again", () => {
    const { socket, onConnectError } = setup();
    socket.active = false;
    socket.emit(
      "connect_error",
      connectError("DB down", { type: ErrorTypes.Unspecified }),
    );
    expect(onConnectError).not.toHaveBeenCalled();
    expect(socket.connect).not.toHaveBeenCalled();
    vi.advanceTimersByTime(5000);
    expect(socket.connect).toHaveBeenCalledOnce();
  });

  it("restores subscriptions on a reconnect, not on the first connect", async () => {
    const { connection, socket, onConnect } = setup();
    const run = vi.fn(async () => {});
    connection.add({ run } as never);

    socket.emit("connect");
    await vi.waitFor(() => expect(onConnect).toHaveBeenCalledTimes(1));
    expect(run).not.toHaveBeenCalled();

    socket.emit("connect");
    await vi.waitFor(() => expect(onConnect).toHaveBeenCalledTimes(2));
    expect(run).toHaveBeenCalledOnce();
  });

  it("one subscription failing to restore doesn't stop the others", async () => {
    const { connection, socket, onConnect } = setup();
    const run = vi.fn(async () => {});
    const failed = vi.fn();
    const noPermission = new Error("No permission");
    connection.add({
      run: async () => {
        throw noPermission;
      },
      followOwner: async () => false,
      failed,
    } as never);
    connection.add({ run } as never);

    socket.emit("connect");
    socket.emit("connect");
    await vi.waitFor(() => expect(onConnect).toHaveBeenCalledTimes(2));
    expect(run).toHaveBeenCalledOnce();
    expect(failed).toHaveBeenCalledExactlyOnceWith(noPermission);
  });

  it("a subscription whose owner moved goes on there, which is no error", async () => {
    const { connection, socket, onConnect } = setup();
    const error = vi.spyOn(console, "error").mockImplementation(() => {});
    const followOwner = vi.fn(async () => true);
    const gone = new BazaarError(ErrorTypes.DatabaseDoesNotExist, "gone");
    const failed = vi.fn();
    connection.add({
      run: async () => {
        throw gone;
      },
      followOwner,
      failed,
    } as never);

    socket.emit("connect");
    socket.emit("connect");
    await vi.waitFor(() =>
      expect(followOwner).toHaveBeenCalledExactlyOnceWith(gone),
    );
    await vi.waitFor(() => expect(onConnect).toHaveBeenCalledTimes(2));
    expect(failed).not.toHaveBeenCalled();
    expect(error).not.toHaveBeenCalled();
    error.mockRestore();
  });

  it("a call no one answers fails instead of hanging", async () => {
    const { connection, socket } = setup();
    socket.connected = true;
    const error = await connection
      .emit("v1:x", { secret: "s3cret" })
      .catch((e: unknown) => e);
    expect(socket.timeoutMs).toBeGreaterThan(0);
    expect(error).toBeInstanceOf(BazaarError);
    expect((error as BazaarError).type).toBe(ErrorTypes.Unspecified);
    expect((error as Error).message).toContain("v1:x");
  });

  it("an error names the event but not the payload", async () => {
    const { connection, socket } = setup();
    socket.connected = true;
    socket.ack = (cb) => cb(null, { error: { type: 2, message: "No" } });
    const error = await connection
      .emit("v1:x", { secret: "s3cret" })
      .catch((e: unknown) => e);
    expect((error as BazaarError).type).toBe(2);
    expect((error as Error).message).toBe("No (event: v1:x)");
  });

  it("waiting for a connection gives up with the reason, leaving no listener", async () => {
    const { connection, socket } = setup();
    socket.emit("connect_error", connectError("xhr poll error"));
    const waiting = connection.ready().catch((e: unknown) => e);
    expect(socket.listenerCount("connect")).toBe(2);
    await vi.advanceTimersByTimeAsync(10_000);
    const error = (await waiting) as BazaarError;
    expect(error).toBeInstanceOf(BazaarError);
    expect(error.type).toBe(ErrorTypes.Offline);
    expect(error.message).toContain("xhr poll error");
    expect(socket.listenerCount("connect")).toBe(1);
  });

  it("waiting while the server refuses the user isn't offline", async () => {
    const { connection, socket } = setup();
    socket.active = false;
    socket.emit(
      "connect_error",
      connectError("UnauthorizedRequestError: Unauthorized request"),
    );
    const waiting = connection.ready().catch((e: unknown) => e);
    await vi.advanceTimersByTimeAsync(10_000);
    const error = (await waiting) as BazaarError;
    expect(error.type).toBe(ErrorTypes.Unspecified);
    expect(error.message).toContain("Unauthorized");
  });

  it("without a network a call doesn't wait for one", async () => {
    const { connection } = setup();
    vi.spyOn(navigator, "onLine", "get").mockReturnValue(false);
    // No timers advanced: it settles at once
    const error = (await connection
      .ready()
      .catch((e: unknown) => e)) as BazaarError;
    expect(error.type).toBe(ErrorTypes.Offline);
    expect(error.message).toBe("No network connection");
    vi.restoreAllMocks();
  });

  describe("waking up", () => {
    let visibility: DocumentVisibilityState;
    beforeEach(() => {
      visibility = "visible";
      vi.spyOn(document, "visibilityState", "get").mockImplementation(
        () => visibility,
      );
    });
    afterEach(() => vi.restoreAllMocks());

    it("back in front, a socket waiting to try again starts over now", () => {
      const { socket } = setup();
      document.dispatchEvent(new Event("visibilitychange"));
      expect(socket.disconnect).toHaveBeenCalledOnce();
      expect(socket.connect).toHaveBeenCalledOnce();
    });

    it("back online too", () => {
      const { socket } = setup();
      window.dispatchEvent(new Event("online"));
      expect(socket.connect).toHaveBeenCalledOnce();
    });

    it("leaves a connected socket, a refused one, and one in the background", () => {
      const { socket } = setup();
      socket.connected = true;
      window.dispatchEvent(new Event("online"));
      socket.connected = false;
      socket.active = false;
      window.dispatchEvent(new Event("online"));
      socket.active = true;
      visibility = "hidden";
      document.dispatchEvent(new Event("visibilitychange"));
      expect(socket.disconnect).not.toHaveBeenCalled();
      expect(socket.connect).not.toHaveBeenCalled();
    });

    it("a closed connection stays closed", () => {
      const { connection, socket } = setup();
      connection.close();
      window.dispatchEvent(new Event("online"));
      expect(socket.connect).not.toHaveBeenCalled();
    });
  });

  describe("an app the server refuses", () => {
    const apps: InstanceType<typeof BazaarApp>[] = [];
    const app = (options: { onApiConnectError?: () => Promise<void> } = {}) => {
      localStorage.setItem("bazaar_api_uri", "http://x");
      const bzr = new BazaarApp({
        appId: "a",
        loginRedirectUri: location.origin,
        ...options,
      });
      apps.push(bzr);
      const logOut = vi.spyOn(bzr, "logOut").mockImplementation(() => {});
      vi.spyOn(console, "error").mockImplementation(() => {});
      const socket = sockets.at(-1)!;
      socket.active = false;
      return { logOut, socket };
    };
    afterEach(() => vi.restoreAllMocks());

    it("logs out when the token is no good", async () => {
      const { logOut, socket } = app();
      socket.emit(
        "connect_error",
        connectError("Invalid token: unknown or expired"),
      );
      await vi.waitFor(() => expect(logOut).toHaveBeenCalledOnce());
    });

    it("stays logged in with an incomplete profile", async () => {
      const { logOut, socket } = app();
      socket.emit(
        "connect_error",
        connectError("Finish your profile", { type: 31 }),
      );
      await vi.advanceTimersByTimeAsync(0);
      expect(console.error).toHaveBeenCalled();
      expect(logOut).not.toHaveBeenCalled();
    });

    it("leaves it to the app's own callback", async () => {
      const onApiConnectError = vi.fn(async () => {});
      const { logOut, socket } = app({ onApiConnectError });
      socket.emit(
        "connect_error",
        connectError("Invalid token: unknown or expired"),
      );
      await vi.waitFor(() => expect(onApiConnectError).toHaveBeenCalledOnce());
      expect(logOut).not.toHaveBeenCalled();
    });

    it("tells the app's callback the error's type, however it was set", async () => {
      const fromOptions = vi.fn(async () => {});
      const fromMethod = vi.fn(async () => {});
      const { socket } = app({ onApiConnectError: fromOptions });
      const bzr = apps.at(-1)!;
      bzr.onApiConnectError(fromMethod);
      socket.emit(
        "connect_error",
        connectError("Finish your profile", { type: 31 }),
      );
      await vi.waitFor(() => expect(fromMethod).toHaveBeenCalledOnce());
      expect(fromOptions).not.toHaveBeenCalled();
      const [, message, error] = fromMethod.mock.calls[0]! as unknown as [
        unknown,
        string,
        BazaarError,
      ];
      expect(message).toBe("Finish your profile");
      expect(error).toBeInstanceOf(BazaarError);
      expect(error.type).toBe(ErrorTypes.ProfileIncomplete);
    });
  });

  it("losing the server is reported, closing on purpose isn't", async () => {
    const { connection, socket } = setup();
    const onDisconnect = vi.fn(async () => {});
    connection.onDisconnect = onDisconnect;

    socket.emit("disconnect", "transport close");
    await vi.waitFor(() => expect(onDisconnect).toHaveBeenCalledOnce());
    socket.emit("disconnect", "io client disconnect");
    await vi.advanceTimersByTimeAsync(0);
    expect(onDisconnect).toHaveBeenCalledOnce();
  });

  it("a call whose answer was lost with the server is offline", async () => {
    const { connection, socket } = setup();
    socket.connected = true;
    socket.ack = (cb) => {
      socket.connected = false;
      cb(new Error("operation has timed out"));
    };
    const error = (await connection
      .emit("v1:x", {})
      .catch((e: unknown) => e)) as BazaarError;
    expect(error.type).toBe(ErrorTypes.Offline);
  });

  it("a refusal over a limit says which and whose, and is reported before it throws", async () => {
    const { connection, socket } = setup();
    socket.connected = true;
    const limit = { name: "storage", whose: "app" };
    socket.ack = (cb) =>
      cb(null, { error: { type: ErrorTypes.NoSpace, message: "Full", limit } });
    const onLimitReached = vi.fn();
    connection.onLimitReached = onLimitReached;

    const error = (await connection
      .emit("v1:x", {})
      .catch((e: unknown) => e)) as BazaarError;
    expect(error.type).toBe(ErrorTypes.NoSpace);
    expect(error.limit).toEqual(limit);
    expect(onLimitReached).toHaveBeenCalledExactlyOnceWith(error, "v1:x");

    socket.ack = (cb) =>
      cb(null, { error: { type: ErrorTypes.NoPermission, message: "No" } });
    await connection.emit("v1:x", {}).catch(() => {});
    expect(onLimitReached).toHaveBeenCalledOnce();
  });

  it("releasing an owner's last context lets go of its DB on the server", () => {
    const { connection, socket } = setup();
    socket.connected = true;
    socket.ack = (cb) => cb(null, { message: "Released" });
    const emit = vi.spyOn(connection, "emit");

    connection.retainOwner("o1");
    connection.retainOwner("o1");
    connection.releaseOwner("o1");
    expect(emit).not.toHaveBeenCalled();
    connection.releaseOwner("o1");
    expect(emit).toHaveBeenCalledExactlyOnceWith("v1:releaseContext", {
      ownerId: "o1",
    });
  });

  it("a connection to another server closes with its last owner", () => {
    const onIdle = vi.fn();
    const connection = new Connection(
      () => "http://other",
      async () => {},
      async () => {},
      onIdle,
    );
    connection.connect();
    const socket = sockets.at(-1)!;

    connection.retainOwner("o1");
    connection.retainOwner("o2");
    connection.releaseOwner("o1");
    expect(socket.close).not.toHaveBeenCalled();
    connection.releaseOwner("o2");
    expect(socket.close).toHaveBeenCalledOnce();
    expect(onIdle).toHaveBeenCalledOnce();
  });
});

describe("an app's onLimitReached", () => {
  beforeEach(() => {
    localStorage.setItem("bazaar_token", "t");
    localStorage.setItem("bazaar_api_uri", "http://x");
  });
  afterEach(() => localStorage.clear());

  function app() {
    const onLimitReached = vi.fn(async () => {});
    const bzr = new BazaarApp({
      appId: "a",
      loginRedirectUri: "http://x",
      onLimitReached,
    });
    const socket = sockets.at(-1)!;
    socket.connected = true;
    const connection = (
      bzr as unknown as { connection: InstanceType<typeof Connection> }
    ).connection;
    const full = (cb: (err: Error | null, response?: unknown) => void) =>
      cb(null, {
        error: {
          type: ErrorTypes.NoSpace,
          message: "Full",
          limit: { name: "storage", whose: "yours" },
        },
      });
    const fine = (cb: (err: Error | null, response?: unknown) => void) =>
      cb(null, { ok: true });
    return { onLimitReached, socket, connection, full, fine };
  }

  it("runs once per limit, not per refused call", async () => {
    const { onLimitReached, socket, connection, full } = app();
    socket.ack = full;
    for (const event of ["v1:insert", "v1:insert", "v1:update"]) {
      await expect(connection.emit(event, {})).rejects.toThrow("Full");
    }
    await vi.waitFor(() => expect(onLimitReached).toHaveBeenCalledOnce());
  });

  it("runs again once a call the limit refused went through", async () => {
    const { onLimitReached, socket, connection, full, fine } = app();
    socket.ack = full;
    await connection.emit("v1:insert", {}).catch(() => {});
    await connection.emit("v1:update", {}).catch(() => {});
    // A call the limit didn't refuse says nothing about it
    socket.ack = fine;
    await connection.emit("v1:read", {});
    socket.ack = full;
    await connection.emit("v1:insert", {}).catch(() => {});
    await vi.waitFor(() => expect(onLimitReached).toHaveBeenCalledOnce());

    // Space freed: the update went through, so the next refusal is news
    socket.ack = fine;
    await connection.emit("v1:update", {});
    socket.ack = full;
    await connection.emit("v1:insert", {}).catch(() => {});
    await vi.waitFor(() => expect(onLimitReached).toHaveBeenCalledTimes(2));
  });
});

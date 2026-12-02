import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { EventEmitter } from "node:events";
import { BazaarError, ErrorTypes } from "../../src/utils/index";

class FakeSocket extends EventEmitter {
  active = true;
  connected = false;
  id = "s1";
  connect = vi.fn();
  close = vi.fn();
  ack: (cb: (err: Error | null, response?: unknown) => void) => void = (cb) =>
    cb(new Error("operation has timed out"));
  timeoutMs?: number;
  timeout(ms: number) {
    this.timeoutMs = ms;
    return {
      emit: (_event: string, _payload: unknown, cb: (err: Error | null, r?: unknown) => void) =>
        this.ack(cb),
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

function setup() {
  const onConnect = vi.fn(async () => {});
  const onConnectError = vi.fn(async () => {});
  const connection = new Connection(() => "http://x", onConnect, onConnectError);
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
    new Connection(() => null, async () => {}, async () => {}).connect();
    expect(sockets.length).toBe(before);
  });

  it("doesn't connect without a token", () => {
    localStorage.clear();
    const before = sockets.length;
    new Connection(() => "http://x", async () => {}, async () => {}).connect();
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
    socket.emit("connect_error", connectError("UnauthorizedRequestError: Unauthorized request"));
    expect(onConnectError).toHaveBeenCalledExactlyOnceWith("Unauthorized");
  });

  it("an incomplete profile is reported", () => {
    const { socket, onConnectError } = setup();
    socket.active = false;
    socket.emit("connect_error", connectError("Finish your profile", { type: 31 }));
    expect(onConnectError).toHaveBeenCalledExactlyOnceWith("Finish your profile");
  });

  it("a failure on the server's side isn't a refusal: it tries again", () => {
    const { socket, onConnectError } = setup();
    socket.active = false;
    socket.emit("connect_error", connectError("DB down", { type: ErrorTypes.Unspecified }));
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
    const error = vi.spyOn(console, "error").mockImplementation(() => {});
    const run = vi.fn(async () => {});
    connection.add({
      run: async () => { throw new Error("No permission"); },
      followOwner: async () => false,
    } as never);
    connection.add({ run } as never);

    socket.emit("connect");
    socket.emit("connect");
    await vi.waitFor(() => expect(onConnect).toHaveBeenCalledTimes(2));
    expect(run).toHaveBeenCalledOnce();
    expect(error).toHaveBeenCalled();
    error.mockRestore();
  });

  it("a subscription whose owner moved goes on there, which is no error", async () => {
    const { connection, socket, onConnect } = setup();
    const error = vi.spyOn(console, "error").mockImplementation(() => {});
    const followOwner = vi.fn(async () => true);
    const gone = new BazaarError(ErrorTypes.DatabaseDoesNotExist, "gone");
    connection.add({
      run: async () => { throw gone; },
      followOwner,
    } as never);

    socket.emit("connect");
    socket.emit("connect");
    await vi.waitFor(() => expect(followOwner).toHaveBeenCalledExactlyOnceWith(gone));
    await vi.waitFor(() => expect(onConnect).toHaveBeenCalledTimes(2));
    expect(error).not.toHaveBeenCalled();
    error.mockRestore();
  });

  it("a call no one answers fails instead of hanging", async () => {
    const { connection, socket } = setup();
    socket.connected = true;
    const error = await connection.emit("v1:x", { secret: "s3cret" }).catch((e: unknown) => e);
    expect(socket.timeoutMs).toBeGreaterThan(0);
    expect(error).toBeInstanceOf(BazaarError);
    expect((error as BazaarError).type).toBe(ErrorTypes.Unspecified);
    expect((error as Error).message).toContain("v1:x");
  });

  it("an error names the event but not the payload", async () => {
    const { connection, socket } = setup();
    socket.connected = true;
    socket.ack = (cb) => cb(null, { error: { type: 2, message: "No" } });
    const error = await connection.emit("v1:x", { secret: "s3cret" }).catch((e: unknown) => e);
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
    expect(error.message).toContain("xhr poll error");
    expect(socket.listenerCount("connect")).toBe(1);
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
    expect(emit).toHaveBeenCalledExactlyOnceWith("v1:releaseContext", { ownerId: "o1" });
  });

  it("a connection to another server closes with its last owner", () => {
    const onIdle = vi.fn();
    const connection = new Connection(() => "http://other", async () => {}, async () => {}, onIdle);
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

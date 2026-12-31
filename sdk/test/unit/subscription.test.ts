import { describe, it, expect, vi } from "vitest";
import { Subscription, type Connection } from "../../src/api/connection";

type Item = { id: string; v?: number };
type Change = { oldDoc: Item | null; newDoc: Item | null };

/** A connection that answers subscribes with handles and lets a test send changes */
function fakeConnection() {
  const listeners = new Map<string, (change: Change) => void>();
  let handles = 0;
  const connection = {
    connected: true,
    socketId: "s1",
    ready: async () => "s1",
    emit: vi.fn(async (event: string) =>
      event.includes("unsubscribe")
        ? { message: "Unsubscribed from it" }
        : { data: `h${++handles}` },
    ),
    on: (handle: string, l: (change: Change) => void) =>
      listeners.set(handle, l),
    off: (handle: string) => listeners.delete(handle),
    add: vi.fn(),
    remove: vi.fn(),
  };
  return {
    connection: connection as unknown as Connection,
    raw: connection,
    send: (change: Change) => [...listeners.values()].forEach((l) => l(change)),
    listeners,
  };
}

function listener() {
  return {
    onInitial: vi.fn(),
    onAdd: vi.fn(),
    onChange: vi.fn(),
    onDelete: vi.fn(),
  };
}

function subscription(
  connection: Connection,
  load: () => Promise<Item[]>,
  l: ReturnType<typeof listener>,
) {
  return new Subscription<Item>(
    connection,
    "v1:subscribe",
    "v1:unsubscribe",
    {},
    load,
    l,
  );
}

describe("Subscription", () => {
  it("reports what it read as initial", async () => {
    const { connection } = fakeConnection();
    const l = listener();
    await subscription(connection, async () => [{ id: "a" }], l).start();
    expect(l.onInitial).toHaveBeenCalledExactlyOnceWith({ id: "a" });
    expect(l.onAdd).not.toHaveBeenCalled();
  });

  it("subscribes before it reads, so a change during the read isn't lost", async () => {
    const { connection, send } = fakeConnection();
    const l = listener();
    let finishRead!: (docs: Item[]) => void;
    const started = subscription(
      connection,
      () => new Promise((resolve) => (finishRead = resolve)),
      l,
    ).start();
    await vi.waitFor(() => expect(finishRead).toBeDefined());

    // During the read: one the read misses, one it already has
    send({ oldDoc: null, newDoc: { id: "missed" } });
    send({ oldDoc: null, newDoc: { id: "read" } });
    expect(l.onAdd).not.toHaveBeenCalled();

    finishRead([{ id: "read" }]);
    await started;
    expect(l.onInitial).toHaveBeenCalledExactlyOnceWith({ id: "read" });
    expect(l.onAdd).toHaveBeenCalledExactlyOnceWith({ id: "missed" });
  });

  it("after a reconnect, reports what changed meanwhile", async () => {
    const { connection, send } = fakeConnection();
    const l = listener();
    let docs: Item[] = [
      { id: "same", v: 1 },
      { id: "changed", v: 1 },
      { id: "gone" },
    ];
    const sub = subscription(connection, async () => docs, l);
    await sub.start();
    l.onInitial.mockClear();

    docs = [{ id: "same", v: 1 }, { id: "changed", v: 2 }, { id: "new" }];
    await sub.run();

    expect(l.onInitial).not.toHaveBeenCalled();
    expect(l.onAdd).toHaveBeenCalledExactlyOnceWith({ id: "new" });
    expect(l.onChange).toHaveBeenCalledExactlyOnceWith(
      { id: "changed", v: 1 },
      { id: "changed", v: 2 },
    );
    expect(l.onDelete).toHaveBeenCalledExactlyOnceWith({ id: "gone" });

    send({ oldDoc: { id: "new" }, newDoc: { id: "new", v: 3 } });
    expect(l.onChange).toHaveBeenLastCalledWith(
      { id: "new" },
      { id: "new", v: 3 },
    );
  });

  it("listens on the new handle only after a reconnect", async () => {
    const { connection, listeners } = fakeConnection();
    const sub = subscription(connection, async () => [], listener());
    await sub.start();
    expect([...listeners.keys()]).toEqual(["h1"]);
    await sub.run();
    expect([...listeners.keys()]).toEqual(["h2"]);
  });

  it("ignores a repeated delete", async () => {
    const { connection, send } = fakeConnection();
    const l = listener();
    await subscription(connection, async () => [{ id: "a" }], l).start();
    send({ oldDoc: { id: "a" }, newDoc: null });
    send({ oldDoc: { id: "a" }, newDoc: null });
    expect(l.onDelete).toHaveBeenCalledOnce();
  });

  it("closing stops changes and tells the server", async () => {
    const { connection, raw, send } = fakeConnection();
    const l = listener();
    const sub = subscription(connection, async () => [], l);
    await sub.start();
    expect(await sub.close()).toBe("Unsubscribed from it");
    expect(raw.emit).toHaveBeenLastCalledWith("v1:unsubscribe", "h1");
    send({ oldDoc: null, newDoc: { id: "late" } });
    expect(l.onAdd).not.toHaveBeenCalled();
  });

  it("closing while disconnected doesn't wait for the server", async () => {
    const { connection, raw } = fakeConnection();
    const sub = subscription(connection, async () => [], listener());
    await sub.start();
    raw.connected = false;
    raw.emit.mockClear();
    await sub.close();
    expect(raw.emit).not.toHaveBeenCalled();
  });

  it("a failed read leaves no listener behind", async () => {
    const { connection, listeners } = fakeConnection();
    const sub = subscription(
      connection,
      async () => {
        throw new Error("No read");
      },
      listener(),
    );
    await expect(sub.start()).rejects.toThrow("No read");
    expect(listeners.size).toBe(0);
  });

  it("a failed restore goes to the listener's onError, else the console", async () => {
    const { connection } = fakeConnection();
    const onError = vi.fn();
    const gone = new Error("No permission");
    subscription(connection, async () => [], {
      ...listener(),
      onError,
    } as never).failed(gone);
    expect(onError).toHaveBeenCalledExactlyOnceWith(gone);

    const error = vi.spyOn(console, "error").mockImplementation(() => {});
    subscription(connection, async () => [], listener()).failed(gone);
    expect(error).toHaveBeenCalledWith(
      "Could not restore a subscription:",
      gone,
    );
    error.mockRestore();
  });
});

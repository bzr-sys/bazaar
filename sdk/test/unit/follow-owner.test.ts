import { describe, it, expect, vi } from "vitest";
import { API } from "../../src/api/raw";
import { BazaarError, ErrorTypes } from "../../src/utils/index";
import type { Connection } from "../../src/api/connection";

type Item = { id: string };
type Answer = (event: string) => unknown;

const noDb = () =>
  new BazaarError(
    ErrorTypes.DatabaseDoesNotExist,
    "Database `x` does not exist",
  );

/** A connection whose server answers with `answer` */
function fakeConnection(answer: Answer) {
  const listeners = new Map<string, (change: unknown) => void>();
  let handles = 0;
  return {
    connected: true,
    socketId: "s1",
    answer,
    ready: async () => "s1",
    emit: vi.fn(async function (this: { answer: Answer }, event: string) {
      if (event.includes("subscribe")) {
        const answered = this.answer(event);
        return answered ?? { data: `h${++handles}` };
      }
      return this.answer(event);
    }),
    on: (handle: string, l: (change: unknown) => void) =>
      listeners.set(handle, l),
    off: (handle: string) => listeners.delete(handle),
    send: (change: unknown) =>
      [...listeners.values()].forEach((l) => l(change)),
    add: vi.fn(),
    remove: vi.fn(),
    retainOwner: vi.fn(),
    releaseOwner: vi.fn(),
    uri: () => "http://x",
  };
}
type Fake = ReturnType<typeof fakeConnection>;

const gone: Answer = () => {
  throw noDb();
};
const holds =
  (docs: Item[]): Answer =>
  (event) =>
    event.endsWith("createContext")
      ? { message: "Context exists" }
      : event.endsWith("getAll")
        ? { data: docs }
        : event.includes("subscribe")
          ? undefined
          : { data: docs[0] ?? null };

function context(old: Fake, findOwner: () => Promise<Fake>) {
  return new API(
    { bazaarUri: "http://x", context: { ownerId: "ana" } },
    old as unknown as Connection,
    findOwner as unknown as () => Promise<Connection>,
  );
}

describe("a context whose owner's data moved to another server", () => {
  it("goes on there: the call answers, and later ones go straight there", async () => {
    const old = fakeConnection(gone);
    const there = fakeConnection(holds([{ id: "a" }]));
    const api = context(old, async () => there);

    expect(await api.collectionGetOne("notes", "a")).toEqual({
      data: { id: "a" },
    });
    expect(there.emit).toHaveBeenCalledWith("v1:createContext", {
      ownerId: "ana",
    });
    expect(there.retainOwner).toHaveBeenCalledExactlyOnceWith("ana");
    expect(old.releaseOwner).toHaveBeenCalledExactlyOnceWith("ana");

    old.emit.mockClear();
    await api.collectionGetOne("notes", "a");
    expect(old.emit).not.toHaveBeenCalled();
  });

  it("takes its subscriptions along, which report what changed meanwhile", async () => {
    const old = fakeConnection(holds([{ id: "a" }]));
    const there = fakeConnection(holds([{ id: "a" }, { id: "b" }]));
    const api = context(old, async () => there);
    const onAdd = vi.fn();
    await api.collectionSubscribeAll<Item>("notes", {}, { onAdd });
    old.answer = gone;

    await api.collectionGetOne("notes", "a");
    await vi.waitFor(() =>
      expect(onAdd).toHaveBeenCalledExactlyOnceWith({ id: "b" }),
    );
    expect(old.remove).toHaveBeenCalledOnce();
    expect(there.add).toHaveBeenCalledOnce();

    there.send({ oldDoc: null, newDoc: { id: "c" } });
    expect(onAdd).toHaveBeenLastCalledWith({ id: "c" });
  });

  it("a subscription started afterwards starts there", async () => {
    const old = fakeConnection(gone);
    const there = fakeConnection(holds([{ id: "a" }]));
    const api = context(old, async () => there);
    const onInitial = vi.fn();

    await api.collectionSubscribeAll<Item>("notes", {}, { onInitial });
    expect(onInitial).toHaveBeenCalledExactlyOnceWith({ id: "a" });
    expect(there.add).toHaveBeenCalledOnce();
  });

  it("looks once for calls failing together", async () => {
    const old = fakeConnection(gone);
    const there = fakeConnection(holds([{ id: "a" }]));
    const findOwner = vi.fn(async () => there);
    const api = context(old, findOwner);

    await Promise.all([
      api.collectionGetOne("n", "a"),
      api.collectionGetOne("n", "a"),
    ]);
    expect(findOwner).toHaveBeenCalledOnce();
    expect(there.retainOwner).toHaveBeenCalledOnce();
  });

  it("stays when the other server can't set it up, with the call's own error", async () => {
    const old = fakeConnection(gone);
    const there = fakeConnection(() => {
      throw new BazaarError(ErrorTypes.Unspecified, "No answer");
    });
    const api = context(old, async () => there);

    await expect(api.collectionGetOne("n", "a")).rejects.toThrow(
      "does not exist",
    );
    expect(there.releaseOwner).toHaveBeenCalledExactlyOnceWith("ana");
    expect(old.releaseOwner).not.toHaveBeenCalled();
    expect(api.connection).toBe(old);
  });
});

describe("a context whose owner didn't move", () => {
  it("answers with the call's own error, e.g. while the owner is moving", async () => {
    const old = fakeConnection(gone);
    const api = context(old, async () => old);

    await expect(api.collectionGetOne("n", "a")).rejects.toThrow(
      "does not exist",
    );
    expect(old.emit).toHaveBeenCalledOnce();
    expect(old.releaseOwner).not.toHaveBeenCalled();
  });

  it("doesn't look for other errors", async () => {
    const old = fakeConnection(() => {
      throw new BazaarError(ErrorTypes.NoPermission, "No permission");
    });
    const findOwner = vi.fn(async () => old);
    const api = context(old, findOwner);

    await expect(api.collectionGetOne("n", "a")).rejects.toThrow(
      "No permission",
    );
    expect(findOwner).not.toHaveBeenCalled();
  });
});

it("own data has no owner to follow", async () => {
  const old = fakeConnection(gone);
  const api = new API({ bazaarUri: "http://x" }, old as unknown as Connection);
  await expect(api.collectionGetOne("n", "a")).rejects.toThrow(
    "does not exist",
  );
  expect(old.emit).toHaveBeenCalledOnce();
});

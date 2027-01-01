import { describe, it, expect, beforeAll, vi, afterEach } from "vitest";
import { createElement, StrictMode, useState } from "react";
import { createRoot } from "react-dom/client";
import { act } from "react";
import {
  CollectionAPI,
  GranteeType,
  OrderByType,
  PermissionType,
  SendNotification,
  type Doc,
} from "../../src/index";
import { createBazaar } from "../../src/react/index";
import {
  createTestClient,
  uniqueCollectionName,
  type TestClient,
} from "./setup/test-client";

type Item = Doc & { rank: number; tag?: string };

(
  globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }
).IS_REACT_ACT_ENVIRONMENT = true;

async function until(check: () => boolean, timeout = 5000) {
  const end = Date.now() + timeout;
  while (!check()) {
    if (Date.now() > end) throw new Error("until: timed out");
    await act(() => new Promise((r) => setTimeout(r, 20)));
  }
}

/** Renders `useHook` in a component (in StrictMode), and keeps what it last returned */
function render<R>(useHook: () => R) {
  const seen: { current?: R; renders: number } = { renders: 0 };
  function Probe() {
    seen.current = useHook();
    seen.renders++;
    return null;
  }
  const root = createRoot(document.createElement("div"));
  act(() => root.render(createElement(StrictMode, null, createElement(Probe))));
  return { seen, unmount: () => act(() => root.unmount()) };
}

function countSubscriptions() {
  const counts = { open: 0, closed: 0 };
  const real = CollectionAPI.prototype.subscribeAll;
  vi.spyOn(CollectionAPI.prototype, "subscribeAll").mockImplementation(
    async function (
      this: CollectionAPI,
      ...args: Parameters<CollectionAPI["subscribeAll"]>
    ) {
      const unsub = await real.apply(this, args);
      counts.open++;
      return async () => {
        counts.closed++;
        return unsub();
      };
    },
  );
  return counts;
}

const ranks = (docs: readonly Item[] | undefined) =>
  (docs ?? []).map((d) => d.rank);

describe("React hooks", () => {
  let a: TestClient;
  let b: TestClient;

  beforeAll(async () => {
    a = await createTestClient({ name: "Owner A" });
    localStorage.clear();
    b = await createTestClient({ name: "Grantee B" });
  }, 30000);

  afterEach(() => {
    vi.restoreAllMocks();
  });

  it("useCollection keeps docs sorted, subscribes once in StrictMode, unsubscribes on unmount", async () => {
    const counts = countSubscriptions();
    const name = uniqueCollectionName("react_sorted");
    const col = a.bzr.collection<Item>(name);
    for (const rank of [2, 3, 1]) await col.insertOne({ rank });

    const { useCollection } = createBazaar(a.bzr);
    // A filter and options written inline: a new object every render
    const { seen, unmount } = render(() =>
      useCollection<Item>(name, {}, { orderBy: { rank: OrderByType.ASC } }),
    );
    await until(() => seen.current?.loading === false);
    expect(ranks(seen.current?.docs)).toEqual([1, 2, 3]);

    await act(async () => void (await seen.current!.insert({ rank: 0 })));
    await until(() => seen.current!.docs.length === 4);
    expect(ranks(seen.current?.docs)).toEqual([0, 1, 2, 3]);
    expect(counts.open).toBe(1);

    unmount();
    await until(() => counts.closed === 1);
  });

  it("useCollection follows a changed filter", async () => {
    const name = uniqueCollectionName("react_filter");
    const col = a.bzr.collection<Item>(name);
    await col.insertOne({ rank: 1, tag: "x" });
    await col.insertOne({ rank: 2, tag: "y" });
    const { useCollection } = createBazaar(a.bzr);
    let setTag!: (t: string) => void;
    const { seen, unmount } = render(() => {
      const [tag, set] = useState("x");
      setTag = set;
      return useCollection<Item>(name, { tag });
    });
    await until(() => ranks(seen.current?.docs).join() === "1");
    act(() => setTag("y"));
    await until(() => ranks(seen.current?.docs).join() === "2");
    unmount();
  });

  it("useShared merges what's shared, with owner and types", async () => {
    const name = uniqueCollectionName("react_shared");
    const col = a.bzr.collection<Item>(name);
    await col.insertOne({ rank: 1, tag: "red" });
    await col.insertOne({ rank: 2, tag: "blue" });
    await a.bzr.permissions.create(
      {
        collectionName: name,
        granteeType: GranteeType.USER,
        granteeId: b.userId,
        types: [PermissionType.READ],
        filter: { tag: "blue" },
      },
      { createNotification: false, sendMessage: SendNotification.NEVER },
    );
    const { useShared } = createBazaar(b.bzr);
    const { seen, unmount } = render(() => useShared<Item>(name));
    await until(() => seen.current?.loading === false);
    expect(
      seen.current!.docs.map((s) => [s.ownerId, s.doc.rank, s.types]),
    ).toEqual([[a.userId, 2, [PermissionType.READ]]]);
    unmount();
  });
});

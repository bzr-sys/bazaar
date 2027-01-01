import { describe, it, expect, beforeAll, vi, afterEach } from "vitest";
import { effectScope, ref, nextTick } from "vue";
import {
  BazaarContext,
  CollectionAPI,
  ErrorTypes,
  GranteeType,
  OrderByType,
  PermissionType,
  SendNotification,
  type Doc,
} from "../../src/index";
import { createBazaar } from "../../src/vue/index";
import {
  createTestClient,
  uniqueCollectionName,
  type TestClient,
} from "./setup/test-client";

type Item = Doc & { rank: number; tag?: string };

/** Waits until `check` holds */
async function until(check: () => boolean, timeout = 5000) {
  const end = Date.now() + timeout;
  while (!check()) {
    if (Date.now() > end) throw new Error("until: timed out");
    await new Promise((r) => setTimeout(r, 20));
  }
}

/** Runs `f` in an effect scope, as a component's setup does */
function inScope<R>(f: () => R) {
  const scope = effectScope();
  const result = scope.run(f)!;
  return { result, stop: () => scope.stop() };
}

/** Counts the subscriptions opened and closed through CollectionAPI */
function countSubscriptions() {
  const counts = { open: 0, closed: 0 };
  for (const method of ["subscribeAll", "subscribeOne"] as const) {
    const real = CollectionAPI.prototype[method];
    vi.spyOn(CollectionAPI.prototype, method).mockImplementation(
      async function (this: CollectionAPI, ...args: never[]) {
        const unsub = await (
          real as (...a: never[]) => Promise<() => Promise<string>>
        ).apply(this, args);
        counts.open++;
        return async () => {
          counts.closed++;
          return unsub();
        };
      },
    );
  }
  return counts;
}

const ranks = (docs: readonly Item[]) => docs.map((d) => d.rank);

describe("Vue composables", () => {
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

  it("useCollection keeps docs sorted by orderBy through adds, moves and deletes", async () => {
    const name = uniqueCollectionName("vue_sorted");
    const col = a.bzr.collection<Item>(name);
    for (const rank of [3, 1, 2]) await col.insertOne({ rank });

    const { useCollection } = createBazaar(a.bzr);
    const { result: list, stop } = inScope(() =>
      useCollection<Item>(name, {}, { orderBy: { rank: OrderByType.DESC } }),
    );
    expect(list.loading.value).toBe(true);
    await until(() => !list.loading.value);
    expect(ranks(list.docs.value)).toEqual([3, 2, 1]);

    await list.insert({ rank: 5 });
    await until(() => list.docs.value.length === 4);
    expect(ranks(list.docs.value)).toEqual([5, 3, 2, 1]);

    const one = list.docs.value.find((d) => d.rank === 1)!;
    await list.update(one.id, { rank: 4 });
    await until(() => list.docs.value[1]?.rank === 4);
    expect(ranks(list.docs.value)).toEqual([5, 4, 3, 2]);

    await list.remove(list.docs.value[0]!.id);
    await until(() => list.docs.value.length === 3);
    expect(ranks(list.docs.value)).toEqual([4, 3, 2]);
    expect(list.error.value).toBeNull();
    stop();
  });

  it("useCollection unsubscribes when its scope ends", async () => {
    const counts = countSubscriptions();
    const name = uniqueCollectionName("vue_dispose");
    const { useCollection } = createBazaar(a.bzr);
    const { result: list, stop } = inScope(() => useCollection<Item>(name));
    await until(() => !list.loading.value);
    expect(counts).toEqual({ open: 1, closed: 0 });

    stop();
    await until(() => counts.closed === 1);
    await a.bzr.collection<Item>(name).insertOne({ rank: 1 });
    await new Promise((r) => setTimeout(r, 300));
    expect(list.docs.value).toEqual([]);
  });

  it("useCollection follows a filter ref, on a new subscription", async () => {
    const counts = countSubscriptions();
    const name = uniqueCollectionName("vue_filter");
    const col = a.bzr.collection<Item>(name);
    await col.insertOne({ rank: 1, tag: "x" });
    await col.insertOne({ rank: 2, tag: "y" });

    const tag = ref("x");
    const { useCollection } = createBazaar(a.bzr);
    const { result: list, stop } = inScope(() =>
      useCollection<Item>(name, () => ({ tag: tag.value })),
    );
    await until(() => !list.loading.value);
    expect(ranks(list.docs.value)).toEqual([1]);

    tag.value = "y";
    await nextTick();
    await until(() => list.docs.value[0]?.rank === 2);
    expect(ranks(list.docs.value)).toEqual([2]);
    await until(() => counts.closed === 1);
    expect(counts.open).toBe(2);
    stop();
  });

  it("useDoc follows one doc, and its deletion", async () => {
    const name = uniqueCollectionName("vue_doc");
    const col = a.bzr.collection<Item>(name);
    const id = await col.insertOne({ rank: 1 });
    const { useDoc } = createBazaar(a.bzr);
    const { result: one, stop } = inScope(() => useDoc<Item>(name, id));
    await until(() => !one.loading.value);
    expect(one.doc.value?.rank).toBe(1);

    await one.update({ rank: 2 });
    await until(() => one.doc.value?.rank === 2);
    await one.remove();
    await until(() => one.doc.value === null);
    stop();
  });

  it("useShared merges what's shared, tagged with owner and types, and follows unsharing", async () => {
    const closed = vi.spyOn(BazaarContext.prototype, "close");
    const name = uniqueCollectionName("vue_shared");
    const col = a.bzr.collection<Item>(name);
    await col.insertOne({ rank: 1, tag: "red" });
    await col.insertOne({ rank: 2, tag: "blue" });
    await col.insertOne({ rank: 3, tag: "green" });
    const share = (tag: string, types: PermissionType[]) =>
      a.bzr.permissions.create(
        {
          collectionName: name,
          granteeType: GranteeType.USER,
          granteeId: b.userId,
          types,
          filter: { tag },
        },
        { createNotification: false, sendMessage: SendNotification.NEVER },
      );
    const red = await share("red", [PermissionType.READ]);

    const { useShared } = createBazaar(b.bzr);
    const { result: shared, stop } = inScope(() =>
      useShared<Item>(name, { orderBy: { rank: OrderByType.ASC } }),
    );
    await until(() => !shared.loading.value);
    expect(
      shared.docs.value.map((s) => [s.ownerId, s.doc.rank, s.types]),
    ).toEqual([[a.userId, 1, [PermissionType.READ]]]);

    // Shared later: comes in by itself
    const blue = await share("blue", [
      PermissionType.READ,
      PermissionType.UPDATE,
    ]);
    await until(() => shared.docs.value.length === 2);
    expect(shared.docs.value.map((s) => [s.doc.rank, s.types])).toEqual([
      [1, [PermissionType.READ]],
      [2, [PermissionType.READ, PermissionType.UPDATE]],
    ]);

    // Writes go to the owner's database
    const blueDoc = shared.docs.value[1]!;
    await shared.writesFor(blueDoc.ownerId).update(blueDoc.doc.id, { rank: 0 });
    await until(() => shared.docs.value[0]?.doc.rank === 0);

    // Unshared: gone, and the context with the owner's last grant
    await a.bzr.permissions.delete(blue.id);
    await until(() => shared.docs.value.length === 1);
    expect(closed).not.toHaveBeenCalled();
    await a.bzr.permissions.delete(red.id);
    await until(() => shared.docs.value.length === 0);
    await until(() => closed.mock.calls.length === 1);
    stop();
  });
  it("update and remove show at once, in every live list holding the doc", async () => {
    const name = uniqueCollectionName("vue_optimistic");
    const col = a.bzr.collection<Item>(name);
    const id = await col.insertOne({ rank: 1 });
    await col.insertOne({ rank: 2 });
    const { useCollection, useDoc } = createBazaar(a.bzr);
    const { result, stop } = inScope(() => ({
      list: useCollection<Item>(
        name,
        {},
        { orderBy: { rank: OrderByType.ASC } },
      ),
      other: useCollection<Item>(name),
      one: useDoc<Item>(name, id),
    }));
    await until(
      () =>
        !result.list.loading.value &&
        !result.other.loading.value &&
        !result.one.loading.value,
    );

    // Before the server answers
    const updated = result.list.update(id, { rank: 3 });
    expect(ranks(result.list.docs.value)).toEqual([2, 3]);
    expect(result.other.docs.value.find((d) => d.id === id)?.rank).toBe(3);
    expect(result.one.doc.value?.rank).toBe(3);
    await updated;

    const removed = result.one.remove();
    expect(ranks(result.list.docs.value)).toEqual([2]);
    expect(result.one.doc.value).toBeNull();
    await removed;
    // The server's own report changes nothing more
    await new Promise((r) => setTimeout(r, 300));
    expect(ranks(result.list.docs.value)).toEqual([2]);
    expect(await col.getOne(id)).toBeNull();
    stop();
  });

  it("a refused update is undone, and throws the server's refusal", async () => {
    const name = uniqueCollectionName("vue_refused");
    const col = a.bzr.collection<Item>(name);
    await col.insertOne({ rank: 1, tag: "red" });
    await a.bzr.permissions.create(
      {
        collectionName: name,
        granteeType: GranteeType.USER,
        granteeId: b.userId,
        types: [PermissionType.READ],
      },
      { createNotification: false, sendMessage: SendNotification.NEVER },
    );
    const { useShared } = createBazaar(b.bzr);
    const { result: shared, stop } = inScope(() => useShared<Item>(name));
    await until(() => shared.docs.value.length === 1);
    const entry = shared.docs.value[0]!;

    const refused = shared
      .writesFor(entry.ownerId)
      .update(entry.doc.id, { rank: 9 });
    expect(shared.docs.value[0]?.doc.rank).toBe(9);
    await expect(refused).rejects.toMatchObject({
      type: ErrorTypes.NoPermission,
    });
    expect(shared.docs.value[0]?.doc.rank).toBe(1);

    const refusedRemove = shared.writesFor(entry.ownerId).remove(entry.doc.id);
    expect(shared.docs.value).toEqual([]);
    await expect(refusedRemove).rejects.toMatchObject({
      type: ErrorTypes.NoPermission,
    });
    expect(shared.docs.value.map((s) => s.doc.rank)).toEqual([1]);
    stop();
  });
});

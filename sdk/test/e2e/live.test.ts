/**
 * What the user may see follows their purchases and orgs live: no reload,
 * no polling.
 */
import { describe, it, expect, beforeAll } from "vitest";
import {
  BazaarError,
  ErrorTypes,
  GranteeType,
  PermissionType,
  SendNotification,
  type Doc,
  type Org,
  type Purchase,
} from "../../src/index";
import {
  createTestClient,
  uniqueCollectionName,
  uniqueHandle,
  type TestClient,
} from "./setup/test-client";
import { APP_ID, BAZAAR_URI, ROWS_PATH } from "./setup/constants";

interface Post extends Doc {
  productId: string;
}

/** Calls of a listener, by kind */
function record<T>() {
  const calls: { kind: string; id: string }[] = [];
  const errors: unknown[] = [];
  const on = (kind: string) => (doc: T) =>
    calls.push({ kind, id: (doc as { id: string }).id });
  return {
    calls,
    errors,
    listener: {
      onInitial: on("initial"),
      onAdd: on("add"),
      onChange: (_old: T, doc: T) => on("change")(doc),
      onDelete: on("delete"),
      onError: (e: unknown) => errors.push(e),
    },
  };
}

async function until(check: () => boolean, what: string) {
  for (let waited = 0; waited < 5000; waited += 50) {
    if (check()) return;
    await new Promise((r) => setTimeout(r, 50));
  }
  throw new Error(`Timed out waiting for ${what}`);
}

/** Writes a row as a deployment with payments would */
async function write(store: string, row: Record<string, unknown>) {
  const res = await fetch(`${BAZAAR_URI}${ROWS_PATH}/${store}`, {
    method: "POST",
    body: JSON.stringify(row),
  });
  expect(res.status).toBe(200);
}
const purchase = (p: Partial<Purchase> & { id: string }) =>
  write("purchases", p);

async function rest(client: TestClient, method: string, path: string, body = {}) {
  const res = await fetch(`${BAZAAR_URI}/api/v1${path}`, {
    method,
    headers: {
      "Content-Type": "application/json",
      Authorization: `Bearer ${client.auth.jwtToken}`,
    },
    body: JSON.stringify(body),
  });
  const answer = await res.json();
  expect({ path, status: res.status, answer }).toEqual({ path, status: 200, answer });
  return answer;
}

describe("Live access", () => {
  let creator: TestClient;
  let fan: TestClient;

  beforeAll(async () => {
    creator = await createTestClient({ name: "Creator" });
    localStorage.clear();
    fan = await createTestClient({ name: "Fan" });
  }, 30000);

  it("docs gated by $purchases appear on purchase and go when it ends", async () => {
    const name = uniqueCollectionName("posts");
    const productId = `prod-${name}`;
    await creator.bzr.collections.create(name);
    const posts = creator.bzr.collection<Post>(name);
    const gated = await posts.insertOne({ productId });
    await posts.insertOne({ productId: "prod-other" });
    await creator.bzr.permissions.create(
      {
        collectionName: name,
        granteeType: GranteeType.ANY,
        types: [PermissionType.READ],
        filter: { productId: { $in: "$purchases" } },
      },
      { createNotification: false, sendMessage: SendNotification.NEVER },
    );

    const ctx = await fan.bzr.createContext({ ownerId: creator.userId });
    const seen = record<Post>();
    const stop = await ctx
      .collection<Post>(name)
      .subscribeAll({}, seen.listener);
    expect(seen.calls).toEqual([]);

    const purchaseId = `purchase-${name}`;
    await purchase({
      id: purchaseId,
      productId,
      buyerId: fan.userId,
      appId: APP_ID,
      type: "subscription",
      status: "active",
    });
    await until(() => seen.calls.length > 0, "the gated doc");
    expect(seen.calls).toEqual([{ kind: "add", id: gated }]);

    await purchase({ id: purchaseId, buyerId: fan.userId, status: "canceled" });
    await until(() => seen.calls.length > 1, "the doc to go");
    expect(seen.calls[1]).toEqual({ kind: "delete", id: gated });
    expect(seen.errors).toEqual([]);
    await stop();
  });

  it("market.purchases.subscribe reports new and changed purchases", async () => {
    const seen = record<Purchase>();
    const stop = await fan.bzr.market.purchases.subscribe(seen.listener);
    const before = seen.calls.length;

    // A purchase lists with its product
    const productId = `prod-${Date.now()}`;
    await write("products", {
      id: productId,
      sellerId: creator.userId,
      appId: APP_ID,
      name: "Tier",
      costInCents: 500,
      currency: "usd",
      repeatInterval: "month",
      description: "",
      group: "tiers",
      active: true,
    });
    const id = `purchase-${Date.now()}`;
    await purchase({
      id,
      productId,
      buyerId: fan.userId,
      appId: APP_ID,
      type: "subscription",
      status: "active",
    });
    await until(() => seen.calls.length > before, "the purchase");
    expect(seen.calls.slice(before)).toEqual([{ kind: "add", id }]);

    await purchase({ id, buyerId: fan.userId, canceled: true });
    await until(() => seen.calls.length > before + 1, "the cancel");
    expect(seen.calls.slice(before + 1)).toEqual([{ kind: "change", id }]);
    expect(seen.errors).toEqual([]);
    await stop();
  });

  it("orgs.subscribe: joining, a change and leaving", async () => {
    const handle = uniqueHandle("org");
    const { id: orgId } = await rest(creator, "POST", "/organizations", {
      handle,
      name: "Live Org",
    });
    const seen = record<Org>();
    const stop = await fan.bzr.orgs.subscribe(seen.listener);
    expect(seen.calls).toEqual([]);

    await rest(fan, "PUT", `/teams/${orgId}/requestMembership`);
    await rest(creator, "PUT", `/teams/${orgId}/acceptRequest`, {
      userId: fan.userId,
    });
    await until(() => seen.calls.length > 0, "joining");
    expect(seen.calls).toEqual([{ kind: "add", id: orgId }]);

    // Made an admin: the org as they see it changes
    await rest(creator, "PUT", `/organizations/${orgId}/addAdmin`, {
      userId: fan.userId,
    });
    await until(() => seen.calls.length > 1, "the change");
    expect(seen.calls[1]).toEqual({ kind: "change", id: orgId });

    await rest(creator, "PUT", `/organizations/${orgId}/removeAdmin`, {
      userId: fan.userId,
    });
    await rest(fan, "PUT", `/teams/${orgId}/leaveMembership`);
    await until(
      () => seen.calls.some((c) => c.kind === "delete"),
      "leaving",
    );
    expect(seen.calls.at(-1)).toEqual({ kind: "delete", id: orgId });
    expect(seen.errors).toEqual([]);
    await stop();
  });

  it("a subscription whose last grant goes ends with NoPermission", async () => {
    const name = uniqueCollectionName("shared");
    await creator.bzr.collections.create(name);
    const docId = await creator.bzr.collection<Doc>(name).insertOne({});
    const { id: permissionId } = await creator.bzr.permissions.create(
      {
        collectionName: name,
        granteeType: GranteeType.USER,
        granteeId: fan.userId,
        types: [PermissionType.READ],
      },
      { createNotification: false, sendMessage: SendNotification.NEVER },
    );
    const ctx = await fan.bzr.createContext({ ownerId: creator.userId });
    const seen = record<Doc>();
    await ctx.collection<Doc>(name).subscribeAll({}, seen.listener);
    expect(seen.calls).toEqual([{ kind: "initial", id: docId }]);

    await creator.bzr.permissions.delete(permissionId);
    await until(() => seen.errors.length > 0, "the end");
    expect(seen.calls[1]).toEqual({ kind: "delete", id: docId });
    expect(seen.errors[0]).toBeInstanceOf(BazaarError);
    expect((seen.errors[0] as BazaarError).type).toBe(ErrorTypes.NoPermission);
  });
});

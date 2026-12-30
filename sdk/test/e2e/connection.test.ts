import { describe, it, expect, beforeAll, vi } from "vitest";
import {
  arrayMirrorSubscribeListener,
  BazaarApp,
  ErrorTypes,
  GranteeType,
  PermissionType,
  type BazaarContext,
  type Doc,
} from "../../src/index";
import {
  createTestClient,
  uniqueCollectionName,
  type TestClient,
} from "./setup/test-client";
import { APP_ID, BAZAAR_URI, LOGIN_REDIRECT_URI } from "./setup/constants";

interface Note extends Doc {
  title: string;
}

const socketOf = (app: BazaarApp | BazaarContext) =>
  (
    app as unknown as {
      connection: {
        socket: {
          io: { engine: { close: () => void } };
          connected: boolean;
          once: (e: string, f: () => void) => void;
        };
      };
    }
  ).connection.socket;

/** Drops the transport as a network failure would. Resolves once it's down. */
async function dropConnection(app: BazaarApp) {
  const socket = socketOf(app);
  await new Promise<void>((resolve) => {
    socket.once("disconnect", resolve);
    socket.io.engine.close();
  });
}

const connected = (app: BazaarApp) =>
  new Promise<void>((resolve) => socketOf(app).once("connect", resolve));

function appWithToken(
  token: string,
  options: Partial<ConstructorParameters<typeof BazaarApp>[0]> = {},
) {
  localStorage.setItem("bazaar_token", token);
  localStorage.setItem("bazaar_api_uri", BAZAAR_URI);
  return new BazaarApp({
    appId: APP_ID,
    bazaarUri: BAZAAR_URI,
    loginRedirectUri: LOGIN_REDIRECT_URI,
    ...options,
  });
}

describe("Connection", () => {
  let client: TestClient;

  beforeAll(async () => {
    client = await createTestClient();
  }, 15000);

  it("subscriptions catch up and go on after a reconnect", async () => {
    const name = uniqueCollectionName("reconnect");
    const writer = appWithToken(client.auth.accessToken).collection<Note>(name);
    const reader = appWithToken(client.auth.accessToken);
    const col = reader.collection<Note>(name);
    const keep = await writer.insertOne({ title: "keep" });
    const change = await writer.insertOne({ title: "before" });
    const remove = await writer.insertOne({ title: "remove" });

    const notes: Note[] = [];
    const onAdd = vi.fn();
    await col.subscribeAll({}, arrayMirrorSubscribeListener(notes, { onAdd }));
    expect(notes).toHaveLength(3);

    await dropConnection(reader);
    await writer.updateOne(change, { title: "after" });
    await writer.deleteOne(remove);
    const added = await writer.insertOne({ title: "added" });
    expect(notes).toHaveLength(3);

    await vi.waitFor(() => expect(notes).toHaveLength(3 - 1 + 1), {
      timeout: 8000,
    });
    await vi.waitFor(
      () =>
        expect(Object.fromEntries(notes.map((n) => [n.id, n.title]))).toEqual({
          [keep]: "keep",
          [change]: "after",
          [added]: "added",
        }),
      { timeout: 8000 },
    );
    expect(onAdd).toHaveBeenCalledOnce();

    const live = await writer.insertOne({ title: "live" });
    await vi.waitFor(() => expect(notes.map((n) => n.id)).toContain(live));
    expect(notes.filter((n) => n.id === live)).toHaveLength(1);
  }, 20000);

  it("a subscription on a context comes back too", async () => {
    const owner = await createTestClient();
    const name = uniqueCollectionName("reconnect_ctx");
    const col = owner.bzr.collection<Note>(name, {
      onCreate: async () => {
        await owner.bzr.permissions.create({
          collectionName: name,
          granteeType: GranteeType.ANY,
          types: [PermissionType.READ],
        });
      },
    });
    await col.insertOne({ title: "first" });

    const reader = appWithToken(client.auth.accessToken);
    const ctx = await reader.createContext({ ownerId: owner.userId });
    const notes: Note[] = [];
    await ctx
      .collection<Note>(name)
      .subscribeAll({}, arrayMirrorSubscribeListener(notes));
    expect(notes).toHaveLength(1);

    await dropConnection(reader);
    await col.insertOne({ title: "second" });
    await vi.waitFor(() => expect(notes).toHaveLength(2), { timeout: 8000 });
  }, 20000);

  it("onApiConnect fires on a reconnect, and the app can still call", async () => {
    let connects = 0;
    const app = appWithToken(client.auth.accessToken, {
      onApiConnect: async () => {
        connects++;
      },
    });
    await vi.waitFor(() => expect(connects).toBe(1));
    await dropConnection(app);
    await vi.waitFor(() => expect(connects).toBe(2), { timeout: 8000 });
    expect(await app.collections.list()).toBeInstanceOf(Array);
  }, 20000);

  it("the app sees the connection go and come back", async () => {
    const onApiDisconnect = vi.fn(async () => {});
    const app = appWithToken(client.auth.accessToken, { onApiDisconnect });
    await connected(app);
    expect(app.isConnected()).toBe(true);

    await dropConnection(app);
    expect(app.isConnected()).toBe(false);
    await vi.waitFor(() => expect(onApiDisconnect).toHaveBeenCalledOnce());
    await connected(app);
    expect(app.isConnected()).toBe(true);
    expect(onApiDisconnect).toHaveBeenCalledOnce();
  }, 20000);

  it("a subscription that can't come back tells its listener", async () => {
    const owner = await createTestClient();
    const name = uniqueCollectionName("reconnect_gone");
    const col = owner.bzr.collection<Note>(name, {
      onCreate: async () => {
        await owner.bzr.permissions.create({
          collectionName: name,
          granteeType: GranteeType.ANY,
          types: [PermissionType.READ],
        });
      },
    });
    await col.insertOne({ title: "first" });

    const reader = appWithToken(client.auth.accessToken);
    const ctx = await reader.createContext({ ownerId: owner.userId });
    const onError = vi.fn();
    await ctx.collection<Note>(name).subscribeAll({}, { onError });

    await dropConnection(reader);
    for (const permission of await owner.bzr.permissions.list({
      collectionName: name,
    })) {
      await owner.bzr.permissions.delete(permission.id);
    }
    await vi.waitFor(() => expect(onError).toHaveBeenCalledOnce(), {
      timeout: 8000,
    });
    expect(onError.mock.calls[0]![0]).toMatchObject({
      type: ErrorTypes.NoPermission,
    });
  }, 20000);

  it("a call while reconnecting waits for the connection", async () => {
    const app = appWithToken(client.auth.accessToken);
    await connected(app);
    await dropConnection(app);
    expect(await app.collections.list()).toBeInstanceOf(Array);
  }, 20000);

  it("a server that can't be reached doesn't count as a connect error", async () => {
    const onApiConnectError = vi.fn(async () => {});
    localStorage.setItem("bazaar_token", client.auth.accessToken);
    localStorage.setItem("bazaar_api_uri", "http://127.0.0.1:1");
    const app = new BazaarApp({
      appId: APP_ID,
      bazaarUri: "http://127.0.0.1:1",
      loginRedirectUri: LOGIN_REDIRECT_URI,
      onApiConnectError,
    });
    // A call gives up after 10 seconds, as offline
    await expect(app.collections.list()).rejects.toMatchObject({
      type: ErrorTypes.Offline,
    });
    expect(onApiConnectError).not.toHaveBeenCalled();
    expect(app.isLoggedIn()).toBe(true);
    expect(app.isConnected()).toBe(false);
    (
      app as unknown as { connection: { close: () => void } }
    ).connection.close();
  });

  it("an invalid token counts as a connect error", async () => {
    const onApiConnectError = vi.fn(async () => {});
    appWithToken("not-a-token", { onApiConnectError });
    await vi.waitFor(() => expect(onApiConnectError).toHaveBeenCalledOnce());
    expect(onApiConnectError.mock.calls[0]![1]).toMatch(/token/i);
  });
});

describe("Contexts", () => {
  let owner: TestClient;
  let other: TestClient;
  let name: string;

  beforeAll(async () => {
    owner = await createTestClient();
    other = await createTestClient();
    name = uniqueCollectionName("ctx");
    await owner.bzr
      .collection<Note>(name, {
        onCreate: async () => {
          await owner.bzr.permissions.create({
            collectionName: name,
            granteeType: GranteeType.ANY,
            types: [PermissionType.READ],
          });
        },
      })
      .insertOne({ title: "hello" });
  }, 15000);

  it("share the app's socket, and don't fire its onApiConnect", async () => {
    let connects = 0;
    const app = appWithToken(other.auth.accessToken, {
      onApiConnect: async () => {
        connects++;
      },
    });
    await vi.waitFor(() => expect(connects).toBe(1));
    const a = await app.createContext({ ownerId: owner.userId });
    const b = await app.createContext({ ownerId: owner.userId });
    expect(socketOf(a)).toBe(socketOf(app));
    expect(socketOf(b)).toBe(socketOf(app));
    expect(await a.collection<Note>(name).getAll()).toHaveLength(1);
    expect(connects).toBe(1);
  });

  it("close ends the context's subscriptions, not another's", async () => {
    const app = appWithToken(other.auth.accessToken);
    const a = await app.createContext({ ownerId: owner.userId });
    const b = await app.createContext({ ownerId: owner.userId });
    const seenA = vi.fn();
    const seenB = vi.fn();
    await a.collection<Note>(name).subscribeAll({}, { onAdd: seenA });
    await b.collection<Note>(name).subscribeAll({}, { onAdd: seenB });

    await a.close();
    await a.close();
    await owner.bzr.collection<Note>(name).insertOne({ title: "after close" });

    await vi.waitFor(() => expect(seenB).toHaveBeenCalledOnce());
    expect(seenA).not.toHaveBeenCalled();
    expect((await b.collection<Note>(name).getAll()).length).toBeGreaterThan(0);

    await b.close();
    // The DB opens again for a later context
    const c = await app.createContext({ ownerId: owner.userId });
    expect((await c.collection<Note>(name).getAll()).length).toBeGreaterThan(0);
  });

  it("use a connection of their own on another server, closed with the last one", async () => {
    const app = appWithToken(other.auth.accessToken);
    await connected(app);
    const api = (
      app as unknown as {
        api: { createContext: (o: unknown) => Promise<unknown> };
      }
    ).api;
    // The same server under another name stands in for another server
    const otherServer = BAZAAR_URI.replace("localhost", "127.0.0.1");
    api.createContext = async () => ({
      uri: otherServer,
      message: "Context is on another server",
    });

    const ctx = await app.createContext({ ownerId: owner.userId });
    expect(socketOf(ctx)).not.toBe(socketOf(app));
    expect(await ctx.collection<Note>(name).getAll()).not.toHaveLength(0);

    const connections = (
      app as unknown as { otherConnections: Map<string, unknown> }
    ).otherConnections;
    expect(connections.size).toBe(1);
    await ctx.close();
    expect(connections.size).toBe(0);
  });

  it("don't keep the connection when the other server can't be reached", async () => {
    const app = appWithToken(other.auth.accessToken);
    await connected(app);
    const api = (
      app as unknown as {
        api: { createContext: (o: unknown) => Promise<unknown> };
      }
    ).api;
    api.createContext = async () => ({
      uri: "http://localhost:1",
      message: "Context is on another server",
    });

    await expect(app.createContext({ ownerId: owner.userId })).rejects.toThrow(
      "Timeout waiting for on connect",
    );

    const connections = (
      app as unknown as { otherConnections: Map<string, unknown> }
    ).otherConnections;
    expect(connections.size).toBe(0);
  }, 15_000);
});

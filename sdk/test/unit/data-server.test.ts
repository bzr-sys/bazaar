import { describe, it, expect, vi, afterEach } from "vitest";
import { API } from "../../src/api/raw";
import type { Connection } from "../../src/api/connection";

/** A connection to `uri` that answers every call */
function fakeConnection(uri: string) {
  return {
    uri: () => uri,
    connected: true,
    socketId: "s1",
    sendsServerTokens: true,
    emit: vi.fn(async (event: string) =>
      event.includes("subscribe") ? { data: "h1" } : { data: [] },
    ),
    token: vi.fn(async () => `token for ${uri}`),
    refused: (e: unknown) => e,
    on: vi.fn(),
    off: vi.fn(),
    add: vi.fn(),
    remove: vi.fn(),
    ready: async () => "s1",
  };
}

const main = "https://main.example";
const node = "https://node.example";

/** The app's own API, its data on a node */
function appApi() {
  const api = fakeConnection(main);
  const data = fakeConnection(node);
  const raw = new API(
    { bazaarUri: main },
    api as unknown as Connection,
    undefined,
    () => data as unknown as Connection,
  );
  const sentTo = (c: typeof api) => c.emit.mock.calls.map(([event]) => event);
  return { raw, api, data, sentTo };
}

describe("The user's own data on another server", () => {
  afterEach(() => vi.unstubAllGlobals());

  it("sends data calls there, and the rest to the API", async () => {
    const { raw, api, data, sentTo } = appApi();
    await raw.collectionGetAll("notes");
    await raw.collectionsList();
    await raw.tableGetAll("rows");
    await raw.permissionsList();
    await raw.groupsList();
    await raw.filesList();
    await raw.notificationsList();
    await raw.linksList();
    await raw.grantedPermissionsList();
    await raw.contactsList();
    expect(sentTo(data)).toEqual([
      "v1:collection:getAll",
      "v1:collections:list",
      "v1:table:getAll",
      "v1:permissions:list",
      "v1:groups:list",
      "v1:files:list",
    ]);
    expect(sentTo(api)).toEqual([
      "v1:notifications:list",
      "v1:links:list",
      "v1:granted_permissions:list",
      "v1:contacts:list",
    ]);
  });

  it("subscribes there", async () => {
    const { raw, data, sentTo } = appApi();
    await raw.collectionSubscribeAll("notes", {}, { onAdd: () => {} });
    expect(sentTo(data)).toContain("v1:collection:subscribeAll");
  });

  it("up- and downloads files there, with that server's token", async () => {
    const { raw } = appApi();
    const fetched: [string, RequestInit][] = [];
    vi.stubGlobal(
      "fetch",
      vi.fn(async (url: string, init: RequestInit) => {
        fetched.push([url, init]);
        return new Response(JSON.stringify({ data: { id: "f1" } }));
      }),
    );
    await raw.filesUpload(new Blob(["x"]));
    await raw.filesDownload("f1");
    expect(fetched.map(([url]) => url)).toEqual([
      `${node}/sdk-api/v1/files`,
      `${node}/sdk-api/v1/files/f1`,
    ]);
    for (const [, init] of fetched) {
      expect(init.headers).toEqual({
        Authorization: `Bearer token for ${node}`,
      });
    }
  });

  it("a context's API keeps every call on its own server", async () => {
    const api = fakeConnection(main);
    const raw = new API(
      { bazaarUri: main, context: { ownerId: "team" } },
      api as unknown as Connection,
    );
    await raw.collectionGetAll("notes");
    await raw.linksList();
    expect(api.emit.mock.calls.map(([event]) => event)).toEqual([
      "v1:collection:getAll",
      "v1:links:list",
    ]);
  });
});

describe("An app another server keeps", () => {
  it("sends market calls there, the rest to the user's home", async () => {
    const home = fakeConnection(main);
    const app = fakeConnection(node);
    const raw = new API(
      { bazaarUri: main },
      home as unknown as Connection,
      undefined,
      undefined,
      () => app as unknown as Connection,
    );
    await raw.productsList({});
    await raw.purchasesList({});
    await raw.salesList({});
    await raw.marketCanSell({});
    await raw.monetizationStatus({});
    await raw.collectionGetAll("notes");
    await raw.contactsList();
    expect(app.emit.mock.calls.map(([event]) => event)).toEqual([
      "v1:products:list",
      "v1:purchases:list",
      "v1:sales:list",
      "v1:market:canSell",
      "v1:monetization:status",
    ]);
    expect(home.emit.mock.calls.map(([event]) => event)).toEqual([
      "v1:collection:getAll",
      "v1:contacts:list",
    ]);
  });

  it("an app at the user's own server keeps market calls there", async () => {
    const home = fakeConnection(main);
    const raw = new API(
      { bazaarUri: main },
      home as unknown as Connection,
      undefined,
      undefined,
      () => undefined,
    );
    await raw.productsList({});
    expect(home.emit.mock.calls.map(([event]) => event)).toEqual([
      "v1:products:list",
    ]);
  });
});

/**
 * The socket and SDK half of the API spec (server/tests/api-spec/rules.ts):
 * every event on another owner's DB, with no grant and with each grant one
 * step off its own (another access type, another target), by raw socket
 * events and through the SDK.
 */
import { describe, it, expect, beforeAll, afterAll } from "vitest";
import { io, type Socket } from "socket.io-client";
import type { BazaarContext } from "../../src/index";
import {
  rules,
  socketRoutes,
  type Target,
} from "../../../server/tests/api-spec/rules";
import { createTestClient, type TestClient } from "./setup/test-client";
import { BAZAAR_URI } from "./setup/constants";

const NO_PERMISSION = 2;
const types = ["read", "insert", "update", "delete"];
const targets: Target[] = [
  "collection",
  "table",
  "_meta_db",
  "_permissions",
  "_groups",
  "_files",
];
const grantTarget = (x: Target) =>
  x === "collection"
    ? { collectionName: "notes" }
    : x === "table"
      ? { tableName: "items" }
      : { collectionName: x };

type Answer = {
  error?: { type: number; message: string };
  [k: string]: unknown;
};

function connect(token: string): Promise<Socket> {
  const socket = io(BAZAAR_URI, { auth: { token }, forceNew: true });
  return new Promise((resolve, reject) => {
    socket.on("connect", () => resolve(socket));
    socket.on("connect_error", reject);
  });
}

const emit = (socket: Socket, event: string, payload: unknown) =>
  new Promise<Answer>((resolve) =>
    socket.emit(`v1:${event}`, payload, resolve),
  );

describe("API spec: socket and SDK", () => {
  let bob: TestClient;
  let ana: TestClient;
  let bobSocket: Socket;
  let anaSocket: Socket;
  let anaCtx: BazaarContext;
  /** IDs of the world's group, link and extra permission */
  const ids = { group: "", link: "", permission: "" };

  /** As bob, in his DB: emit, and fail on an error */
  async function own(event: string, payload: object) {
    const r = await emit(bobSocket, event, payload);
    if (r.error) throw new Error(`${event}: ${r.error.message}`);
    return r;
  }

  /** Bob's DB as the world starts, with only `grant` for ana (and an extra permission) */
  async function reset(grant?: [string, Target]) {
    for (const p of (await own("permissions:list", {})).data as {
      id: string;
    }[]) {
      await own("permissions:delete", { permissionId: p.id });
    }
    for (const c of (await own("collections:list", {})).data as string[]) {
      if (!c.startsWith("_"))
        await own("collections:drop", { collectionName: c });
    }
    await own("collections:create", { collectionName: "notes" });
    await own("collection:insertOne", {
      collectionName: "notes",
      doc: { id: "n1", x: 1 },
    });
    for (const t of (await own("tables:list", {})).data as string[]) {
      if (!t.startsWith("_")) await own("tables:drop", { tableName: t });
    }
    await own("tables:create", {
      tableName: "items",
      columns: [{ name: "t", type: "string" }],
    });
    await own("table:insertOne", {
      tableName: "items",
      row: { id: "r1", t: "a" },
    });
    for (const g of (await own("groups:list", {})).data as { id: string }[]) {
      await own("groups:delete", { groupId: g.id });
    }
    ids.group = (
      await own("groups:create", {
        group: { label: "g", members: [bob.userId] },
      })
    ).id as string;
    for (const l of (await own("links:list", { query: {} })).data as {
      id: string;
    }[]) {
      await own("links:delete", { linkId: l.id });
    }
    ids.link = (
      (
        await own("links:create", {
          permission: { collectionName: "notes", types: ["read"] },
        })
      ).data as { id: string }
    ).id;
    ids.permission = (
      (await own("permissions:create", {
        permission: {
          collectionName: "other",
          granteeType: "any",
          types: ["read"],
        },
      })) as { id: string }
    ).id;
    if (grant != null) {
      await own("permissions:create", {
        permission: {
          ...grantTarget(grant[1]),
          granteeType: "user",
          granteeId: ana.userId,
          types: [grant[0]],
        },
      });
    }
  }

  /** Everything bob has, but the grant */
  async function state() {
    const get = async (event: string, payload: object) =>
      (await own(event, payload)).data;
    const permissions = (
      (await get("permissions:list", {})) as { granteeId?: string }[]
    ).filter((p) => p.granteeId !== ana.userId);
    return {
      collections: await get("collections:list", {}),
      notes: await get("collection:getAll", { collectionName: "notes" }),
      tables: await get("tables:list", {}),
      items: await get("table:getAll", { tableName: "items" }),
      columns: await get("tables:describe", { tableName: "items" }),
      groups: await get("groups:list", {}),
      links: await get("links:list", { query: {} }),
      permissions,
    };
  }

  /** Each event's payload in bob's DB */
  const payload = (event: string): object => {
    const o = { ownerId: bob.userId };
    const p: Record<string, object> = {
      "collections:create": { collectionName: "made" },
      "collections:drop": { collectionName: "notes" },
      "collections:list": {},
      "collection:getOne": { collectionName: "notes", docId: "n1" },
      "collection:getAll": { collectionName: "notes" },
      "collection:insertOne": { collectionName: "notes", doc: { id: "n2" } },
      "collection:updateOne": {
        collectionName: "notes",
        docId: "n1",
        doc: { x: 2 },
      },
      "collection:replaceOne": {
        collectionName: "notes",
        docId: "n1",
        doc: { x: 3 },
      },
      "collection:deleteOne": { collectionName: "notes", docId: "n1" },
      "collection:deleteAll": { collectionName: "notes" },
      "collection:subscribeOne": { collectionName: "notes", docId: "n1" },
      "collection:subscribeAll": { collectionName: "notes" },
      "tables:create": {
        tableName: "made",
        columns: [{ name: "t", type: "string" }],
      },
      "tables:drop": { tableName: "items" },
      "tables:list": {},
      "tables:describe": { tableName: "items" },
      "tables:addColumn": {
        tableName: "items",
        column: { name: "u", type: "string" },
      },
      "tables:removeColumn": { tableName: "items", columnName: "t" },
      "tables:renameColumn": { tableName: "items", oldName: "t", newName: "v" },
      "tables:alterColumn": {
        tableName: "items",
        columnName: "t",
        changes: { type: "json" },
      },
      "table:getOne": { tableName: "items", rowId: "r1" },
      "table:getAll": { tableName: "items" },
      "table:insertOne": { tableName: "items", row: { id: "r2", t: "b" } },
      "table:updateOne": { tableName: "items", rowId: "r1", row: { t: "c" } },
      "table:replaceOne": { tableName: "items", rowId: "r1", row: { t: "d" } },
      "table:deleteOne": { tableName: "items", rowId: "r1" },
      "table:deleteAll": { tableName: "items" },
      "table:subscribeOne": { tableName: "items", rowId: "r1" },
      "table:subscribeAll": { tableName: "items" },
      "files:getMetadata": { fileId: "f-none" },
      "files:getUrl": { fileId: "f-none" },
      "files:list": {},
      "files:updateMetadata": { fileId: "f-none", metadata: { a: 1 } },
      "files:delete": { fileId: "f-none" },
      "files:subscribePath": { path: "" },
      "permissions:create": {
        permission: {
          collectionName: "notes",
          granteeType: "any",
          types: ["read"],
        },
      },
      "permissions:list": {},
      "permissions:delete": { permissionId: ids.permission },
      "permissions:apply": {
        rules: {
          collections: { notes: [{ granteeType: "any", types: ["read"] }] },
        },
      },
      "links:create": {
        permission: { collectionName: "notes", types: ["read"] },
      },
      "links:list": { query: {} },
      "links:delete": { linkId: ids.link },
      "links:subscribe": { query: {} },
      "groups:get": { groupId: ids.group },
      "groups:list": {},
      "groups:create": { group: { label: "h", members: [ana.userId] } },
      "groups:addMember": { groupId: ids.group, userId: ana.userId },
      "groups:removeMember": { groupId: ids.group, userId: bob.userId },
      "groups:delete": { groupId: ids.group },
    };
    // A link names its owner itself
    return event === "links:delete" ? p[event]! : { ...p[event]!, ...o };
  };

  /** Each event the SDK has for another owner's DB, as an SDK call */
  const sdk: Record<string, (c: BazaarContext) => Promise<unknown>> = {
    "collections:create": (c) => c.collections.create("made"),
    "collections:drop": (c) => c.collections.drop("notes"),
    "collections:list": (c) => c.collections.list(),
    "collection:getOne": (c) => c.collection("notes").getOne("n1"),
    "collection:getAll": (c) => c.collection("notes").getAll(),
    "collection:insertOne": (c) =>
      c.collection("notes").insertOne({ id: "n2" }),
    "collection:updateOne": (c) =>
      c.collection("notes").updateOne("n1", { x: 2 }),
    "collection:replaceOne": (c) =>
      c.collection("notes").replaceOne("n1", { x: 3 }),
    "collection:deleteOne": (c) => c.collection("notes").deleteOne("n1"),
    "collection:deleteAll": (c) => c.collection("notes").deleteAll(),
    "collection:subscribeOne": async (c) =>
      (await c.collection("notes").subscribeOne("n1", {}))(),
    "collection:subscribeAll": async (c) =>
      (await c.collection("notes").subscribeAll({}, {}))(),
    "files:getMetadata": (c) => c.files.getMetadata("f-none"),
    "files:getUrl": (c) => c.files.getUrl("f-none"),
    "files:list": (c) => c.files.list(),
    "files:updateMetadata": (c) => c.files.updateMetadata("f-none", { a: 1 }),
    "files:delete": (c) => c.files.delete("f-none"),
    "files:subscribePath": async (c) =>
      (await c.files.subscribePath({ path: "" }, {}))(),
    "permissions:create": (c) =>
      c.permissions.create({
        collectionName: "notes",
        granteeType: "any",
        types: ["read"],
      } as never),
    "permissions:list": (c) => c.permissions.list(),
    "permissions:delete": (c) => c.permissions.delete(ids.permission),
    "permissions:apply": (c) =>
      c.permissions.apply({
        collections: { notes: [{ granteeType: "any", types: ["read"] }] },
      } as never),
    "links:create": (c) =>
      c.permissions.links.create({
        collectionName: "notes",
        types: ["read"],
      } as never),
    "links:list": (c) => c.permissions.links.list(),
    "links:delete": (c) => c.permissions.links.delete(ids.link),
    "links:subscribe": async (c) =>
      (await c.permissions.links.subscribe({}, {}))(),
    "groups:get": (c) => c.permissions.groups.get(ids.group),
    "groups:list": (c) => c.permissions.groups.list(),
    "groups:create": (c) =>
      c.permissions.groups.create({ label: "h", members: [ana.userId] }),
    "groups:addMember": (c) =>
      c.permissions.groups.addMember(ids.group, ana.userId),
    "groups:removeMember": (c) =>
      c.permissions.groups.removeMember(ids.group, bob.userId),
    "groups:delete": (c) => c.permissions.groups.delete(ids.group),
  };

  /** A socket answer, as compared: refused, or not, with the error */
  const outcome = (r: Answer) => ({
    refused: r.error?.type === NO_PERMISSION,
    error: r.error ?? null,
  });

  async function viaSdk(event: string) {
    try {
      await sdk[event]!(anaCtx);
      return { refused: false, error: null };
    } catch (e) {
      const err = e as { type?: number; message: string };
      const error = {
        type: err.type!,
        message: err.message.replace(/ \(event: .*$/s, ""),
      };
      return { refused: err.type === NO_PERMISSION, error };
    }
  }

  /** No grant, then each grant one step off the event's own, then its own */
  const grants = (own: [string, Target]): ([string, Target] | undefined)[] => [
    undefined,
    ...types
      .filter((t) => t !== own[0])
      .map((t): [string, Target] => [t, own[1]]),
    ...targets
      .filter((x) => x !== own[1])
      .map((x): [string, Target] => [own[0], x]),
    own,
  ];

  beforeAll(async () => {
    bob = await createTestClient({ name: "Bob" });
    localStorage.clear();
    ana = await createTestClient({ name: "Ana" });
    bobSocket = await connect(bob.auth.accessToken);
    anaSocket = await connect(ana.auth.accessToken);
    await reset();
    anaCtx = await ana.bzr.createContext({ ownerId: bob.userId });
  }, 30_000);

  afterAll(() => {
    bobSocket?.close();
    anaSocket?.close();
  });

  it(`${rules.route}; ${rules.refused}`, async () => {
    for (const [event, own] of Object.entries(socketRoutes)) {
      for (const grant of grants(own)) {
        await reset(grant);
        const before = await state();
        const got = outcome(await emit(anaSocket, event, payload(event)));
        const said = `${event} with ${JSON.stringify(grant ?? "no grant")}: ${JSON.stringify(got.error)}`;
        const passes = grant === own;
        expect(got.refused, said).toBe(!passes);
        if (!passes) {
          const kind = own[1] === "table" ? "table" : "collection";
          const name =
            own[1] === "collection"
              ? "notes"
              : own[1] === "table"
                ? "items"
                : own[1];
          expect(got.error!.message, said).toBe(
            `No (${own[0]}) permissions set for this user and this ${kind} (${name})`,
          );
          expect(await state(), `${said}: unchanged`).toEqual(before);
        }
      }
    }
  }, 300_000);

  it(
    rules.sdk,
    async () => {
      for (const event of Object.keys(sdk)) {
        const own = socketRoutes[event]!;
        for (const grant of [undefined, own]) {
          await reset(grant);
          const bySocket = outcome(
            await emit(anaSocket, event, payload(event)),
          );
          await reset(grant);
          const bySdk = await viaSdk(event);
          expect(
            bySdk,
            `${event} with ${JSON.stringify(grant ?? "no grant")}`,
          ).toEqual(bySocket);
        }
      }
    },
    300_000,
  );
});

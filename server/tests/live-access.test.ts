/**
 * Open subscriptions follow what the caller may access now: their
 * purchases, groups, teams and grants (org#46). And the caller hears when
 * their orgs or purchases change.
 */
import http from "http";
import type { AddressInfo } from "net";
import { io, type Socket } from "socket.io-client";

import { getDbCases } from "./helpers/db-cases.ts";
import { useTestContext, createAppDB } from "./helpers/context.ts";
import { bazaarDb } from "./helpers/bazaar-db.ts";
import { collectionNames, getDbName } from "../db/names.ts";
import { ErrorTypes } from "../errors/api.ts";
import { unwrap } from "../types/result.ts";
import { server } from "../server.ts";
import type { ServerConfig } from "../types/config.ts";
import type { CollectionDB } from "../db/collection/types.ts";
import type { TeamRecord } from "../types/db-records.ts";
import { hashSecret } from "../utils/secret-hash.ts";
import { usersChanged, type UsersChange } from "../live/changes.ts";

const owner = "11111111-1111-4111-8111-111111111111";
const fan = "22222222-2222-4222-8222-222222222222";
const stranger = "33333333-3333-4333-8333-333333333333";
const org = "44444444-4444-4444-8444-444444444444";
// Postgres keeps app DBs between tests: one app per test
let appId = "";
let apps = 0;
const col = "posts";

type Message = Record<string, unknown>;

/** What a handle got, and a way to wait for the next of a kind */
function listen(socket: Socket, handle: string) {
  const got: Message[] = [];
  socket.on(handle, (m: Message) => got.push(m));
  return {
    got,
    /** Waits until a message `match`es, or fails after a second */
    async next(match: (m: Message) => boolean, from = got.length) {
      for (let waited = 0; waited < 1000; waited += 20) {
        const found = got.slice(from).find(match);
        if (found) return found;
        await new Promise((r) => setTimeout(r, 20));
      }
      throw new Error(`No such message, got ${JSON.stringify(got)}`);
    },
  };
}

const resync = (m: Message) => m.resync === true;
const ended = (m: Message) => m.ended === true;
const quiet = () => new Promise((r) => setTimeout(r, 300));

for (const { factory, name } of getDbCases()) {
  describe(`Live access [${name}]`, () => {
    const ctx = useTestContext({ factory });
    let real: http.Server;
    let config: ServerConfig;
    let appDb: CollectionDB;
    const sockets: Socket[] = [];

    async function user(id: string, handle: string) {
      const { dbs, db } = ctx();
      unwrap(
        await db.insertOne(collectionNames.users, {
          id,
          handle,
          name: handle,
          email: `${handle}@example.com`,
        }),
      );
      unwrap(
        await db.insertOne(collectionNames.teams, {
          id,
          name: handle,
          ownerType: "user",
          ownerId: id,
          primary: true,
          admins: [id],
          members: [],
          requests: [],
          invites: [],
        }),
      );
      const inAnHour = new Date(Date.now() + 3600_000);
      unwrap(
        await bazaarDb(dbs).insertOne(collectionNames.sessions, {
          userId: id,
          appId,
          accessTokenHash: hashSecret(`token-${handle}`),
          accessTokenExpiresAt: inAnHour,
          refreshTokenHash: hashSecret(`refresh-${handle}`),
          refreshTokenExpiresAt: inAnHour,
          scope: "openid",
          created: new Date(),
        }),
      );
    }

    async function connect(handle: string) {
      const { port } = real.address() as AddressInfo;
      const s = io(`http://localhost:${port}`, {
        auth: { token: `token-${handle}` },
        transports: ["websocket"],
      });
      await new Promise<void>((resolve, reject) => {
        s.once("connect", resolve);
        s.once("connect_error", reject);
      });
      sockets.push(s);
      return s;
    }

    beforeEach(async () => {
      const { dbs, db, serverConfig } = ctx();
      appId = `live-app-${++apps}-${Date.now()}`;
      await user(owner, "owner");
      await user(fan, "fan");
      await user(stranger, "stranger");
      unwrap(
        await db.insertOne(collectionNames.apps, {
          id: appId,
          ownerId: owner,
          name: "App",
          url: "http://localhost:5199",
          redirectUris: [],
        }),
      );
      appDb = await createAppDB(dbs, getDbName(owner, appId), owner);
      unwrap(await appDb.schema.createCollection(col));
      config = { ...serverConfig, frontendDir: "./" } as ServerConfig;
      real = server(config);
      await new Promise<void>((resolve) => real.listen(0, resolve));
      // The server starts watching teams, orgs and purchases
      await new Promise((r) => setTimeout(r, 100));
    });

    afterEach(async () => {
      for (const s of sockets.splice(0)) s.close();
      await new Promise((resolve) => real.close(resolve));
    });

    async function grant(
      as: Socket,
      permission: Record<string, unknown>,
    ): Promise<string> {
      const answer = await as.emitWithAck("v1:permissions:create", {
        permission: { collectionName: col, types: ["read"], ...permission },
      });
      expect(answer.error).toBeUndefined();
      return answer.id as string;
    }

    async function subscribe(as: Socket) {
      const answer = await as.emitWithAck("v1:collection:subscribeAll", {
        collectionName: col,
        ownerId: owner,
      });
      expect(answer.error).toBeUndefined();
      return listen(as, answer.data as string);
    }

    async function seen(as: Socket): Promise<string[]> {
      const answer = await as.emitWithAck("v1:collection:getAll", {
        collectionName: col,
        ownerId: owner,
      });
      expect(answer.error).toBeUndefined();
      return (answer.data as { id: string }[]).map((d) => d.id).sort();
    }

    const changed = (id: string) => (m: Message) =>
      (m.newDoc as { id?: string } | null)?.id === id;

    describe("$purchases", () => {
      it("a purchase brings its docs in, its end takes them out", async () => {
        unwrap(await appDb.insertOne(col, { id: "a", productId: "prod-a" }));
        unwrap(await appDb.insertOne(col, { id: "b", productId: "prod-b" }));
        const ownerSocket = await connect("owner");
        await grant(ownerSocket, {
          granteeType: "any",
          filter: { productId: { $in: "$purchases" } },
        });
        const fanSocket = await connect("fan");
        const sub = await subscribe(fanSocket);
        expect(await seen(fanSocket)).toEqual([]);

        unwrap(
          await config.stores.purchases.insert({
            id: "purchase-1",
            productId: "prod-a",
            buyerId: fan,
            appId,
            type: "subscription",
            status: "active",
          }),
        );
        await sub.next(resync);
        expect(await seen(fanSocket)).toEqual(["a"]);

        // The rebuilt cursor sends changes of the new scope
        unwrap(
          await appDb.updateOne(col, { id: "a", productId: "prod-a", v: 1 }),
        );
        await sub.next(changed("a"));

        const from = sub.got.length;
        unwrap(
          await config.stores.purchases.update({
            id: "purchase-1",
            buyerId: fan,
            status: "canceled",
          }),
        );
        await sub.next(resync, from);
        expect(await seen(fanSocket)).toEqual([]);

        const after = sub.got.length;
        unwrap(
          await appDb.updateOne(col, { id: "a", productId: "prod-a", v: 2 }),
        );
        await quiet();
        expect(sub.got.slice(after)).toEqual([]);
      });

      it("another buyer's purchase changes nothing", async () => {
        const ownerSocket = await connect("owner");
        await grant(ownerSocket, {
          granteeType: "any",
          filter: { productId: { $in: "$purchases" } },
        });
        const sub = await subscribe(await connect("fan"));
        unwrap(
          await config.stores.purchases.insert({
            id: "purchase-2",
            productId: "prod-a",
            buyerId: stranger,
            appId,
            type: "single",
            status: "active",
          }),
        );
        await quiet();
        expect(sub.got).toEqual([]);
      });
    });

    describe("$groups", () => {
      it("leaving a group stops its docs, even with another grant left", async () => {
        unwrap(await appDb.insertOne(col, { id: "g", groupId: "G" }));
        unwrap(await appDb.insertOne(col, { id: "p", public: true }));
        const ownerSocket = await connect("owner");
        const created = await ownerSocket.emitWithAck("v1:groups:create", {
          group: { label: "G", members: [owner] },
        });
        expect(created.error).toBeUndefined();
        const groupId = created.id as string;
        unwrap(await appDb.updateOne(col, { id: "g", groupId }));
        await grant(ownerSocket, {
          granteeType: "any",
          filter: { groupId: { $in: "$groups" } },
        });
        await grant(ownerSocket, {
          granteeType: "any",
          filter: { public: true },
        });
        const fanSocket = await connect("fan");
        const sub = await subscribe(fanSocket);
        expect(await seen(fanSocket)).toEqual(["p"]);

        const added = await ownerSocket.emitWithAck("v1:groups:addMember", {
          groupId,
          userId: fan,
        });
        expect(added.error).toBeUndefined();
        await sub.next(resync);
        expect(await seen(fanSocket)).toEqual(["g", "p"]);

        const from = sub.got.length;
        const removed = await ownerSocket.emitWithAck(
          "v1:groups:removeMember",
          { groupId, userId: fan },
        );
        expect(removed.error).toBeUndefined();
        await sub.next(resync, from);
        expect(await seen(fanSocket)).toEqual(["p"]);

        // The leak of org#46: a change to the group's doc must not arrive
        const after = sub.got.length;
        unwrap(await appDb.updateOne(col, { id: "g", groupId, v: 1 }));
        unwrap(await appDb.updateOne(col, { id: "p", public: true, v: 1 }));
        await sub.next(changed("p"), after);
        expect(sub.got.slice(after).some(changed("g"))).toBe(false);
      });
    });

    describe("$teams", () => {
      it("joining the team brings the team's docs in", async () => {
        const team: TeamRecord = {
          id: "55555555-5555-4555-8555-555555555555",
          name: "Crew",
          ownerType: "user",
          ownerId: owner,
          primary: false,
          admins: [owner],
          members: [],
          requests: [],
          invites: [],
          createdAt: new Date(),
        };
        unwrap(await ctx().db.insertOne(collectionNames.teams, { ...team }));
        unwrap(await appDb.insertOne(col, { id: "t", teamId: team.id }));
        const ownerSocket = await connect("owner");
        await grant(ownerSocket, {
          granteeType: "any",
          filter: { teamId: { $in: "$teams" } },
        });
        const fanSocket = await connect("fan");
        const sub = await subscribe(fanSocket);
        expect(await seen(fanSocket)).toEqual([]);

        unwrap(
          await config.stores.teams.update({ id: team.id, members: [fan] }),
        );
        await sub.next(resync);
        expect(await seen(fanSocket)).toEqual(["t"]);
      });
    });

    describe("grants", () => {
      it("the last grant deleted ends the subscription", async () => {
        const ownerSocket = await connect("owner");
        const permissionId = await grant(ownerSocket, { granteeType: "any" });
        const sub = await subscribe(await connect("fan"));
        const deleted = await ownerSocket.emitWithAck("v1:permissions:delete", {
          permissionId,
        });
        expect(deleted.error).toBeUndefined();
        await sub.next(ended);

        unwrap(await appDb.insertOne(col, { id: "x" }));
        await quiet();
        expect(sub.got).toEqual([{ ended: true }]);
      });

      it("a new grant shows docs a filtered one hid", async () => {
        unwrap(await appDb.insertOne(col, { id: "open", public: true }));
        unwrap(await appDb.insertOne(col, { id: "closed" }));
        const ownerSocket = await connect("owner");
        await grant(ownerSocket, {
          granteeType: "any",
          filter: { public: true },
        });
        const fanSocket = await connect("fan");
        const sub = await subscribe(fanSocket);
        await grant(ownerSocket, { granteeType: "user", granteeId: fan });
        await sub.next(resync);
        expect(await seen(fanSocket)).toEqual(["closed", "open"]);
      });
    });

    describe("organizations:subscribe", () => {
      beforeEach(async () => {
        const { db } = ctx();
        unwrap(
          await db.insertOne(collectionNames.organizations, {
            id: org,
            name: "Org",
            handle: "org",
            admins: [owner],
          }),
        );
        unwrap(
          await db.insertOne(collectionNames.teams, {
            id: org,
            name: "Org",
            ownerType: "org",
            ownerId: org,
            primary: true,
            admins: [owner],
            members: [],
            requests: [],
            invites: [],
          }),
        );
      });

      async function subscribeOrgs(as: Socket) {
        const answer = await as.emitWithAck("v1:organizations:subscribe", {});
        expect(answer.error).toBeUndefined();
        return listen(as, answer.data as string);
      }

      it("joining, the org changing and leaving each tell the member", async () => {
        const fanSocket = await connect("fan");
        const sub = await subscribeOrgs(fanSocket);

        unwrap(await config.stores.teams.update({ id: org, members: [fan] }));
        await sub.next(resync);
        const listed = await fanSocket.emitWithAck("v1:organizations:list", {});
        expect((listed.data as { id: string }[]).map((o) => o.id)).toEqual([
          org,
        ]);

        let from = sub.got.length;
        unwrap(await config.stores.orgs.update({ id: org, name: "Renamed" }));
        await sub.next(resync, from);

        from = sub.got.length;
        unwrap(await config.stores.teams.update({ id: org, members: [] }));
        await sub.next(resync, from);
      });

      it("someone else's org changing tells no one else", async () => {
        const sub = await subscribeOrgs(await connect("stranger"));
        unwrap(await config.stores.teams.update({ id: org, members: [fan] }));
        unwrap(await config.stores.orgs.update({ id: org, name: "Renamed" }));
        await quiet();
        expect(sub.got).toEqual([]);
      });

      it("storage counts alone tell no one", async () => {
        unwrap(await config.stores.teams.update({ id: org, members: [fan] }));
        const sub = await subscribeOrgs(await connect("fan"));
        unwrap(
          await config.stores.orgs.update({ id: org, dbStorageUsedBytes: 5 }),
        );
        unwrap(
          await config.stores.teams.update({ id: org, dbStorageUsedBytes: 5 }),
        );
        await quiet();
        expect(sub.got).toEqual([]);
      });

      it("stops after unsubscribe", async () => {
        const fanSocket = await connect("fan");
        const answer = await fanSocket.emitWithAck(
          "v1:organizations:subscribe",
          {},
        );
        const sub = listen(fanSocket, answer.data as string);
        const gone = await fanSocket.emitWithAck(
          "v1:organizations:unsubscribe",
          answer.data,
        );
        expect(gone.error).toBeUndefined();
        unwrap(await config.stores.teams.update({ id: org, members: [fan] }));
        await quiet();
        expect(sub.got).toEqual([]);
      });
    });

    describe("purchases:subscribe", () => {
      it("tells the buyer, not others", async () => {
        const fanSocket = await connect("fan");
        const strangerSocket = await connect("stranger");
        const mine = listen(
          fanSocket,
          (await fanSocket.emitWithAck("v1:purchases:subscribe", {}))
            .data as string,
        );
        const theirs = listen(
          strangerSocket,
          (await strangerSocket.emitWithAck("v1:purchases:subscribe", {}))
            .data as string,
        );
        unwrap(
          await config.stores.purchases.insert({
            id: "purchase-3",
            productId: "prod-a",
            buyerId: fan,
            appId,
            type: "single",
            status: "active",
          }),
        );
        await mine.next(resync);
        await quiet();
        expect(theirs.got).toEqual([]);
      });
    });

    describe("onUsersChanged", () => {
      it("hears what this server saw, and calls here forward none back", async () => {
        const heard: UsersChange[] = [];
        real.close();
        await new Promise((r) => setTimeout(r, 50));
        const withHook = {
          ...config,
          extensions: { onUsersChanged: (c: UsersChange) => heard.push(c) },
        } as ServerConfig;
        real = server(withHook);
        await new Promise<void>((resolve) => real.listen(0, resolve));
        // The watch starts with the server
        await new Promise((r) => setTimeout(r, 100));
        unwrap(
          await config.stores.purchases.insert({
            id: "purchase-4",
            productId: "prod-a",
            buyerId: fan,
            appId,
            type: "single",
            status: "active",
          }),
        );
        for (let i = 0; i < 50 && heard.length === 0; i++) {
          await new Promise((r) => setTimeout(r, 20));
        }
        expect(heard).toContainEqual({
          userIds: [fan],
          what: ["purchases", "access"],
        });
        // No users: nothing to tell
        heard.length = 0;
        usersChanged(withHook, { userIds: [], what: ["orgs"] });
        expect(heard).toEqual([]);
      });
    });

    it("refuses a subscribe payload with fields", async () => {
      const fanSocket = await connect("fan");
      const answer = await fanSocket.emitWithAck("v1:purchases:subscribe", {
        type: "single",
      });
      expect(answer.error?.type).toBe(ErrorTypes.BadRequest);
    });
  });
}

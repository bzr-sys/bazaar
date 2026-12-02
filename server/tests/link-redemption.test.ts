import request from "supertest";

import { genAuthToken } from "../controllers/login.ts";
import { server } from "../server.ts";
import { collectionNames, getDbName } from "../db/names.ts";
import { unwrap } from "../types/result.ts";
import { collectionGetAll } from "../api/collection.ts";
import { getDbCases } from "./helpers/db-cases.ts";
import { useTestContext, createAppDB } from "./helpers/context.ts";
import type { ApiCallback } from "../types/api.ts";
import { bazaarDb } from "./helpers/bazaar-db.ts";

for (const { factory, name } of getDbCases()) {
  describe(name, () => {
    const ownerId = "link-redeem-owner";
    const userB = "link-redeem-user-b";
    const userC = "link-redeem-user-c";
    const userD = "link-redeem-user-d";
    const appId = "link-test-app";

    describe("Link Redemption (activateLink)", () => {
      let linkId: string;
      let app: ReturnType<typeof server>;

      const ctx = useTestContext({ factory });

      beforeEach(async () => {
        const { dbs, db, serverConfig } = ctx();

        Object.assign(serverConfig, {
          frontendDir: "./",
        });
        app = server(serverConfig);

        const appDb = await createAppDB(
          dbs,
          getDbName(ownerId, appId),
          ownerId,
        );

        // Create users
        unwrap(
          await db.insertOne(collectionNames.users, {
            id: ownerId,
            name: "Owner",
            handle: "owner",
            email: "owner@bazaar.test",
          }),
        );
        unwrap(
          await db.insertOne(collectionNames.users, {
            id: userB,
            name: "User B",
            handle: "userb",
            email: "userb@bazaar.test",
          }),
        );
        unwrap(
          await db.insertOne(collectionNames.users, {
            id: userC,
            name: "User C",
            handle: "userc",
            email: "userc@bazaar.test",
          }),
        );
        unwrap(
          await db.insertOne(collectionNames.users, {
            id: userD,
            name: "User D",
            handle: "userd",
            email: "userd@bazaar.test",
          }),
        );

        // Create teams
        for (const uid of [ownerId, userB, userC, userD]) {
          unwrap(
            await db.insertOne(collectionNames.teams, {
              id: uid,
              name: "Me",
              ownerType: "user",
              ownerId: uid,
              primary: true,
              admins: [uid],
              members: [],
              requests: [],
              invites: [],
            }),
          );
        }

        // Create the app
        unwrap(
          await db.insertOne(collectionNames.apps, {
            id: appId,
            ownerId,
            name: "Link Test App",
            url: "http://localhost:8080",
            redirectUris: ["http://localhost:8080"],
          }),
        );

        // Create a collection with data
        unwrap(await appDb.schema.createCollection("tasks"));
        unwrap(
          await appDb.insertOne("tasks", {
            id: "task1",
            title: "Buy milk",
          }),
        );

        // Create a link with limit: 2
        linkId = unwrap(
          await db.insertOne(collectionNames.links, {
            ownerId,
            appId,
            type: "permission",
            permission: {
              collectionName: "tasks",
              types: ["read"],
              filter: {},
            },
            description: "Share tasks",
            limit: 2,
            users: [],
          }),
        );
      });

      test("User B redeems link and gets granted permission", async () => {
        const { dbs, serverConfig } = ctx();
        const token = genAuthToken(userB, serverConfig.jwtPrivateKey);

        const res = await request(app)
          .put(`/api/v1/links/${linkId}`)
          .set("Authorization", `Bearer ${token}`)
          .expect(200);

        expect(res.body.redirectURL).toBe("http://localhost:8080");

        // Verify granted permission was created
        const granted = unwrap(
          await bazaarDb(dbs).getAll(collectionNames.granted_permissions, {
            filter: { granteeId: userB },
          }),
        );
        expect(granted.length).toBe(1);
        expect(granted[0].ownerId).toBe(ownerId);
        expect(granted[0].appId).toBe(appId);

        // Verify permission was created in the app CollectionDB
        const dbName = getDbName(ownerId, appId);
        const appDbResult = await dbs.appData.open(dbName);
        const appDb = unwrap(appDbResult).db;
        const perms = unwrap(
          await appDb.getAll(collectionNames.permissions, {
            filter: { granteeId: userB },
          }),
        );
        expect(perms.length).toBe(1);
        expect(perms[0].collectionName).toBe("tasks");
        expect(perms[0].types).toEqual(["read"]);
      });

      test("User B can read data after redeeming link", async () => {
        const { serverConfig } = ctx();
        const token = genAuthToken(userB, serverConfig.jwtPrivateKey);

        // Redeem the link
        await request(app)
          .put(`/api/v1/links/${linkId}`)
          .set("Authorization", `Bearer ${token}`)
          .expect(200);

        // Verify User B can read data via Socket.IO API
        const socketB = { userId: userB, appId };
        const data = await new Promise<Parameters<ApiCallback>[0]>(
          (resolve) => {
            void collectionGetAll(serverConfig).call(
              socketB,
              { collectionName: "tasks", ownerId },
              resolve,
            );
          },
        );
        expect(data.data).toStrictEqual([{ id: "task1", title: "Buy milk" }]);
      });

      test("User C redeems same link successfully", async () => {
        const { dbs, serverConfig } = ctx();
        // User B redeems first
        const tokenB = genAuthToken(userB, serverConfig.jwtPrivateKey);
        await request(app)
          .put(`/api/v1/links/${linkId}`)
          .set("Authorization", `Bearer ${tokenB}`)
          .expect(200);

        // User C redeems second
        const tokenC = genAuthToken(userC, serverConfig.jwtPrivateKey);
        const res = await request(app)
          .put(`/api/v1/links/${linkId}`)
          .set("Authorization", `Bearer ${tokenC}`)
          .expect(200);

        expect(res.body.redirectURL).toBe("http://localhost:8080");

        // Verify link now has 2 users
        const link = unwrap(
          await bazaarDb(dbs).getOne(collectionNames.links, linkId),
        );
        expect(link.users).toContain(userB);
        expect(link.users).toContain(userC);
        expect(link.users.length).toBe(2);
      });

      test("User D cannot redeem link after limit reached", async () => {
        const { serverConfig } = ctx();
        // User B and C redeem first
        const tokenB = genAuthToken(userB, serverConfig.jwtPrivateKey);
        await request(app)
          .put(`/api/v1/links/${linkId}`)
          .set("Authorization", `Bearer ${tokenB}`)
          .expect(200);

        const tokenC = genAuthToken(userC, serverConfig.jwtPrivateKey);
        await request(app)
          .put(`/api/v1/links/${linkId}`)
          .set("Authorization", `Bearer ${tokenC}`)
          .expect(200);

        // User D tries to redeem — should fail (limit: 2 reached)
        const tokenD = genAuthToken(userD, serverConfig.jwtPrivateKey);
        const res = await request(app)
          .put(`/api/v1/links/${linkId}`)
          .set("Authorization", `Bearer ${tokenD}`)
          .expect(200);

        expect(res.body.error).toBeDefined();
        expect(res.body.error.message).toContain("limit");
      });

      test("User B cannot redeem same link twice", async () => {
        const { serverConfig } = ctx();
        const tokenB = genAuthToken(userB, serverConfig.jwtPrivateKey);

        // First redemption succeeds
        await request(app)
          .put(`/api/v1/links/${linkId}`)
          .set("Authorization", `Bearer ${tokenB}`)
          .expect(200);

        // Second redemption fails
        const res = await request(app)
          .put(`/api/v1/links/${linkId}`)
          .set("Authorization", `Bearer ${tokenB}`)
          .expect(200);

        expect(res.body.error).toBeDefined();
        expect(res.body.error.message).toContain("already used");
      });

      test("Redeeming non-existent link returns error", async () => {
        const { serverConfig } = ctx();
        const tokenB = genAuthToken(userB, serverConfig.jwtPrivateKey);

        const res = await request(app)
          .put(`/api/v1/links/non-existent-id`)
          .set("Authorization", `Bearer ${tokenB}`)
          .expect(200);

        expect(res.body.error).toBeDefined();
        expect(res.body.error.message).toContain("does not exist");
      });
    });
  });
}

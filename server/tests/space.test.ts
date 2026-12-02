import "dotenv/config";

import { checkSpace } from "../utils/space.ts";
import { collectionNames, getDbName } from "../db/names.ts";
import { getDbCases } from "./helpers/db-cases.ts";
import { useTestContext, createAppDB } from "./helpers/context.ts";
import { unwrap } from "../types/result.ts";

const testCases = getDbCases();

const mb = 1024 * 1024;

for (const t of testCases) {
  describe(`Space utils - ${t.name}`, () => {
    const ctx = useTestContext({ factory: t.factory });

    const userId1 = "space-test-user-1";
    const userId2 = "space-test-user-2";
    const orgId1 = "space-test-org-1";

    beforeEach(async () => {
      const { db } = ctx();

      // Create users
      unwrap(
        await db.insertOne(collectionNames.users, {
          id: userId1,
          name: "User One",
          handle: "userone",
          email: "user1@bazaar.test",
        }),
      );
      unwrap(
        await db.insertOne(collectionNames.users, {
          id: userId2,
          name: "User Two",
          handle: "usertwo",
          email: "user2@bazaar.test",
        }),
      );

      // Create user teams
      unwrap(
        await db.insertOne(collectionNames.teams, {
          id: userId1,
          name: "User One's Team",
          ownerType: "user",
          ownerId: userId1,
          primary: true,
          admins: [userId1],
          members: [],
          requests: [],
          invites: [],
        }),
      );
      unwrap(
        await db.insertOne(collectionNames.teams, {
          id: userId2,
          name: "User Two's Team",
          ownerType: "user",
          ownerId: userId2,
          primary: true,
          admins: [userId2],
          members: [],
          requests: [],
          invites: [],
        }),
      );

      // Create organization with subscription
      unwrap(
        await db.insertOne(collectionNames.organizations, {
          id: orgId1,
          name: "Test Org",
          handle: "testorg",
          admins: [userId1],
        }),
      );

      // Create org team
      unwrap(
        await db.insertOne(collectionNames.teams, {
          id: orgId1,
          name: "Org Team",
          ownerType: "org",
          ownerId: orgId1,
          primary: true,
          admins: [userId1],
          members: [userId2],
          requests: [],
          invites: [],
        }),
      );

      return;
    });

    describe("checkSpace", () => {
      test("calculates storage used per team", async () => {
        const { dbs } = ctx();
        await checkSpace(dbs.stores, dbs.appData)();

        // Check that teams have dbStorageUsedBytes set
        const team = unwrap(
          await ctx().db.getOne(collectionNames.teams, userId1),
        );
        expect(team.dbStorageUsedBytes).toBeDefined();
        expect(typeof team.dbStorageUsedBytes).toBe("number");
      });

      test("aggregates user space across teams", async () => {
        const { dbs, db } = ctx();
        await checkSpace(dbs.stores, dbs.appData)();

        const user = unwrap(await db.getOne(collectionNames.users, userId1));
        expect(user.dbStorageUsedBytes).toBeDefined();
        expect(typeof user.dbStorageUsedBytes).toBe("number");
      });

      test("aggregates org space across teams", async () => {
        const { dbs, db } = ctx();
        await checkSpace(dbs.stores, dbs.appData)();

        const org = unwrap(
          await db.getOne(collectionNames.organizations, orgId1),
        );
        expect(org.dbStorageUsedBytes).toBeDefined();
        expect(typeof org.dbStorageUsedBytes).toBe("number");
      });

      test("updates team dbStorageUsedBytes", async () => {
        const { dbs, db } = ctx();
        await checkSpace(dbs.stores, dbs.appData)();

        const team1 = unwrap(await db.getOne(collectionNames.teams, userId1));
        const team2 = unwrap(await db.getOne(collectionNames.teams, userId2));

        expect(team1.dbStorageUsedBytes).toBeDefined();
        expect(team2.dbStorageUsedBytes).toBeDefined();
      });

      test("updates user dbStorageUsedBytes", async () => {
        const { dbs, db } = ctx();
        await checkSpace(dbs.stores, dbs.appData)();

        const user1 = unwrap(await db.getOne(collectionNames.users, userId1));
        const user2 = unwrap(await db.getOne(collectionNames.users, userId2));

        expect(user1.dbStorageUsedBytes).toBeDefined();
        expect(user2.dbStorageUsedBytes).toBeDefined();
      });

      test("updates org dbStorageUsedBytes", async () => {
        const { dbs, db } = ctx();
        await checkSpace(dbs.stores, dbs.appData)();

        const org = unwrap(
          await db.getOne(collectionNames.organizations, orgId1),
        );
        expect(org.dbStorageUsedBytes).toBeDefined();
      });

      test("handles empty database list", async () => {
        const { dbs } = ctx();
        // Just verify it doesn't throw
        await expect(
          checkSpace(dbs.stores, dbs.appData)(),
        ).resolves.not.toThrow();
      });

      test("includes blob file sizes in blobStorageUsedBytes", async () => {
        const { dbs, db } = ctx();
        const appId = "blob-test-app";
        const dbName = getDbName(userId1, appId);
        const appDb = await createAppDB(dbs, dbName, userId1);

        // Insert file records into _files
        await appDb.insertOne(collectionNames.files, {
          id: "file-1",
          filename: "test.png",
          contentType: "image/png",
          size: 5 * mb,
          path: "",
          createdAt: new Date().toISOString(),
          createdBy: userId1,
        });
        await appDb.insertOne(collectionNames.files, {
          id: "file-2",
          filename: "doc.pdf",
          contentType: "application/pdf",
          size: 3 * mb,
          path: "docs/",
          createdAt: new Date().toISOString(),
          createdBy: userId1,
        });

        await checkSpace(dbs.stores, dbs.appData)();

        const user = unwrap(await db.getOne(collectionNames.users, userId1));
        expect(user.blobStorageUsedBytes).toBe(8 * mb);
      });

      test("sums blob sizes across multiple app databases", async () => {
        const { dbs, db } = ctx();
        const appDb1 = await createAppDB(
          dbs,
          getDbName(userId1, "app1"),
          userId1,
        );
        const appDb2 = await createAppDB(
          dbs,
          getDbName(userId1, "app2"),
          userId1,
        );

        await appDb1.insertOne(collectionNames.files, {
          id: "f1",
          filename: "a.jpg",
          contentType: "image/jpeg",
          size: 2 * mb,
          path: "",
          createdAt: new Date().toISOString(),
          createdBy: userId1,
        });
        await appDb2.insertOne(collectionNames.files, {
          id: "f2",
          filename: "b.jpg",
          contentType: "image/jpeg",
          size: 4 * mb,
          path: "",
          createdAt: new Date().toISOString(),
          createdBy: userId1,
        });

        await checkSpace(dbs.stores, dbs.appData)();

        const user = unwrap(await db.getOne(collectionNames.users, userId1));
        expect(user.blobStorageUsedBytes).toBe(6 * mb);
      });

      test("reports zero blob storage when no files exist", async () => {
        const { dbs, db } = ctx();
        await checkSpace(dbs.stores, dbs.appData)();

        const user = unwrap(await db.getOne(collectionNames.users, userId1));
        expect(user.blobStorageUsedBytes).toBe(0);
      });
    });
  });
}

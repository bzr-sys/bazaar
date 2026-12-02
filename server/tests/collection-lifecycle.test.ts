import {
  collectionsCreate,
  collectionsDrop,
  collectionsList,
} from "../api/collections.ts";
import { permissionsCreate, permissionsList } from "../api/permissions.ts";
import { linksCreate, linksList } from "../api/links.ts";
import { collectionNames, getDbName } from "../db/names.ts";
import { getDbCases } from "./helpers/db-cases.ts";
import { useTestContext, createAppDB } from "./helpers/context.ts";
import { asyncTest } from "./helpers/fixtures.ts";

const testCases = getDbCases();

for (const t of testCases) {
  describe(`Collection Lifecycle - ${t.name}`, () => {
    const ctx = useTestContext({ factory: t.factory });

    const userIdOwner = "lifecycle-owner";
    const userIdOther = "lifecycle-other";
    const appId = "app1";

    const socketOwner = { userId: userIdOwner, appId };
    const _socketOther = { userId: userIdOther, appId };

    const collectionName = "lifecycle_test";

    beforeEach(async () => {
      const { db, dbs } = ctx();
      await createAppDB(dbs, getDbName(userIdOwner, appId), userIdOwner);

      // Create users
      await db.insertOne(collectionNames.users, {
        id: userIdOwner,
        name: "Owner",
        handle: "owner",
        email: "owner@bazaar.test",
      });
      await db.insertOne(collectionNames.users, {
        id: userIdOther,
        name: "Other",
        handle: "other",
        email: "other@bazaar.test",
      });

      // Create teams
      await db.insertOne(collectionNames.teams, {
        id: userIdOwner,
        name: "Me",
        ownerType: "user",
        ownerId: userIdOwner,
        primary: true,
        admins: [userIdOwner],
        members: [],
        requests: [],
        invites: [],
      });
      await db.insertOne(collectionNames.teams, {
        id: userIdOther,
        name: "Me",
        ownerType: "user",
        ownerId: userIdOther,
        primary: true,
        admins: [userIdOther],
        members: [],
        requests: [],
        invites: [],
      });
    });

    // Helper to promisify callback-based API calls
    function _callApi<T>(
      fn: (...args: unknown[]) => void,
      socket: object,
      payload: object,
    ): Promise<T> {
      return new Promise((resolve) => {
        fn.call(socket, payload, resolve);
      });
    }

    test(
      "dropping a collection cleans up associated permissions",
      asyncTest((done) => {
        // Step 1: Create collection
        function afterCreate(data) {
          try {
            expect(data.message).toContain("Created collection");
          } catch (e) {
            return done(e);
          }

          // Step 2: Create permission for Other user
          void permissionsCreate(ctx().serverConfig).call(
            socketOwner,
            {
              permission: {
                collectionName,
                granteeType: "user",
                granteeId: userIdOther,
                types: ["read"],
              },
            },
            afterPermission,
          );
        }

        function afterPermission(data) {
          try {
            expect(data.id).toBeDefined();
          } catch (e) {
            return done(e);
          }

          // Step 3: Drop the collection
          void collectionsDrop(ctx().serverConfig).call(
            socketOwner,
            { collectionName },
            afterDrop,
          );
        }

        function afterDrop(data) {
          try {
            expect(data.message).toContain("Dropped collection");
          } catch (e) {
            return done(e);
          }

          // Step 4: Verify permissions for that collection are gone
          void permissionsList(ctx().serverConfig).call(
            socketOwner,
            { query: { collectionName } },
            afterList,
          );
        }

        function afterList(data) {
          try {
            expect(data.data).toStrictEqual([]);
            done();
          } catch (e) {
            done(e);
          }
        }

        void collectionsCreate(ctx().serverConfig).call(
          socketOwner,
          { collectionName },
          afterCreate,
        );
      }),
    );

    test(
      "dropping a collection removes the collection from list",
      asyncTest((done) => {
        function afterCreate() {
          void collectionsDrop(ctx().serverConfig).call(
            socketOwner,
            { collectionName },
            afterDrop,
          );
        }

        function afterDrop(data) {
          try {
            expect(data.message).toContain("Dropped collection");
          } catch (e) {
            return done(e);
          }

          void collectionsList(ctx().serverConfig).call(
            socketOwner,
            {},
            afterList,
          );
        }

        function afterList(data) {
          try {
            const names = (data as Record<string, unknown>).data ?? [];
            expect(names).not.toContain(collectionName);
            done();
          } catch (e) {
            done(e);
          }
        }

        void collectionsCreate(ctx().serverConfig).call(
          socketOwner,
          { collectionName },
          afterCreate,
        );
      }),
    );

    test(
      "creating a link, then dropping the collection — link still exists (known gap)",
      asyncTest((done) => {
        // This test documents current behavior: links are NOT cleaned up on collection drop
        function afterCreate() {
          // Create a link for the collection
          void linksCreate(ctx().serverConfig).call(
            socketOwner,
            {
              permission: {
                collectionName,
                types: ["read"],
              },
              description: "Test link",
            },
            afterLinkCreate,
          );
        }

        let createdLinkId: string;
        function afterLinkCreate(data) {
          try {
            expect(data.data).toBeDefined();
            createdLinkId = data.data.id;
          } catch (e) {
            return done(e);
          }

          // Drop the collection
          void collectionsDrop(ctx().serverConfig).call(
            socketOwner,
            { collectionName },
            afterDrop,
          );
        }

        function afterDrop(data) {
          try {
            expect(data.message).toContain("Dropped collection");
          } catch (e) {
            return done(e);
          }

          // Check if the link still exists — currently it does (known gap)
          void linksList(ctx().serverConfig).call(
            socketOwner,
            { query: { collectionName } },
            afterLinkList,
          );
        }

        function afterLinkList(data) {
          try {
            // NOTE: This documents a gap — links are not cleaned up when collection is dropped.
            // The link still exists pointing to a non-existent collection.
            const linkIds = (
              ((data as Record<string, unknown>).data ?? []) as Record<
                string,
                unknown
              >[]
            ).map((l) => l.id);
            expect(linkIds).toContain(createdLinkId);
            done();
          } catch (e) {
            done(e);
          }
        }

        void collectionsCreate(ctx().serverConfig).call(
          socketOwner,
          { collectionName },
          afterCreate,
        );
      }),
    );
  });
}

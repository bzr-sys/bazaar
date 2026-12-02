import { ErrorTypes } from "../errors/api.ts";
import {
  linksList,
  linksCreate,
  linksDelete,
  linksSubscribe,
} from "../api/links.ts";
import { collectionNames, getDbName } from "../db/names.ts";
import { GranteeType } from "@bzr/bazaar-types";
import type { ApiCallback, BazaarSocket } from "../types/api.ts";
import { unwrap } from "../types/result.ts";
import { getDbCases } from "./helpers/db-cases.ts";
import { useTestContext } from "./helpers/context.ts";
import { seedUserWithTeam, seedAppDB } from "./helpers/seed.ts";
import { asyncTest } from "./helpers/fixtures.ts";
import { socketCtx } from "./helpers/mocks.ts";

const testCases = getDbCases();

for (const t of testCases) {
  describe(`Links API - ${t.name}`, () => {
    const ctx = useTestContext({ factory: t.factory });

    const userId1 = "links-test-user-1";
    const userId2 = "links-test-user-2";
    const appId = "app1";
    const appId2 = "app2";

    const socket1 = socketCtx(userId1, appId);
    const socket2 = socketCtx(userId2, appId);
    const socketOtherApp = socketCtx(userId1, appId2);

    let linkId1;
    let linkId2;

    beforeEach(async () => {
      const { db, dbs } = ctx();
      await seedUserWithTeam(db, userId1, {
        name: "User One",
        handle: "userone",
        email: "user1@bazaar.test",
      });
      await seedUserWithTeam(db, userId2, {
        name: "User Two",
        handle: "usertwo",
        email: "user2@bazaar.test",
      });
      await seedAppDB(dbs, userId1, appId);

      // Create some existing links
      linkId1 = unwrap(
        await db.insertOne(collectionNames.links, {
          ownerId: userId1,
          appId: appId,
          permission: {
            collectionName: "documents",
            types: ["read", "update"],
            filter: {},
          },
          description: "Test link 1",
          limit: 5,
          users: [],
        }),
      );

      linkId2 = unwrap(
        await db.insertOne(collectionNames.links, {
          ownerId: userId1,
          appId: appId,
          permission: {
            collectionName: "photos",
            types: ["read"],
            filter: { albumId: "123" },
          },
          description: "Test link 2",
          limit: 1,
          users: [],
        }),
      );

      return;
    });

    describe("linksList", () => {
      test(
        "returns links owned by the user",
        asyncTest((done) => {
          function callback(data) {
            try {
              expect(data.error).toBeUndefined();
              expect(data.data).toBeDefined();
              expect(data.data.length).toBe(2);
              const linkIds = data.data.map((l) => l.id);
              expect(linkIds).toContain(linkId1);
              expect(linkIds).toContain(linkId2);
              done();
            } catch (error) {
              done(error);
            }
          }

          void linksList(ctx().serverConfig).call(
            socket1,
            { query: {} },
            callback,
          );
        }),
      );

      test(
        "filters by collectionName when specified",
        asyncTest((done) => {
          function callback(data) {
            try {
              expect(data.error).toBeUndefined();
              expect(data.data).toBeDefined();
              expect(data.data.length).toBe(1);
              expect(data.data[0].id).toBe(linkId1);
              expect(data.data[0].permission.collectionName).toBe("documents");
              done();
            } catch (error) {
              done(error);
            }
          }

          void linksList(ctx().serverConfig).call(
            socket1,
            { query: { collectionName: "documents" } },
            callback,
          );
        }),
      );

      test(
        "filters by permission type when specified",
        asyncTest((done) => {
          function callback(data) {
            try {
              expect(data.error).toBeUndefined();
              expect(data.data).toBeDefined();
              expect(data.data.length).toBe(1);
              expect(data.data[0].id).toBe(linkId1);
              expect(data.data[0].permission.types).toContain("update");
              done();
            } catch (error) {
              done(error);
            }
          }

          void linksList(ctx().serverConfig).call(
            socket1,
            { query: { type: "update" } },
            callback,
          );
        }),
      );

      test(
        "returns error for reserved collection names",
        asyncTest((done) => {
          function callback(data) {
            try {
              expect(data.error).toBeDefined();
              expect(data.error.message).toContain("reserved");
              done();
            } catch (error) {
              done(error);
            }
          }

          void linksList(ctx().serverConfig).call(
            socket1,
            { query: { collectionName: "_permissions" } },
            callback,
          );
        }),
      );

      test(
        "returns empty array when user has no links",
        asyncTest((done) => {
          function callback(data) {
            try {
              expect(data.error).toBeUndefined();
              expect(data.data).toEqual([]);
              done();
            } catch (error) {
              done(error);
            }
          }

          void linksList(ctx().serverConfig).call(
            socket2,
            { query: {} },
            callback,
          );
        }),
      );

      test(
        "returns validation error for invalid query",
        asyncTest((done) => {
          function callback(data) {
            try {
              expect(data.error).toBeDefined();
              expect(data.error.type).toBe(ErrorTypes.BadRequest);
              expect(data.error.message).toContain("links:list");
              done();
            } catch (error) {
              done(error);
            }
          }

          void linksList(ctx().serverConfig).call(
            socket1,
            { query: { type: "invalid-type" } },
            callback,
          );
        }),
      );
    });

    describe("linksCreate with a filtered grant", () => {
      /** userId2 may create permissions in userId1's DB for `shared` only */
      beforeEach(async () => {
        const { dbs } = ctx();
        const appDb = unwrap(await dbs.appData.open(getDbName(userId1, appId)));
        unwrap(
          await appDb.stores.permissions.insert({
            collectionName: "_permissions",
            granteeType: GranteeType.USER,
            granteeId: userId2,
            types: ["insert"],
            filter: { collectionName: "shared" },
          }),
        );
      });

      const createLink = (collectionName: string) =>
        new Promise<Parameters<ApiCallback>[0]>((resolve) => {
          void linksCreate(ctx().serverConfig).call(
            socket2,
            {
              ownerId: userId1,
              permission: { collectionName, types: ["read"] },
            },
            resolve,
          );
        });

      it("refuses a link for another collection", async () => {
        const reply = await createLink("secret");
        expect(reply.error).toStrictEqual({
          type: ErrorTypes.NoPermission,
          message: "Link permission does not match permission filter",
        });
        const links = unwrap(await ctx().dbs.stores.links.of(userId1));
        expect(
          links.filter((l) => l.permission.collectionName === "secret"),
        ).toEqual([]);
      });

      it("makes a link for the collection the grant is for", async () => {
        const reply = await createLink("shared");
        expect(reply.error).toBeUndefined();
        expect(reply.data).toMatchObject({
          ownerId: userId1,
          permission: { collectionName: "shared" },
        });
      });
    });

    describe("a filtered grant on _permissions", () => {
      /** userId2 may read and delete userId1's permissions for `shared` only */
      let sharedLinkId: string;
      beforeEach(async () => {
        const { db, dbs } = ctx();
        const appDb = unwrap(await dbs.appData.open(getDbName(userId1, appId)));
        unwrap(
          await appDb.stores.permissions.insert({
            collectionName: "_permissions",
            granteeType: GranteeType.USER,
            granteeId: userId2,
            types: ["read", "delete"],
            filter: { collectionName: "shared" },
          }),
        );
        sharedLinkId = unwrap(
          await db.insertOne(collectionNames.links, {
            ownerId: userId1,
            appId,
            permission: {
              collectionName: "shared",
              types: ["read"],
              filter: {},
            },
            description: "",
            limit: 1,
            users: [],
          }),
        );
      });

      const call = (handler, socket, payload) =>
        new Promise<Parameters<ApiCallback>[0]>((resolve) => {
          void handler(ctx().serverConfig).call(socket, payload, resolve);
        });

      it("lists only links the filter lets in", async () => {
        const reply = await call(linksList, socket2, { ownerId: userId1 });
        expect(reply.error).toBeUndefined();
        expect(reply.data.map((l) => l.id)).toEqual([sharedLinkId]);
      });

      it("sends only changes to links the filter lets in", async () => {
        const emitted: { newDoc?: { id: string } }[] = [];
        const socket = {
          id: "links-sub-socket",
          userId: userId2,
          appId,
          changefeeds: {},
          nsp: { adapter: { rooms: new Map() }, sockets: new Map() },
          emit: (_handle: string, changes) => emitted.push(changes),
        } as unknown as BazaarSocket;
        const reply = await call(linksSubscribe, socket, { ownerId: userId1 });
        expect(reply.error).toBeUndefined();

        const { stores } = ctx().dbs;
        const permission = (collectionName: string) => ({
          collectionName,
          types: ["read"],
          filter: {},
        });
        const base = { ownerId: userId1, appId, limit: 1, users: [] };
        const secretId = unwrap(
          await stores.links.insert({
            ...base,
            permission: permission("secret"),
          }),
        );
        const sharedId = unwrap(
          await stores.links.insert({
            ...base,
            permission: permission("shared"),
          }),
        );
        await vi.waitFor(() =>
          expect(emitted.map((c) => c.newDoc?.id)).toContain(sharedId),
        );
        expect(emitted.map((c) => c.newDoc?.id)).not.toContain(secretId);
        socket.changefeeds[reply.data].close();
      });

      it("refuses to delete a link the filter doesn't let in", async () => {
        const reply = await call(linksDelete, socket2, { linkId: linkId1 });
        expect(reply.error).toStrictEqual({
          type: ErrorTypes.NoPermission,
          message: "Link permission does not match permission filter",
        });
        expect(
          unwrap(await ctx().dbs.stores.links.getById(linkId1)),
        ).not.toBeNull();
      });

      it("deletes a link the filter lets in", async () => {
        const reply = await call(linksDelete, socket2, {
          linkId: sharedLinkId,
        });
        expect(reply.error).toBeUndefined();
        expect(
          unwrap(await ctx().dbs.stores.links.getById(sharedLinkId)),
        ).toBeNull();
      });
    });

    describe("linksCreate", () => {
      test(
        "creates link with valid permission template",
        asyncTest((done) => {
          const payload = {
            permission: {
              collectionName: "tasks",
              types: ["read", "insert"],
            },
          };

          function callback(data) {
            try {
              expect(data.error).toBeUndefined();
              expect(data.data).toBeDefined();
              expect(data.data.id).toBeDefined();
              expect(data.data.permission.collectionName).toBe("tasks");
              expect(data.data.permission.types).toEqual(["read", "insert"]);
              expect(data.data.ownerId).toBe(userId1);
              expect(data.data.appId).toBe(appId);
              done();
            } catch (error) {
              done(error);
            }
          }

          void linksCreate(ctx().serverConfig).call(socket1, payload, callback);
        }),
      );

      test(
        "sets default description to empty string",
        asyncTest((done) => {
          const payload = {
            permission: {
              collectionName: "tasks",
              types: ["read"],
            },
          };

          function callback(data) {
            try {
              expect(data.error).toBeUndefined();
              expect(data.data.description).toBe("");
              done();
            } catch (error) {
              done(error);
            }
          }

          void linksCreate(ctx().serverConfig).call(socket1, payload, callback);
        }),
      );

      test(
        "sets default limit to 1",
        asyncTest((done) => {
          const payload = {
            permission: {
              collectionName: "tasks",
              types: ["read"],
            },
          };

          function callback(data) {
            try {
              expect(data.error).toBeUndefined();
              expect(data.data.limit).toBe(1);
              done();
            } catch (error) {
              done(error);
            }
          }

          void linksCreate(ctx().serverConfig).call(socket1, payload, callback);
        }),
      );

      test(
        "initializes users array as empty",
        asyncTest((done) => {
          const payload = {
            permission: {
              collectionName: "tasks",
              types: ["read"],
            },
          };

          function callback(data) {
            try {
              expect(data.error).toBeUndefined();
              expect(data.data.users).toEqual([]);
              done();
            } catch (error) {
              done(error);
            }
          }

          void linksCreate(ctx().serverConfig).call(socket1, payload, callback);
        }),
      );

      test(
        "returns error for reserved collection names",
        asyncTest((done) => {
          const payload = {
            permission: {
              collectionName: "_permissions",
              types: ["read"],
            },
          };

          function callback(data) {
            try {
              expect(data.error).toBeDefined();
              expect(data.error.message).toContain("reserved");
              done();
            } catch (error) {
              done(error);
            }
          }

          void linksCreate(ctx().serverConfig).call(socket1, payload, callback);
        }),
      );

      test(
        "returns validation error for missing required fields - collectionName",
        asyncTest((done) => {
          const payload = {
            permission: {
              types: ["read"],
            },
          };

          function callback(data) {
            try {
              expect(data.error).toBeDefined();
              expect(data.error.type).toBe(ErrorTypes.BadRequest);
              expect(data.error.message).toContain("links:create");
              done();
            } catch (error) {
              done(error);
            }
          }

          void linksCreate(ctx().serverConfig).call(socket1, payload, callback);
        }),
      );

      test(
        "returns validation error for missing required fields - types",
        asyncTest((done) => {
          const payload = {
            permission: {
              collectionName: "tasks",
            },
          };

          function callback(data) {
            try {
              expect(data.error).toBeDefined();
              expect(data.error.type).toBe(ErrorTypes.BadRequest);
              done();
            } catch (error) {
              done(error);
            }
          }

          void linksCreate(ctx().serverConfig).call(socket1, payload, callback);
        }),
      );

      test(
        "accepts custom description and limit",
        asyncTest((done) => {
          const payload = {
            permission: {
              collectionName: "tasks",
              types: ["read"],
            },
            description: "My custom link",
            limit: 10,
          };

          function callback(data) {
            try {
              expect(data.error).toBeUndefined();
              expect(data.data.description).toBe("My custom link");
              expect(data.data.limit).toBe(10);
              done();
            } catch (error) {
              done(error);
            }
          }

          void linksCreate(ctx().serverConfig).call(socket1, payload, callback);
        }),
      );

      test(
        "accepts filter in permission",
        asyncTest((done) => {
          const payload = {
            permission: {
              collectionName: "tasks",
              types: ["read"],
              filter: { status: "public" },
            },
          };

          function callback(data) {
            try {
              expect(data.error).toBeUndefined();
              expect(data.data.permission.filter).toEqual({ status: "public" });
              done();
            } catch (error) {
              done(error);
            }
          }

          void linksCreate(ctx().serverConfig).call(socket1, payload, callback);
        }),
      );
    });

    describe("linksDelete", () => {
      test(
        "deletes link successfully",
        asyncTest((done) => {
          function callback(data) {
            try {
              expect(data.error).toBeUndefined();
              expect(data.message).toBe("Deleted link successfully");
              done();
            } catch (error) {
              done(error);
            }
          }

          void linksDelete(ctx().serverConfig).call(
            socket1,
            { linkId: linkId1 },
            callback,
          );
        }),
      );

      test(
        "returns error when link not found",
        asyncTest((done) => {
          function callback(data) {
            try {
              expect(data.error).toBeDefined();
              expect(data.error.type).toBe(ErrorTypes.BadRequest);
              expect(data.error.message).toBe("Could not find this link.");
              done();
            } catch (error) {
              done(error);
            }
          }

          void linksDelete(ctx().serverConfig).call(
            socket1,
            { linkId: "non-existent-link-id" },
            callback,
          );
        }),
      );

      test(
        "returns error when link belongs to different app",
        asyncTest((done) => {
          function callback(data) {
            try {
              expect(data.error).toBeDefined();
              expect(data.error.type).toBe(ErrorTypes.BadRequest);
              expect(data.error.message).toBe("Could not find this link.");
              done();
            } catch (error) {
              done(error);
            }
          }

          // socketOtherApp has a different appId
          void linksDelete(ctx().serverConfig).call(
            socketOtherApp,
            { linkId: linkId1 },
            callback,
          );
        }),
      );

      test(
        "returns validation error for missing linkId",
        asyncTest((done) => {
          function callback(data) {
            try {
              expect(data.error).toBeDefined();
              expect(data.error.type).toBe(ErrorTypes.BadRequest);
              expect(data.error.message).toContain("links:delete");
              done();
            } catch (error) {
              done(error);
            }
          }

          void linksDelete(ctx().serverConfig).call(socket1, {}, callback);
        }),
      );

      test(
        "verifies link is deleted from database",
        asyncTest((done) => {
          function deleteCallback(data) {
            try {
              expect(data.error).toBeUndefined();

              // Verify link no longer exists
              function listCallback(listData) {
                try {
                  expect(listData.error).toBeUndefined();
                  const linkIds = listData.data.map((l) => l.id);
                  expect(linkIds).not.toContain(linkId1);
                  expect(linkIds).toContain(linkId2); // Other link still exists
                  done();
                } catch (error) {
                  done(error);
                }
              }

              void linksList(ctx().serverConfig).call(
                socket1,
                { query: {} },
                listCallback,
              );
            } catch (error) {
              done(error);
            }
          }

          void linksDelete(ctx().serverConfig).call(
            socket1,
            { linkId: linkId1 },
            deleteCallback,
          );
        }),
      );
    });
  });
}

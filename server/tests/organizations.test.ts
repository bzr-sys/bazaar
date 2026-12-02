import { ErrorTypes } from "../errors/api.ts";
import { organizationsGet, organizationsList } from "../api/organizations.ts";
import { collectionNames } from "../db/names.ts";
import { getDbCases } from "./helpers/db-cases.ts";
import { useTestContext } from "./helpers/context.ts";
import { asyncTest } from "./helpers/fixtures.ts";

const testCases = getDbCases();

for (const t of testCases) {
  describe(`Organizations API - ${t.name}`, () => {
    const ctx = useTestContext({ factory: t.factory });

    const userId1 = "orgs-test-user-1";
    const userId2 = "orgs-test-user-2";
    const userId3 = "orgs-test-user-3";
    const orgId1 = "orgs-test-org-1";
    const orgId2 = "orgs-test-org-2";
    const appId = "app1";

    const socket1 = {
      userId: userId1,
      appId,
    };
    const socket2 = {
      userId: userId2,
      appId,
    };
    const socket3 = {
      userId: userId3,
      appId,
    };

    beforeEach(async () => {
      const { db } = ctx();

      // Create users
      await db.insertOne(collectionNames.users, {
        id: userId1,
        name: "User One",
        handle: "userone",
        email: "user1@bazaar.test",
      });
      await db.insertOne(collectionNames.users, {
        id: userId2,
        name: "User Two",
        handle: "usertwo",
        email: "user2@bazaar.test",
      });
      await db.insertOne(collectionNames.users, {
        id: userId3,
        name: "User Three",
        handle: "userthree",
        email: "user3@bazaar.test",
      });

      // Create organizations
      await db.insertOne(collectionNames.organizations, {
        id: orgId1,
        name: "Test Org One",
        handle: "testorg1",
        admins: [userId1],
      });
      await db.insertOne(collectionNames.organizations, {
        id: orgId2,
        name: "Test Org Two",
        handle: "testorg2",
        admins: [userId2],
        // No subscription
      });
      // The handle claims, which orgs are found by
      for (const [id, ownerId] of [
        ["testorg1", orgId1],
        ["testorg2", orgId2],
      ]) {
        await db.insertOne(collectionNames.handles, {
          id,
          ownerId,
          ownerType: "org",
        });
      }

      // Create primary teams for orgs
      await db.insertOne(collectionNames.teams, {
        id: "org1-team",
        name: "Org One Team",
        ownerType: "org",
        ownerId: orgId1,
        primary: true,
        admins: [userId1],
        members: [userId2],
        requests: [],
        invites: [],
      });
      await db.insertOne(collectionNames.teams, {
        id: "org2-team",
        name: "Org Two Team",
        ownerType: "org",
        ownerId: orgId2,
        primary: true,
        admins: [userId2],
        members: [],
        requests: [],
        invites: [],
      });

      return;
    });

    describe("organizationsGet", () => {
      test(
        "returns an admin the org's admins",
        asyncTest((done) => {
          const { serverConfig } = ctx();
          function callback(data) {
            try {
              expect(data.error).toBeUndefined();
              expect(data.data).toBeDefined();
              expect(data.data.id).toBe(orgId1);
              expect(data.data.name).toBe("Test Org One");
              expect(data.data.handle).toBe("testorg1");
              expect(data.data.admins).toEqual([userId1]);
              expect(data.data.subscription).toBeUndefined();
              done();
            } catch (error) {
              done(error);
            }
          }

          void organizationsGet(serverConfig).call(
            socket1,
            { orgId: orgId1 },
            callback,
          );
        }),
      );

      test(
        "returns limited org info when user is not admin",
        asyncTest((done) => {
          const { serverConfig } = ctx();
          function callback(data) {
            try {
              expect(data.error).toBeUndefined();
              expect(data.data).toBeDefined();
              expect(data.data.id).toBe(orgId1);
              expect(data.data.name).toBe("Test Org One");
              expect(data.data.handle).toBe("testorg1");
              // Should NOT have admins or subscription for non-admin
              expect(data.data.admins).toBeUndefined();
              expect(data.data.subscription).toBeUndefined();
              done();
            } catch (error) {
              done(error);
            }
          }

          void organizationsGet(serverConfig).call(
            socket3,
            { orgId: orgId1 },
            callback,
          );
        }),
      );

      test(
        "returns error when neither orgId nor handle provided",
        asyncTest((done) => {
          const { serverConfig } = ctx();
          function callback(data) {
            try {
              expect(data.error).toBeDefined();
              expect(data.error.type).toBe(ErrorTypes.BadRequest);
              expect(data.error.message).toBe(
                "Need to specify an orgId or handle",
              );
              done();
            } catch (error) {
              done(error);
            }
          }

          void organizationsGet(serverConfig).call(socket1, {}, callback);
        }),
      );

      test(
        "returns error when org does not exist by ID",
        asyncTest((done) => {
          const { serverConfig } = ctx();
          function callback(data) {
            try {
              expect(data.error).toBeDefined();
              expect(data.error.type).toBe(ErrorTypes.OrgDoesNotExist);
              expect(data.error.message).toBe(
                "Requested org ID does not exist.",
              );
              done();
            } catch (error) {
              done(error);
            }
          }

          void organizationsGet(serverConfig).call(
            socket1,
            { orgId: "non-existent-org" },
            callback,
          );
        }),
      );

      test(
        "returns error when org does not exist by handle",
        asyncTest((done) => {
          const { serverConfig } = ctx();
          function callback(data) {
            try {
              expect(data.error).toBeDefined();
              expect(data.error.type).toBe(ErrorTypes.OrgDoesNotExist);
              expect(data.error.message).toBe(
                "Requested org handle does not exist.",
              );
              done();
            } catch (error) {
              done(error);
            }
          }

          void organizationsGet(serverConfig).call(
            socket1,
            { handle: "nonexistenthandle" },
            callback,
          );
        }),
      );

      test(
        "can get org by handle",
        asyncTest((done) => {
          const { serverConfig } = ctx();
          function callback(data) {
            try {
              expect(data.error).toBeUndefined();
              expect(data.data).toBeDefined();
              expect(data.data.id).toBe(orgId1);
              expect(data.data.handle).toBe("testorg1");
              done();
            } catch (error) {
              done(error);
            }
          }

          void organizationsGet(serverConfig).call(
            socket1,
            { handle: "testorg1" },
            callback,
          );
        }),
      );

      test(
        "returns validation error for invalid payload",
        asyncTest((done) => {
          const { serverConfig } = ctx();
          function callback(data) {
            try {
              expect(data.error).toBeDefined();
              expect(data.error.type).toBe(ErrorTypes.BadRequest);
              expect(data.error.message).toContain("organizations:get");
              done();
            } catch (error) {
              done(error);
            }
          }

          void organizationsGet(serverConfig).call(
            socket1,
            { orgId: 12345 },
            callback,
          ); // Should be string
        }),
      );
    });

    describe("organizationsList", () => {
      test(
        "returns orgs where user is team admin",
        asyncTest((done) => {
          const { serverConfig } = ctx();
          function callback(data) {
            try {
              expect(data.error).toBeUndefined();
              expect(data.data).toBeDefined();
              const orgIds = data.data.map((o) => o.id);
              expect(orgIds).toContain(orgId1);
              done();
            } catch (error) {
              done(error);
            }
          }

          void organizationsList(serverConfig).call(socket1, {}, callback);
        }),
      );

      test(
        "returns orgs where user is team member",
        asyncTest((done) => {
          const { serverConfig } = ctx();
          // userId2 is member of org1's team
          function callback(data) {
            try {
              expect(data.error).toBeUndefined();
              expect(data.data).toBeDefined();
              const orgIds = data.data.map((o) => o.id);
              expect(orgIds).toContain(orgId1); // Member of org1's team
              expect(orgIds).toContain(orgId2); // Admin of org2's team
              done();
            } catch (error) {
              done(error);
            }
          }

          void organizationsList(serverConfig).call(socket2, {}, callback);
        }),
      );

      test(
        "includes primaryTeam with each org",
        asyncTest((done) => {
          const { serverConfig } = ctx();
          function callback(data) {
            try {
              expect(data.error).toBeUndefined();
              const org = data.data.find((o) => o.id === orgId1);
              expect(org).toBeDefined();
              expect(org.primaryTeam).toBeDefined();
              expect(org.primaryTeam.id).toBe("org1-team");
              expect(org.primaryTeam.primary).toBe(true);
              expect(org.primaryTeam.ownerType).toBe("org");
              done();
            } catch (error) {
              done(error);
            }
          }

          void organizationsList(serverConfig).call(socket1, {}, callback);
        }),
      );

      test(
        "returns empty array when user has no orgs",
        asyncTest((done) => {
          const { serverConfig } = ctx();
          function callback(data) {
            try {
              expect(data.error).toBeUndefined();
              expect(data.data).toEqual([]);
              done();
            } catch (error) {
              done(error);
            }
          }

          void organizationsList(serverConfig).call(socket3, {}, callback);
        }),
      );

      test(
        "includes admins array in response",
        asyncTest((done) => {
          const { serverConfig } = ctx();
          function callback(data) {
            try {
              expect(data.error).toBeUndefined();
              const org = data.data.find((o) => o.id === orgId1);
              expect(org.admins).toEqual([userId1]);
              done();
            } catch (error) {
              done(error);
            }
          }

          void organizationsList(serverConfig).call(socket1, {}, callback);
        }),
      );
    });
  });
}

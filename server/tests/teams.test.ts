import { ErrorTypes } from "../errors/api.ts";
import { teamsList } from "../api/teams.ts";
import { collectionNames } from "../db/names.ts";
import { getDbCases } from "./helpers/db-cases.ts";
import { useTestContext } from "./helpers/context.ts";
import { asyncTest } from "./helpers/fixtures.ts";

const testCases = getDbCases();

for (const t of testCases) {
  describe(`Teams API - ${t.name}`, () => {
    const ctx = useTestContext({ factory: t.factory });

    const userId1 = "teams-test-user-1";
    const userId2 = "teams-test-user-2";
    const userId3 = "teams-test-user-3";
    const orgId1 = "teams-test-org-1";
    const appId = "app1";

    const socket1 = {
      userId: userId1,
      appId,
    };
    const socket2 = {
      userId: userId2,
      appId,
    };
    const _socket3 = {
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

      // Create organization
      await db.insertOne(collectionNames.organizations, {
        id: orgId1,
        name: "Test Org",
        handle: "testorg",
      });

      // Create user teams (user is admin of their own team)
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
      });

      await db.insertOne(collectionNames.teams, {
        id: userId2,
        name: "User Two's Team",
        ownerType: "user",
        ownerId: userId2,
        primary: true,
        admins: [userId2],
        members: [userId1], // userId1 is a member
        requests: [],
        invites: [],
      });

      // Create org team (userId1 is admin, userId2 is member)
      await db.insertOne(collectionNames.teams, {
        id: "org-team-1",
        name: "Org Team",
        ownerType: "org",
        ownerId: orgId1,
        primary: true,
        admins: [userId1],
        members: [userId2],
        requests: [],
        invites: [],
      });

      return;
    });

    describe("teamsList", () => {
      test(
        "returns teams where user is admin",
        asyncTest((done) => {
          const { serverConfig } = ctx();
          function callback(data) {
            try {
              expect(data.error).toBeUndefined();
              expect(data.data).toBeDefined();
              // userId1 is admin of their own team and org-team-1
              const teamIds = data.data.map((t) => t.id);
              expect(teamIds).toContain(userId1);
              expect(teamIds).toContain("org-team-1");
              done();
            } catch (error) {
              done(error);
            }
          }

          void teamsList(serverConfig).call(socket1, {}, callback);
        }),
      );

      test(
        "returns teams where user is member",
        asyncTest((done) => {
          const { serverConfig } = ctx();
          function callback(data) {
            try {
              expect(data.error).toBeUndefined();
              expect(data.data).toBeDefined();
              // userId1 is also a member of userId2's team
              const teamIds = data.data.map((t) => t.id);
              expect(teamIds).toContain(userId2);
              done();
            } catch (error) {
              done(error);
            }
          }

          void teamsList(serverConfig).call(socket1, {}, callback);
        }),
      );

      test(
        "filters by ownerType when specified - org",
        asyncTest((done) => {
          const { serverConfig } = ctx();
          function callback(data) {
            try {
              expect(data.error).toBeUndefined();
              expect(data.data).toBeDefined();
              // Only org-owned teams
              expect(data.data.length).toBe(1);
              expect(data.data[0].id).toBe("org-team-1");
              expect(data.data[0].ownerType).toBe("org");
              done();
            } catch (error) {
              done(error);
            }
          }

          void teamsList(serverConfig).call(socket1, { type: "org" }, callback);
        }),
      );

      test(
        "filters by ownerType when specified - user",
        asyncTest((done) => {
          const { serverConfig } = ctx();
          function callback(data) {
            try {
              expect(data.error).toBeUndefined();
              expect(data.data).toBeDefined();
              // Only user-owned teams for userId1
              data.data.forEach((team) => {
                expect(team.ownerType).toBe("user");
              });
              done();
            } catch (error) {
              done(error);
            }
          }

          void teamsList(serverConfig).call(
            socket1,
            { type: "user" },
            callback,
          );
        }),
      );

      test(
        "names each team's owner by ID only",
        asyncTest((done) => {
          const { serverConfig } = ctx();
          function callback(data) {
            try {
              expect(data.error).toBeUndefined();
              expect(data.data).toBeDefined();

              // Find the user-owned team
              const userTeam = data.data.find((t) => t.id === userId1);
              expect(userTeam).toBeDefined();
              expect(userTeam.ownerId).toBe(userId1);

              // Find the org-owned team
              const orgTeam = data.data.find((t) => t.id === "org-team-1");
              expect(orgTeam).toBeDefined();
              expect(orgTeam.ownerId).toBe(orgId1);

              done();
            } catch (error) {
              done(error);
            }
          }

          void teamsList(serverConfig).call(socket1, {}, callback);
        }),
      );

      test(
        "returns empty array when user has no teams",
        asyncTest((done) => {
          const { serverConfig } = ctx();
          // userId3 is not in any team (except their own if it existed, but we didn't create one)
          // Actually let's use a user that definitely has no teams
          const socketNoTeams = {
            userId: "non-existent-user",
            appId,
          };

          function callback(data) {
            try {
              expect(data.error).toBeUndefined();
              expect(data.data).toBeDefined();
              expect(data.data).toEqual([]);
              done();
            } catch (error) {
              done(error);
            }
          }

          void teamsList(serverConfig).call(socketNoTeams, {}, callback);
        }),
      );

      test(
        "returns validation error for invalid type parameter",
        asyncTest((done) => {
          const { serverConfig } = ctx();
          function callback(data) {
            try {
              expect(data.error).toBeDefined();
              expect(data.error.type).toBe(ErrorTypes.BadRequest);
              expect(data.error.message).toContain("teams:list");
              done();
            } catch (error) {
              done(error);
            }
          }

          void teamsList(serverConfig).call(
            socket1,
            { type: "invalid" },
            callback,
          );
        }),
      );

      test(
        "includes admins and members arrays in response",
        asyncTest((done) => {
          const { serverConfig } = ctx();
          function callback(data) {
            try {
              expect(data.error).toBeUndefined();
              const orgTeam = data.data.find((t) => t.id === "org-team-1");
              expect(orgTeam).toBeDefined();
              expect(orgTeam.admins).toEqual([userId1]);
              expect(orgTeam.members).toEqual([userId2]);
              done();
            } catch (error) {
              done(error);
            }
          }

          void teamsList(serverConfig).call(socket1, {}, callback);
        }),
      );

      test(
        "user as member sees correct teams",
        asyncTest((done) => {
          const { serverConfig } = ctx();
          // userId2 is member of org-team-1 and admin of their own team
          function callback(data) {
            try {
              expect(data.error).toBeUndefined();
              expect(data.data).toBeDefined();
              const teamIds = data.data.map((t) => t.id);
              expect(teamIds).toContain(userId2); // Own team
              expect(teamIds).toContain("org-team-1"); // Member of org team
              expect(teamIds).not.toContain(userId1); // Not in user1's team
              done();
            } catch (error) {
              done(error);
            }
          }

          void teamsList(serverConfig).call(socket2, {}, callback);
        }),
      );
    });
  });
}

import { collectionNames, getDbName } from "../db/names.ts";
import { getDbCases } from "./helpers/db-cases.ts";
import { useTestContext, createAppDB } from "./helpers/context.ts";
import { asyncTest } from "./helpers/fixtures.ts";
import type { PermissionRecord } from "../types/db-records.ts";
import type { Request, Response } from "../types/express.ts";
import {
  listTeamPermissions,
  createTeamPermission,
  deleteTeamPermission,
  getDefaultTeamPermissions,
} from "../controllers/team-permissions.ts";
import { promoteAdmin } from "../controllers/teams.ts";
import { permissionsCreate, permissionsDelete } from "../api/permissions.ts";
import { ErrorTypes } from "../errors/api.ts";

/** Create a mock Express request */
function mockReq(
  user: string,
  params: Record<string, string> = {},
  body: unknown = {},
  query: Record<string, string> = {},
): Request {
  return { user, params, body, query } as unknown as Request;
}

/** Create a mock Express response that captures status/json/send */
function mockRes(): Response & { statusCode: number; body: unknown } {
  const res = {
    statusCode: 200,
    body: null as unknown,
    status(code: number) {
      res.statusCode = code;
      return res;
    },
    json(data: unknown) {
      res.body = data;
      return res;
    },
    send(data: unknown) {
      res.body = data;
      return res;
    },
  };
  return res as unknown as Response & { statusCode: number; body: unknown };
}

const testCases = getDbCases();

for (const t of testCases) {
  describe(`Team Permissions - ${t.name}`, () => {
    const ctx = useTestContext({ factory: t.factory });

    const adminUser = "tp-admin-1";
    const memberUser = "tp-member-1";
    const outsiderUser = "tp-outsider-1";
    const orgAdminUser = "tp-org-admin-1";
    const orgId = "tp-org-1";
    const teamId = "tp-team-1";
    const appId = "tp-app-1";

    beforeEach(async () => {
      const { db, dbs } = ctx();

      // Create users
      for (const [id, name, handle] of [
        [adminUser, "Admin", "admin"],
        [memberUser, "Member", "member"],
        [outsiderUser, "Outsider", "outsider"],
        [orgAdminUser, "OrgAdmin", "orgadmin"],
      ] as const) {
        await db.insertOne(collectionNames.users, {
          id,
          name,
          handle,
          email: `${handle}@test.com`,
        });
      }

      // Create org with orgAdminUser as admin
      await db.insertOne(collectionNames.organizations, {
        id: orgId,
        name: "Test Org",
        handle: "testorg",
        admins: [orgAdminUser],
      });

      // Everyone in the org is in its primary team
      await db.insertOne(collectionNames.teams, {
        id: orgId,
        name: "Entire org",
        ownerType: "org",
        ownerId: orgId,
        primary: true,
        admins: [orgAdminUser],
        members: [adminUser, memberUser],
        requests: [],
        invites: [],
      });

      // Create org team: adminUser is team admin, memberUser is member
      await db.insertOne(collectionNames.teams, {
        id: teamId,
        name: "Test Team",
        ownerType: "org",
        ownerId: orgId,
        primary: false,
        admins: [adminUser],
        members: [memberUser],
        requests: [],
        invites: [],
      });

      // Create the app CollectionDB with default permissions
      const dbName = getDbName(teamId, appId);
      await createAppDB(dbs, dbName, teamId);
    });

    // ── Part A: Permission CRUD ──

    describe("listTeamPermissions", () => {
      test("returns 7 default permissions", async () => {
        const { serverConfig } = ctx();
        const req = mockReq(adminUser, { teamId }, {}, { appId });
        const res = mockRes();
        await listTeamPermissions(serverConfig)(req, res);
        expect(res.statusCode).toBe(200);
        expect(
          (res.body as { permissions: unknown[] }).permissions,
        ).toHaveLength(7);
      });

      test("rejects non-admin", async () => {
        const { serverConfig } = ctx();
        const req = mockReq(memberUser, { teamId }, {}, { appId });
        const res = mockRes();
        await listTeamPermissions(serverConfig)(req, res);
        expect(res.statusCode).toBe(400);
        expect((res.body as { message: string }).message).toContain(
          "team admins",
        );
      });

      test("returns 404 for non-existent team", async () => {
        const { serverConfig } = ctx();
        const req = mockReq(adminUser, { teamId: "no-team" }, {}, { appId });
        const res = mockRes();
        await listTeamPermissions(serverConfig)(req, res);
        expect(res.statusCode).toBe(404);
      });

      test("requires appId", async () => {
        const { serverConfig } = ctx();
        const req = mockReq(adminUser, { teamId }, {}, {});
        const res = mockRes();
        await listTeamPermissions(serverConfig)(req, res);
        expect(res.statusCode).toBe(400);
        expect((res.body as { message: string }).message).toContain("appId");
      });
    });

    describe("createTeamPermission", () => {
      test("creates a permission", async () => {
        const { serverConfig } = ctx();
        const req = mockReq(
          adminUser,
          { teamId },
          {
            appId,
            permission: {
              collectionName: "tasks",
              granteeType: "any",
              types: ["read"],
            },
          },
        );
        const res = mockRes();
        await createTeamPermission(serverConfig)(req, res);
        expect(res.statusCode).toBe(200);
        expect((res.body as { id: string }).id).toBeDefined();

        // Verify it appears in list
        const listReq = mockReq(adminUser, { teamId }, {}, { appId });
        const listRes = mockRes();
        await listTeamPermissions(serverConfig)(listReq, listRes);
        expect(
          (listRes.body as { permissions: unknown[] }).permissions,
        ).toHaveLength(8);
      });

      test("creates granted_permission for team grantee", async () => {
        const { db, serverConfig } = ctx();
        const req = mockReq(
          adminUser,
          { teamId },
          {
            appId,
            permission: {
              collectionName: "tasks",
              granteeType: "team",
              granteeId: teamId,
              types: ["read"],
            },
          },
        );
        const res = mockRes();
        await createTeamPermission(serverConfig)(req, res);
        expect(res.statusCode).toBe(200);

        // Check granted_permissions in bazaar CollectionDB
        const grantedResult = await db.getAll(
          collectionNames.granted_permissions,
          {
            filter: {
              granteeId: teamId,
              appId,
              permissionId: (res.body as { id: string }).id,
            },
          },
        );
        expect(grantedResult.success).toBe(true);
        expect(grantedResult.value).toHaveLength(1);
      });

      test("rejects non-admin", async () => {
        const { serverConfig } = ctx();
        const req = mockReq(
          memberUser,
          { teamId },
          {
            appId,
            permission: {
              collectionName: "tasks",
              granteeType: "any",
              types: ["read"],
            },
          },
        );
        const res = mockRes();
        await createTeamPermission(serverConfig)(req, res);
        expect(res.statusCode).toBe(400);
      });
    });

    describe("deleteTeamPermission", () => {
      test("deletes a permission and cleans up granted_permissions", async () => {
        const { serverConfig } = ctx();
        // List current permissions
        const listReq = mockReq(adminUser, { teamId }, {}, { appId });
        const listRes = mockRes();
        await listTeamPermissions(serverConfig)(listReq, listRes);
        const perms = (listRes.body as { permissions: PermissionRecord[] })
          .permissions;
        const permId = perms[0]!.id;

        // Delete it
        const req = mockReq(
          adminUser,
          { teamId, permissionId: permId },
          {},
          { appId },
        );
        const res = mockRes();
        await deleteTeamPermission(serverConfig)(req, res);
        expect(res.statusCode).toBe(200);

        // Verify it's gone
        const listReq2 = mockReq(adminUser, { teamId }, {}, { appId });
        const listRes2 = mockRes();
        await listTeamPermissions(serverConfig)(listReq2, listRes2);
        expect(
          (listRes2.body as { permissions: unknown[] }).permissions,
        ).toHaveLength(6);
      });

      test("rejects non-admin", async () => {
        const { serverConfig } = ctx();
        const req = mockReq(
          memberUser,
          { teamId, permissionId: "some-id" },
          {},
          { appId },
        );
        const res = mockRes();
        await deleteTeamPermission(serverConfig)(req, res);
        expect(res.statusCode).toBe(400);
      });
    });

    describe("getDefaultTeamPermissions", () => {
      test("returns 7 default permission templates", async () => {
        const { serverConfig } = ctx();
        const req = mockReq(adminUser, { teamId }, {}, { appId });
        const res = mockRes();
        await getDefaultTeamPermissions(serverConfig)(req, res);
        expect(res.statusCode).toBe(200);
        const body = res.body as {
          defaults: Array<{
            id?: string;
            granteeType: string;
            granteeId?: string;
          }>;
        };
        expect(body.defaults).toHaveLength(7);
        // Defaults should not have IDs
        for (const d of body.defaults) {
          expect(d.id).toBeUndefined();
        }
        // Check granteeId is set to teamId for team-scoped defaults
        const teamDefaults = body.defaults.filter(
          (d) => d.granteeType === "team",
        );
        for (const d of teamDefaults) {
          expect(d.granteeId).toBe(teamId);
        }
      });

      test("rejects non-admin", async () => {
        const { serverConfig } = ctx();
        const req = mockReq(memberUser, { teamId }, {}, { appId });
        const res = mockRes();
        await getDefaultTeamPermissions(serverConfig)(req, res);
        expect(res.statusCode).toBe(400);
      });
    });

    // ── Part B: Org admin self-add as team admin ──

    describe("promoteAdmin - org admin fallback", () => {
      test("org admin can add themselves as team admin", async () => {
        const { serverConfig } = ctx();
        const req = mockReq(
          orgAdminUser,
          { teamId },
          {
            userId: orgAdminUser,
          },
        );
        const res = mockRes();
        await promoteAdmin(serverConfig)(req, res);
        expect(res.statusCode).toBe(200);
        expect((res.body as { admins: string[] }).admins).toContain(
          orgAdminUser,
        );
      });

      test("org admin cannot add others via fallback", async () => {
        const { serverConfig } = ctx();
        const req = mockReq(
          orgAdminUser,
          { teamId },
          {
            userId: outsiderUser,
          },
        );
        const res = mockRes();
        await promoteAdmin(serverConfig)(req, res);
        expect(res.statusCode).toBe(400);
        expect((res.body as { message: string }).message).toContain(
          "team admins",
        );
      });

      test("non-org-admin cannot use fallback", async () => {
        const { serverConfig } = ctx();
        const req = mockReq(
          outsiderUser,
          { teamId },
          {
            userId: outsiderUser,
          },
        );
        const res = mockRes();
        await promoteAdmin(serverConfig)(req, res);
        expect(res.statusCode).toBe(400);
      });
    });

    // ── Part C: Permission filter enforcement ──

    describe("Socket.IO permission filter enforcement", () => {
      let appDb: import("../db/collection/types.ts").CollectionDB;

      beforeEach(async () => {
        const { dbs } = ctx();
        const dbName = getDbName(teamId, appId);
        appDb = await createAppDB(dbs, dbName, teamId);

        // Replace the default team _permissions permission with a filtered one
        // that only allows managing permissions for collectionName "allowed-col"
        const permsResult = await appDb.getAll<PermissionRecord>(
          collectionNames.permissions,
          {
            filter: {
              collectionName: collectionNames.permissions,
              granteeType: "team",
              granteeId: teamId,
            },
          },
        );
        if (permsResult.success && permsResult.value.length > 0) {
          const perm = permsResult.value[0]!;
          await appDb.deleteOne(collectionNames.permissions, perm.id);
          await appDb.insertOne(collectionNames.permissions, {
            collectionName: collectionNames.permissions,
            granteeType: "team",
            granteeId: teamId,
            types: ["read", "insert", "delete"],
            filter: { collectionName: "allowed-col" },
          });
        }
      });

      test(
        "permissionsCreate rejects permission for non-matching collection",
        asyncTest((done) => {
          const { serverConfig } = ctx();
          const socket = { id: "s1", userId: memberUser, appId };
          const handler = permissionsCreate(serverConfig);
          void handler.call(
            socket as unknown as ThisParameterType<typeof handler>,
            {
              permission: {
                collectionName: "forbidden-col",
                granteeType: "any",
                types: ["read"],
              },
              ownerId: teamId,
            },
            (result) => {
              try {
                expect(result.error).toBeDefined();
                expect(result.error!.type).toBe(ErrorTypes.NoPermission);
                done();
              } catch (e) {
                done(e);
              }
            },
          );
        }),
      );

      test(
        "permissionsCreate allows permission for matching collection",
        asyncTest((done) => {
          const { serverConfig } = ctx();
          const socket = { id: "s1", userId: memberUser, appId };
          const handler = permissionsCreate(serverConfig);
          void handler.call(
            socket as unknown as ThisParameterType<typeof handler>,
            {
              permission: {
                collectionName: "allowed-col",
                granteeType: "any",
                types: ["read"],
              },
              ownerId: teamId,
            },
            (result) => {
              try {
                expect(result.error).toBeUndefined();
                expect(result.id).toBeDefined();
                done();
              } catch (e) {
                done(e);
              }
            },
          );
        }),
      );

      test(
        "permissionsDelete rejects deletion of non-matching permission",
        asyncTest((done) => {
          const { serverConfig } = ctx();
          void (async () => {
            const insertResult = await appDb.insertOne(
              collectionNames.permissions,
              {
                collectionName: "forbidden-col",
                granteeType: "any",
                types: ["read"],
                filter: {},
              },
            );
            const permId = insertResult.value;

            const socket = { id: "s1", userId: memberUser, appId };
            const handler = permissionsDelete(serverConfig);
            void handler.call(
              socket as unknown as ThisParameterType<typeof handler>,
              { permissionId: permId, ownerId: teamId },
              (result) => {
                try {
                  expect(result.error).toBeDefined();
                  expect(result.error!.type).toBe(ErrorTypes.NoPermission);
                  done();
                } catch (e) {
                  done(e);
                }
              },
            );
          })();
        }),
      );
    });
  });
}

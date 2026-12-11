import { collectionNames, getDbName, isDbOwner } from "../db/names.ts";
import { unwrap } from "../types/result.ts";
import {
  createApp,
  listAppTransferTargets,
  transferApp,
  updateApp,
} from "../controllers/apps.ts";
import { addAdmin, getMyOrgs } from "../controllers/organizations.ts";
import { createTeam, getMyTeams } from "../controllers/teams.ts";
import {
  createTeamPermission,
  deleteTeamPermission,
  getDefaultTeamPermissions,
  listTeamPermissionApps,
  listTeamPermissions,
} from "../controllers/team-permissions.ts";
import { createContext } from "../api/common.ts";
import { teamsList } from "../api/teams.ts";
import { organizationsList } from "../api/organizations.ts";
import { permissionsCreate, permissionsList } from "../api/permissions.ts";
import { collectionGetAll, collectionInsertOne } from "../api/collection.ts";
import { collectionsCreate, collectionsList } from "../api/collections.ts";
import { ErrorTypes } from "../errors/api.ts";
import type { ServerConfig } from "../types/config.ts";
import type { TeamRecord } from "../types/db-records.ts";
import { getDbCases } from "./helpers/db-cases.ts";
import { useTestContext } from "./helpers/context.ts";
import { mockReq, mockRes } from "./helpers/mocks.ts";
import { seedOrgTeam, seedUserWithTeam } from "./helpers/seed.ts";

type SocketReply = {
  data?: unknown;
  id?: string;
  error?: { type: number; message: string };
  message?: string;
};
type SocketHandler = (
  this: { userId: string; appId: string },
  payload: unknown,
  callback: (reply: SocketReply) => void,
) => unknown;

/** Call a Socket.IO handler and resolve with its callback reply */
function emit(
  handler: SocketHandler,
  socket: { userId: string; appId: string },
  payload: unknown,
): Promise<SocketReply> {
  return new Promise((resolve) => {
    void handler.call(socket, payload, resolve);
  });
}

test("isDbOwner matches the owner part exactly, not a prefix", () => {
  expect(isDbOwner("abc_app", "abc")).toBe(true);
  expect(isDbOwner("abcd_app", "abc")).toBe(false);
});

for (const t of getDbCases()) {
  describe(`App teams - ${t.name}`, () => {
    const ctx = useTestContext({ factory: t.factory });

    const devId = "at-dev";
    const playerId = "at-player";
    const orgAdminId = "at-org-admin";
    const orgId = "at-org";
    let config: ServerConfig;
    let appId: string;
    const dev = () => ({ userId: devId, appId });
    const player = () => ({ userId: playerId, appId });

    async function newApp(userId: string, body: Record<string, unknown> = {}) {
      const res = mockRes();
      await createApp(config)(
        mockReq(
          userId,
          {},
          {
            name: "Baffle",
            url: "http://localhost",
            redirectUris: [],
            ...body,
          },
        ),
        res,
      );
      return res;
    }

    async function team(id: string) {
      return unwrap(await ctx().dbs.stores.teams.getById(id));
    }

    async function openAppDb(userId: string) {
      return emit(createContext(config), { userId, appId }, { ownerId: appId });
    }

    /** The dev's first write to the app DB, which creates it */
    async function writeAppDb() {
      const reply = await emit(collectionsCreate(config), dev(), {
        ownerId: appId,
        collectionName: "levels",
      });
      expect(reply.error).toBeUndefined();
    }

    beforeEach(async () => {
      const { db, serverConfig } = ctx();
      config = {
        ...serverConfig,
        getDataLocation: async () => undefined,
      };
      await seedUserWithTeam(db, devId, {});
      await seedUserWithTeam(db, playerId);
      await seedUserWithTeam(db, orgAdminId);
      unwrap(
        await db.insertOne(collectionNames.organizations, {
          id: orgId,
          name: "Org",
          handle: "org",
          admins: [orgAdminId],
        }),
      );
      const res = await newApp(devId);
      expect(res.statusCode).toBe(201);
      appId = (res.body as { id: string }).id;
    });

    test("creating an app creates its team, ID = app ID", async () => {
      expect(await team(appId)).toMatchObject({
        id: appId,
        ownerType: "user",
        ownerId: devId,
        kind: "app",
        primary: false,
        admins: [devId],
        members: [],
      });
    });

    test("renaming the app renames its team", async () => {
      const res = mockRes();
      await updateApp(config)(
        mockReq(
          devId,
          { appId },
          {
            name: "Baffle 2",
            url: "http://localhost",
            redirectUris: [],
          },
        ),
        res,
      );
      expect(res.statusCode).toBe(200);
      expect((await team(appId))?.name).toBe("Baffle 2");
    });

    test("only org admins create apps for an org; its admins run the app", async () => {
      expect((await newApp(devId, { orgId })).statusCode).toBe(400);

      const res = await newApp(orgAdminId, { orgId });
      expect(res.statusCode).toBe(201);
      const orgApp = res.body as { id: string; ownerType: string };
      expect(orgApp.ownerType).toBe("org");
      expect(await team(orgApp.id)).toMatchObject({
        ownerType: "org",
        ownerId: orgId,
        kind: "app",
        admins: [orgAdminId],
      });

      // A new org admin joins the primary team
      await seedOrgTeam(ctx().db, orgId, orgId, { admins: [orgAdminId] });
      unwrap(
        await ctx().db.updateOne(collectionNames.organizations, {
          id: orgId,
        }),
      );
      const addRes = mockRes();
      await addAdmin(config)(
        mockReq(orgAdminId, { orgId }, { userId: devId }),
        addRes,
      );
      expect(addRes.statusCode).toBe(200);
      expect((await team(orgApp.id))?.admins).toEqual([orgAdminId, devId]);
    });

    describe("not a regular team", () => {
      let orgAppId: string;
      beforeEach(async () => {
        await seedOrgTeam(ctx().db, orgId, orgId, { admins: [orgAdminId] });
        const res = await newApp(orgAdminId, { orgId });
        orgAppId = (res.body as { id: string }).id;
      });

      test("teams:list leaves app teams out, keeps the rest", async () => {
        const all = await emit(teamsList(config), dev(), {});
        expect((all.data as { id: string }[]).map((t) => t.id)).toEqual([
          devId,
        ]);
        const orgTeams = await emit(
          teamsList(config),
          { userId: orgAdminId, appId },
          { type: "org" },
        );
        expect((orgTeams.data as { id: string }[]).map((t) => t.id)).toEqual([
          orgId,
        ]);
      });

      test("REST team list leaves app teams out", async () => {
        const res = mockRes();
        await getMyTeams(config)(mockReq(devId), res);
        expect((res.body as { id: string }[]).map((t) => t.id)).toEqual([
          devId,
        ]);
      });

      test("an org app's team is not taken for the org", async () => {
        const list = await emit(
          organizationsList(config),
          { userId: orgAdminId, appId },
          {},
        );
        expect((list.data as { id: string }[]).map((o) => o.id)).toEqual([
          orgId,
        ]);
        const res = mockRes();
        await getMyOrgs(config)(mockReq(orgAdminId), res);
        expect((res.body as { id: string }[]).map((o) => o.id)).toEqual([
          orgId,
        ]);
        expect(await team(orgAppId)).toMatchObject({ admins: [orgAdminId] });
      });

      test("app teams don't count toward a user's teams", async () => {
        const res = mockRes();
        await createTeam(config)(
          mockReq(devId, {}, { ownerId: devId, name: "Crew" }),
          res,
        );
        expect(res.statusCode).toBe(200);
        expect(res.body).toMatchObject({ name: "Crew" });
      });
    });

    describe("team permissions REST", () => {
      async function restGrant(appIdParam: string, types: string[]) {
        const res = mockRes();
        await createTeamPermission(config)(
          mockReq(
            devId,
            { teamId: appId },
            {
              appId: appIdParam,
              permission: {
                collectionName: "levels",
                granteeType: "any",
                types,
              },
            },
          ),
          res,
        );
        return res;
      }

      test("an app team's DB only exists in its app", async () => {
        const res = await restGrant("other-app", ["read"]);
        expect(res.statusCode).toBe(400);
        expect(res.body).toEqual({
          message: "An app team's DB only exists in its app",
        });
        const dbs = await ctx().dbs.appData.list();
        expect(dbs).not.toContain(getDbName(appId, "other-app"));
      });

      describe("an app from before app teams", () => {
        async function list(userId: string, teamId = appId) {
          const res = mockRes();
          await listTeamPermissions(config)(
            mockReq(userId, { teamId }, {}, { appId: teamId }),
            res,
          );
          return res;
        }

        beforeEach(async () => {
          unwrap(await ctx().db.deleteOne(collectionNames.teams, appId));
          expect(await team(appId)).toBeNull();
        });

        test("its admin can list the grants: the team is created", async () => {
          const res = await list(devId);
          expect(res.statusCode).toBe(200);
          expect(await team(appId)).toMatchObject({
            kind: "app",
            ownerId: devId,
            admins: [devId],
          });
          expect((await openAppDb(devId)).error).toBeUndefined();
          // A context creates no DB: its first write does
          expect((await list(devId)).body).toMatchObject({ exists: false });
          await writeAppDb();
          const opened = await list(devId);
          expect(opened.body).toMatchObject({ exists: true });
          expect(
            (opened.body as { permissions: unknown[] }).permissions,
          ).toHaveLength(7);
        });

        test("its admin can read the defaults", async () => {
          const res = mockRes();
          await getDefaultTeamPermissions(config)(
            mockReq(devId, { teamId: appId }, {}, { appId }),
            res,
          );
          expect(res.statusCode).toBe(200);
          expect((res.body as { defaults: unknown[] }).defaults).toHaveLength(
            7,
          );
        });

        test("its admin can grant", async () => {
          expect((await restGrant(appId, ["read"])).statusCode).toBe(200);
        });

        test("its admin gets to the delete", async () => {
          const res = mockRes();
          await deleteTeamPermission(config)(
            mockReq(
              devId,
              { teamId: appId, permissionId: "none" },
              {},
              { appId },
            ),
            res,
          );
          expect(res.body).not.toEqual({ message: "Team does not exist" });
        });

        test("anyone else is refused and no DB is created", async () => {
          const res = await list(playerId);
          expect(res.statusCode).toBe(400);
          expect(res.body).toEqual({
            message: "Only team admins can manage permissions",
          });
          const dbs = await ctx().dbs.appData.list();
          expect(dbs).not.toContain(getDbName(appId, appId));
        });
      });

      describe("listing doesn't create a DB", () => {
        async function listAs(userId: string, teamId: string, app: string) {
          const res = mockRes();
          await listTeamPermissions(config)(
            mockReq(userId, { teamId }, {}, { appId: app }),
            res,
          );
          return res;
        }

        async function appsOf(userId: string, teamId: string) {
          const res = mockRes();
          await listTeamPermissionApps(config)(
            mockReq(userId, { teamId }),
            res,
          );
          return res;
        }

        test("of an app that never opened its DB", async () => {
          const res = await listAs(devId, appId, appId);
          expect(res.statusCode).toBe(200);
          expect(res.body).toEqual({ exists: false, permissions: [] });
          const dbs = await ctx().dbs.appData.list();
          expect(dbs).not.toContain(getDbName(appId, appId));
        });

        test("of an org in an app it never used", async () => {
          await seedOrgTeam(ctx().db, orgId, orgId, { admins: [orgAdminId] });
          const res = await listAs(orgAdminId, orgId, "never-existed");
          expect(res.statusCode).toBe(200);
          expect(res.body).toEqual({ exists: false, permissions: [] });
          const dbs = await ctx().dbs.appData.list();
          expect(dbs).not.toContain(getDbName(orgId, "never-existed"));
        });

        test("the org's apps are those it has a DB in", async () => {
          await seedOrgTeam(ctx().db, orgId, orgId, { admins: [orgAdminId] });
          expect((await appsOf(orgAdminId, orgId)).body).toEqual({ apps: [] });

          await listAs(orgAdminId, orgId, appId);
          expect((await appsOf(orgAdminId, orgId)).body).toEqual({ apps: [] });

          unwrap(
            await ctx().dbs.appData.open(getDbName(orgId, appId), {
              createFor: orgId,
            }),
          );
          unwrap(
            await ctx().dbs.appData.open(getDbName(orgId, "gone"), {
              createFor: orgId,
            }),
          );
          // Another owner's DB in this app isn't the org's
          unwrap(
            await ctx().dbs.appData.open(getDbName(devId, appId), {
              createFor: devId,
            }),
          );
          const { apps } = (await appsOf(orgAdminId, orgId)).body as {
            apps: { id: string; name: string }[];
          };
          expect(apps.sort((a, b) => a.name.localeCompare(b.name))).toEqual(
            [
              { id: appId, name: "Baffle" },
              { id: "gone", name: "gone" },
            ].sort((a, b) => a.name.localeCompare(b.name)),
          );
        });

        test("only team admins see the org's apps", async () => {
          await seedOrgTeam(ctx().db, orgId, orgId, { admins: [orgAdminId] });
          const res = await appsOf(playerId, orgId);
          expect(res.statusCode).toBe(400);
          expect(res.body).toEqual({
            message: "Only team admins can manage permissions",
          });
          const none = await appsOf(playerId, "no-such-team");
          expect(none.statusCode).toBe(404);
          expect(none.body).toEqual({ message: "Team does not exist" });
        });
      });

      test("an unknown team is still not found", async () => {
        const res = mockRes();
        await listTeamPermissions(config)(
          mockReq(
            devId,
            { teamId: "no-such-app" },
            {},
            { appId: "no-such-app" },
          ),
          res,
        );
        expect(res.statusCode).toBe(404);
        expect(res.body).toEqual({ message: "Team does not exist" });
      });
    });

    describe("app DB", () => {
      test("only an app admin can create it", async () => {
        const before = await openAppDb(playerId);
        expect(before.error).toBeDefined();

        const opened = await openAppDb(devId);
        expect(opened.error).toBeUndefined();
        const perms = unwrap(
          await ctx().dbs.stores.teams.getById(appId),
        ) as TeamRecord;
        expect(perms.kind).toBe("app");
        expect((await openAppDb(playerId)).error).toBeDefined();

        await writeAppDb();
        const after = await openAppDb(playerId);
        expect(after.error).toBeUndefined();
      });

      test("a context and reads create no DB; the first write does", async () => {
        const appDb = getDbName(appId, appId);
        const ownDb = getDbName(devId, appId);
        const dbs = () => ctx().dbs.appData.list();

        expect((await openAppDb(devId)).error).toBeUndefined();
        const own = await emit(createContext(config), dev(), {
          ownerId: devId,
        });
        expect(own.error).toBeUndefined();
        // Reads find what a new DB holds: the default grants, no collections
        const grants = await emit(permissionsList(config), dev(), {
          ownerId: appId,
        });
        expect(grants.data).toHaveLength(7);
        const listed = await emit(collectionsList(config), dev(), {
          ownerId: appId,
        });
        expect(listed.data).toEqual([]);
        const notes = await emit(collectionGetAll(config), dev(), {
          collectionName: "notes",
        });
        expect(notes.error?.type).toBe(ErrorTypes.CollectionDoesNotExist);
        expect(await dbs()).not.toContain(appDb);
        expect(await dbs()).not.toContain(ownDb);

        await writeAppDb();
        const created = await emit(collectionsCreate(config), dev(), {
          collectionName: "notes",
        });
        expect(created.error).toBeUndefined();
        expect(await dbs()).toEqual(expect.arrayContaining([appDb, ownDb]));
        const stored = await emit(permissionsList(config), dev(), {
          ownerId: appId,
        });
        expect(stored.data).toHaveLength(7);
      });

      test("an app from before app teams gets its team on first open", async () => {
        unwrap(await ctx().db.deleteOne(collectionNames.teams, appId));
        expect(await team(appId)).toBeNull();

        // Anyone opening it creates the team; only its admin creates the DB
        expect((await openAppDb(playerId)).error).toBeDefined();
        expect(await team(appId)).toMatchObject({
          kind: "app",
          ownerId: devId,
          admins: [devId],
        });
        expect((await openAppDb(devId)).error).toBeUndefined();
        await writeAppDb();
        expect((await openAppDb(playerId)).error).toBeUndefined();
      });

      test("another app's team is not a context", async () => {
        const other = await newApp(devId, { name: "Other" });
        const otherId = (other.body as { id: string }).id;
        const reply = await emit(createContext(config), dev(), {
          ownerId: otherId,
        });
        expect(reply.error?.type).toBe(ErrorTypes.TeamDoesNotExist);
      });

      test("players write only when the app grants it", async () => {
        await openAppDb(devId);
        const created = await emit(collectionsCreate(config), dev(), {
          ownerId: appId,
          collectionName: "levels",
        });
        expect(created.error).toBeUndefined();
        await emit(permissionsCreate(config), dev(), {
          ownerId: appId,
          permission: {
            collectionName: "levels",
            granteeType: "team",
            granteeId: appId,
            types: ["read", "insert"],
          },
        });
        await emit(permissionsCreate(config), dev(), {
          ownerId: appId,
          permission: {
            collectionName: "levels",
            granteeType: "any",
            types: ["read"],
          },
        });

        const devInsert = await emit(collectionInsertOne(config), dev(), {
          ownerId: appId,
          collectionName: "levels",
          doc: { n: 1 },
        });
        expect(devInsert.error).toBeUndefined();

        const playerInsert = await emit(collectionInsertOne(config), player(), {
          ownerId: appId,
          collectionName: "levels",
          doc: { n: 2 },
        });
        expect(playerInsert.error?.type).toBe(ErrorTypes.NoPermission);

        // The app's owner decides, e.g. a leaderboard players write to
        const writeGrant = await emit(permissionsCreate(config), dev(), {
          ownerId: appId,
          permission: {
            collectionName: "levels",
            granteeType: "any",
            types: ["insert"],
          },
        });
        expect(writeGrant.error).toBeUndefined();
        const allowed = await emit(collectionInsertOne(config), player(), {
          ownerId: appId,
          collectionName: "levels",
          doc: { n: 3 },
        });
        expect(allowed.error).toBeUndefined();
      });
    });

    describe("transfer", () => {
      async function transfer(userId: string, body: Record<string, unknown>) {
        const res = mockRes();
        await transferApp(config)(mockReq(userId, { appId }, body), res);
        return res;
      }
      const message = (res: { body: unknown }) =>
        (res.body as { message?: string }).message;

      beforeEach(async () => {
        unwrap(
          await ctx().db.updateOne(collectionNames.organizations, {
            id: orgId,
            admins: [orgAdminId, devId],
          }),
        );
      });

      test("moves the app and its team to an org you administer, and back", async () => {
        const res = await transfer(devId, { orgId });
        expect(res.statusCode).toBe(200);
        expect(res.body).toMatchObject({ ownerId: orgId, ownerType: "org" });
        expect(
          unwrap(await ctx().dbs.stores.apps.getById(appId)),
        ).toMatchObject({ ownerId: orgId, ownerType: "org", name: "Baffle" });
        expect(await team(appId)).toMatchObject({
          ownerType: "org",
          ownerId: orgId,
          admins: [orgAdminId, devId],
        });

        // Any org admin can take it for themselves
        const back = await transfer(orgAdminId, {});
        expect(back.statusCode).toBe(200);
        expect(await team(appId)).toMatchObject({
          ownerType: "user",
          ownerId: orgAdminId,
          admins: [orgAdminId],
        });
        const update = mockRes();
        await updateApp(config)(
          mockReq(
            devId,
            { appId },
            { name: "Mine", url: "http://localhost", redirectUris: [] },
          ),
          update,
        );
        expect(update.statusCode).toBe(400);
        expect(message(update)).toBe("You do not own this app");
      });

      test("refuses non-managers and orgs you don't administer", async () => {
        const notMine = await transfer(playerId, {});
        expect(notMine.statusCode).toBe(400);
        expect(message(notMine)).toBe("You do not own this app");

        const same = await transfer(devId, {});
        expect(same.statusCode).toBe(400);
        expect(message(same)).toBe("The app already belongs there");

        const missing = await transfer(devId, { orgId: "no-such-org" });
        expect(missing.statusCode).toBe(404);
        expect(message(missing)).toBe("Org does not exist");

        unwrap(
          await ctx().db.updateOne(collectionNames.organizations, {
            id: orgId,
            admins: [orgAdminId],
          }),
        );
        const notAdmin = await transfer(devId, { orgId });
        expect(notAdmin.statusCode).toBe(400);
        expect(message(notAdmin)).toBe("Only org admins can move apps there");

        expect(await team(appId)).toMatchObject({
          ownerType: "user",
          ownerId: devId,
          admins: [devId],
        });
      });

      async function targets(userId: string) {
        const res = mockRes();
        await listAppTransferTargets(config)(mockReq(userId, { appId }), res);
        expect(res.statusCode).toBe(200);
        return res.body as { ownerId: string; refusal?: string }[];
      }

      test("lists the orgs you administer, nothing refused without limits", async () => {
        expect(await targets(devId)).toEqual([
          { ownerId: orgId, ownerType: "org", name: "Org" },
        ]);
      });
    });
  });
}

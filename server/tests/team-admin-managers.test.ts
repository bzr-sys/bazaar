/**
 * Only the owner's admins manage a team's or org's DB, by default grants to
 * `admins`: its members read the grants and collections, and can't change
 * them. DBs from before this keep their grants until an admin replaces them.
 */
import { describe, it, expect, beforeEach } from "vitest";
import {
  collectionGetAll,
  collectionInsertOne,
  collectionUpdateOne,
} from "../api/collection.ts";
import {
  collectionsCreate,
  collectionsDrop,
  collectionsList,
} from "../api/collections.ts";
import {
  createTeamPermission,
  deleteTeamPermission,
  getDefaultTeamPermissions,
} from "../controllers/team-permissions.ts";
import { getDefaultPermissions } from "../db/lifecycle/migrate.ts";
import { linksCreate } from "../api/links.ts";
import {
  permissionsCreate,
  permissionsDelete,
  permissionsList,
} from "../api/permissions.ts";
import { tablesCreate } from "../api/tables.ts";
import { collectionNames, getDbName } from "../db/names.ts";
import { ErrorTypes } from "../errors/api.ts";
import type { Request, Response } from "../types/express.ts";
import { unwrap } from "../types/result.ts";
import { getDbCases } from "./helpers/db-cases.ts";
import { useTestContext, createAppDB } from "./helpers/context.ts";
import {
  seedOrgTeam,
  seedOrganization,
  seedUserWithTeam,
} from "./helpers/seed.ts";

const appId = "app1";
const orgId = "org1";
const admin = { id: "s-admin", userId: "admin", appId };
const member = { id: "s-member", userId: "member", appId };
const collectionName = "messages";
const dbName = getDbName(orgId, appId);
const allTypes = ["read", "insert", "update", "delete"];

type Reply = {
  error?: { type: string; message: string };
  data?: unknown;
  id?: string;
};
type Socket = typeof admin;

const refused = (type: string, name: string) => ({
  type: ErrorTypes.NoPermission,
  message: `No (${type}) permissions set for this user and this collection (${name})`,
});

for (const t of getDbCases()) {
  describe(`The owner's admins manage its DB – ${t.name}`, () => {
    const ctx = useTestContext({ factory: t.factory });

    function call(
      socket: Socket,
      handler: unknown,
      payload: Record<string, unknown>,
    ): Promise<Reply> {
      const fn = (
        handler as (c: unknown) => (p: unknown, cb: (r: Reply) => void) => void
      )(ctx().serverConfig);
      return new Promise((resolve) => {
        fn.call(socket, { ownerId: orgId, ...payload }, resolve);
      });
    }
    const asAdmin = (h: unknown, p: Record<string, unknown> = {}) =>
      call(admin, h, p);
    const asMember = (h: unknown, p: Record<string, unknown> = {}) =>
      call(member, h, p);

    const selfGrant = {
      collectionName,
      granteeType: "user",
      granteeId: member.userId,
      types: allTypes,
    };

    /** A REST handler, as the owner's admin */
    async function rest(
      handler: typeof getDefaultTeamPermissions,
      body: unknown,
      query: Record<string, string>,
      params: Record<string, string> = {},
    ) {
      let reply: unknown;
      const res = {
        status: () => res,
        json: (data: unknown) => (reply = data),
        send: (data: unknown) => (reply = data),
      };
      await handler(ctx().serverConfig)(
        {
          user: admin.userId,
          params: { teamId: orgId, ...params },
          body,
          query,
        } as unknown as Request,
        res as unknown as Response,
      );
      return reply;
    }

    async function grants() {
      const { stores } = unwrap(await ctx().dbs.appData.open(dbName));
      return unwrap(await stores.permissions.getAll({}));
    }

    beforeEach(async () => {
      const { db, dbs } = ctx();
      await seedUserWithTeam(db, admin.userId);
      await seedUserWithTeam(db, member.userId);
      await seedOrganization(db, orgId, [admin.userId], {});
      await seedOrgTeam(db, orgId, orgId, {
        admins: [admin.userId],
        members: [member.userId],
      });
      await createAppDB(dbs, dbName, orgId);
    });

    describe("a member", () => {
      beforeEach(async () => {
        expect(
          (await asAdmin(collectionsCreate, { collectionName })).error,
        ).toBeUndefined();
        // Author-only, as in a chat app
        for (const [types, filter] of [
          [["read"], {}],
          [["insert", "update", "delete"], { authorId: "$user" }],
        ]) {
          const reply = await asAdmin(permissionsCreate, {
            permission: {
              collectionName,
              granteeType: "org",
              granteeId: orgId,
              types,
              filter,
            },
          });
          expect(reply.error).toBeUndefined();
        }
      });

      it("can't grant itself access, so an author-only filter holds", async () => {
        const inserted = await asAdmin(permissionsCreate, {
          permission: {
            collectionName,
            granteeType: "user",
            granteeId: admin.userId,
            types: allTypes,
          },
        });
        expect(inserted.error).toBeUndefined();
        const doc = await asAdmin(collectionInsertOne, {
          collectionName,
          doc: { id: "m1", authorId: admin.userId, text: "hi" },
        });
        expect(doc.error).toBeUndefined();

        expect(
          (await asMember(permissionsCreate, { permission: selfGrant })).error,
        ).toEqual(refused("insert", "_permissions"));

        const edit = await asMember(collectionUpdateOne, {
          collectionName,
          docId: "m1",
          doc: { text: "forged" },
        });
        expect(edit.error?.message).toBe(
          "Error updating doc: Doc does not match permission filter",
        );
      });

      it("can't delete a grant or make a link that grants", async () => {
        const before = await grants();
        expect(
          (
            await asMember(permissionsDelete, {
              permissionId: before.find(
                (g) => g.collectionName === collectionName,
              )!.id,
            })
          ).error,
        ).toEqual(refused("delete", "_permissions"));
        expect(
          (
            await asMember(linksCreate, {
              permission: { collectionName, types: allTypes },
            })
          ).error,
        ).toEqual(refused("insert", "_permissions"));
        expect(await grants()).toEqual(before);
      });

      it("can't create or drop collections or tables", async () => {
        expect(
          (await asMember(collectionsCreate, { collectionName: "other" }))
            .error,
        ).toEqual(refused("insert", "_meta_db"));
        expect(
          (await asMember(collectionsDrop, { collectionName })).error,
        ).toEqual(refused("delete", "_meta_db"));
        expect(
          (
            await asMember(tablesCreate, {
              tableName: "other",
              columns: [{ name: "n", type: "number" }],
            })
          ).error,
        ).toEqual(refused("insert", "_meta_db"));
      });

      it("reads the grants and collections", async () => {
        const listed = await asMember(permissionsList);
        expect(listed.error).toBeUndefined();
        expect(listed.data).toEqual(await grants());
        expect((await asMember(collectionsList)).data).toContain(
          collectionName,
        );
      });

      it("manages what an admin grants it", async () => {
        const delegated = await asAdmin(permissionsCreate, {
          permission: {
            collectionName: collectionNames.permissions,
            granteeType: "user",
            granteeId: member.userId,
            types: ["insert"],
          },
        });
        expect(delegated.error).toBeUndefined();
        expect(
          (await asMember(permissionsCreate, { permission: selfGrant })).error,
        ).toBeUndefined();
      });
    });

    describe("an admin", () => {
      it("sets up a collection, its grants take effect for members", async () => {
        expect(
          (await asAdmin(collectionsCreate, { collectionName })).error,
        ).toBeUndefined();
        expect(
          (await asMember(collectionGetAll, { collectionName })).error,
        ).toEqual(refused("read", collectionName));
        const granted = await asAdmin(permissionsCreate, {
          permission: {
            collectionName,
            granteeType: "org",
            granteeId: orgId,
            types: ["read"],
          },
        });
        expect(granted.error).toBeUndefined();
        expect(
          (await asMember(collectionGetAll, { collectionName })).data,
        ).toEqual([]);
      });

      it("can give admins access to data with a grant, members not", async () => {
        expect(
          (await asAdmin(collectionsCreate, { collectionName })).error,
        ).toBeUndefined();
        const granted = await asAdmin(permissionsCreate, {
          permission: {
            collectionName,
            granteeType: "admins",
            types: allTypes,
          },
        });
        expect(granted.error).toBeUndefined();
        expect(
          (await asAdmin(collectionGetAll, { collectionName })).data,
        ).toEqual([]);
        expect(
          (await asMember(collectionGetAll, { collectionName })).error,
        ).toEqual(refused("read", collectionName));
      });

      it("deleting every grant locks it out on the socket, REST restores them", async () => {
        const { stores } = unwrap(await ctx().dbs.appData.open(dbName));
        const before = unwrap(await stores.permissions.getAll({}));
        unwrap(await stores.permissions.deleteAll());
        expect((await asAdmin(permissionsList)).error).toEqual(
          refused("read", "_permissions"),
        );

        const { defaults } = (await rest(
          getDefaultTeamPermissions,
          {},
          { appId },
        )) as { defaults: unknown[] };
        for (const permission of defaults) {
          await rest(createTeamPermission, { appId, permission }, {});
        }

        expect((await asAdmin(permissionsList)).data).toHaveLength(
          before.length,
        );
        expect(
          (await asAdmin(collectionsCreate, { collectionName })).error,
        ).toBeUndefined();
      });

      it("needs a grant for data like anyone", async () => {
        expect(
          (await asAdmin(collectionsCreate, { collectionName })).error,
        ).toBeUndefined();
        expect(
          (await asAdmin(collectionGetAll, { collectionName })).error,
        ).toEqual(refused("read", collectionName));
      });
    });

    describe("a DB from before", () => {
      const managing: unknown[] = [
        collectionNames.db,
        collectionNames.permissions,
      ];

      it("keeps the team's full grants until an admin deletes them", async () => {
        const { stores } = unwrap(await ctx().dbs.appData.open(dbName));
        unwrap(await stores.permissions.deleteAll());
        for (const grant of getDefaultPermissions(orgId)) {
          if (grant.granteeType === "admins") continue;
          unwrap(
            await stores.permissions.insert({
              ...grant,
              ...(managing.includes(grant.collectionName)
                ? { types: allTypes }
                : {}),
            } as never),
          );
        }
        const selfGrants = async () =>
          (await asMember(permissionsCreate, { permission: selfGrant })).error;

        expect(
          (await asMember(collectionsCreate, { collectionName })).error,
        ).toBeUndefined();
        expect(await selfGrants()).toBeUndefined();

        // Restore defaults only adds what's missing
        const old = (await grants()).filter(
          (g) =>
            managing.includes(g.collectionName) && g.granteeType === "team",
        );
        const { defaults } = (await rest(
          getDefaultTeamPermissions,
          {},
          { appId },
        )) as { defaults: { collectionName: string }[] };
        for (const permission of defaults) {
          if (!managing.includes(permission.collectionName)) continue;
          await rest(createTeamPermission, { appId, permission }, {});
        }
        expect(await selfGrants()).toBeUndefined();

        for (const grant of old) {
          await rest(
            deleteTeamPermission,
            {},
            { appId },
            { permissionId: grant.id },
          );
        }
        expect(await selfGrants()).toEqual(refused("insert", "_permissions"));
        expect(
          (await asMember(collectionsDrop, { collectionName })).error,
        ).toEqual(refused("delete", "_meta_db"));
        expect((await asMember(permissionsList)).error).toBeUndefined();
        expect((await asAdmin(permissionsList)).error).toBeUndefined();
      });
    });
  });
}

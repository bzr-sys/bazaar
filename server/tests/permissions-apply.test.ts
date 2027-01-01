/**
 * `permissions:apply`: an app's rules make the named collections' grants
 * match. Grants users made stay; only someone who may grant changes them.
 */
import { describe, it, expect, beforeEach } from "vitest";
import { permissionsApply, permissionsCreate } from "../api/permissions.ts";
import { collectionNames, getDbName } from "../db/names.ts";
import { ErrorTypes } from "../errors/api.ts";
import { unwrap } from "../types/result.ts";
import type { PermissionRecord } from "../types/db-records.ts";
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
const dbName = getDbName(orgId, appId);

type Report = {
  upToDate: boolean;
  created: PermissionRecord[];
  deleted: PermissionRecord[];
  collections: string[];
  refused?: string;
};
type Reply = { error?: { type: number; message: string }; data?: Report };
type Socket = typeof admin;

const read = { granteeType: "any", types: ["read"] };
const ownWrites = {
  granteeType: "any",
  types: ["insert", "delete"],
  filter: { authorId: "$user" },
};
const rules = { collections: { posts: [read, ownWrites], drafts: [] } };

for (const t of getDbCases()) {
  describe(`Applying rules – ${t.name}`, () => {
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
    const apply = (socket: Socket, payload: Record<string, unknown>) =>
      call(socket, permissionsApply, payload);

    async function appDb() {
      return unwrap(await ctx().dbs.appData.open(dbName));
    }
    /** The grants of the app's collections, not the defaults */
    async function grants() {
      const { stores } = await appDb();
      const all = unwrap(await stores.permissions.getAll({}));
      return all.filter((p) => !String(p.collectionName).startsWith("_"));
    }
    const shape = (p: PermissionRecord) => ({
      collectionName: p.collectionName,
      granteeType: p.granteeType,
      granteeId: p.granteeId,
      types: [...p.types].sort(),
      filter: p.filter,
      source: p.source,
    });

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

    it("creates the collections and rule grants, once", async () => {
      const first = await apply(admin, { rules });
      expect(first.error).toBeUndefined();
      expect(first.data!.upToDate).toBe(true);
      expect(first.data!.collections.sort()).toEqual(["drafts", "posts"]);
      expect(first.data!.created).toHaveLength(2);

      const collections = unwrap(
        await (await appDb()).db.schema.listCollections(),
      );
      expect(collections).toEqual(expect.arrayContaining(["posts", "drafts"]));
      const made = await grants();
      expect(made.map(shape)).toEqual(
        expect.arrayContaining(
          [
            { collectionName: "posts", ...read, filter: {}, source: "rules" },
            {
              collectionName: "posts",
              ...ownWrites,
              types: ["delete", "insert"],
              source: "rules",
            },
          ].map((g) => ({ granteeId: undefined, ...g })),
        ),
      );
      expect(made.every((p) => p.id.startsWith("rules-"))).toBe(true);

      // Same rules, keys and types in another order: nothing to do
      const again = await apply(admin, {
        rules: {
          collections: {
            drafts: [],
            posts: [
              { ...ownWrites, types: ["delete", "insert"] },
              { types: ["read"], granteeType: "any" },
            ],
          },
        },
      });
      expect(again.data).toEqual({
        upToDate: true,
        created: [],
        deleted: [],
        collections: [],
      });
      expect(await grants()).toHaveLength(2);
    });

    it("applied from two tabs at once, writes each grant once", async () => {
      const replies = await Promise.all([
        apply(admin, { rules }),
        apply(admin, { rules }),
        apply(admin, { rules }),
      ]);
      for (const r of replies) expect(r.error).toBeUndefined();
      expect(await grants()).toHaveLength(2);
    });

    it("moves changed rules, and leaves the grants users made", async () => {
      await apply(admin, { rules });
      const share = await call(admin, permissionsCreate, {
        permission: {
          collectionName: "posts",
          granteeType: "user",
          granteeId: member.userId,
          types: ["update"],
        },
      });
      expect(share.error).toBeUndefined();

      const changed = {
        collections: {
          posts: [
            read,
            { ...ownWrites, types: ["insert", "update", "delete"] },
          ],
        },
      };
      const reply = await apply(admin, { rules: changed });
      expect(reply.data!.created.map(shape)).toEqual([
        {
          collectionName: "posts",
          ...ownWrites,
          granteeId: undefined,
          types: ["delete", "insert", "update"],
          source: "rules",
        },
      ]);
      expect(reply.data!.deleted.map((p) => p.types.sort())).toEqual([
        ["delete", "insert"],
      ]);
      const left = await grants();
      expect(left).toHaveLength(3);
      expect(left.find((p) => p.id === share.id)).toBeDefined();
    });

    it("leaves collections the rules don't name; [] clears one", async () => {
      await apply(admin, { rules });
      // Retiring something in `posts` doesn't make its rule grants go
      await apply(admin, {
        rules: {
          collections: { comments: [read] },
          retire: [
            { collectionName: "posts", granteeType: "any", types: ["update"] },
          ],
        },
      });
      expect((await grants()).map((p) => p.collectionName).sort()).toEqual([
        "comments",
        "posts",
        "posts",
      ]);
      const cleared = await apply(admin, {
        rules: { collections: { posts: [] } },
      });
      expect(cleared.data!.deleted).toHaveLength(2);
      expect((await grants()).map((p) => p.collectionName)).toEqual([
        "comments",
      ]);
    });

    it("replaces an exact copy made before rules, and deletes retired grants", async () => {
      for (const permission of [
        { collectionName: "posts", ...read },
        { collectionName: "posts", granteeType: "any", types: ["update"] },
        { collectionName: "other", granteeType: "any", types: ["update"] },
      ]) {
        const made = await call(admin, permissionsCreate, { permission });
        expect(made.error).toBeUndefined();
      }
      const reply = await apply(admin, {
        rules: {
          collections: { posts: [read] },
          retire: [
            { collectionName: "posts", granteeType: "any", types: ["update"] },
          ],
        },
      });
      expect(reply.data!.deleted.map((p) => p.types)).toEqual(
        expect.arrayContaining([["read"], ["update"]]),
      );
      expect((await grants()).map(shape)).toEqual(
        expect.arrayContaining([
          {
            collectionName: "posts",
            ...read,
            granteeId: undefined,
            filter: {},
            source: "rules",
          },
          {
            collectionName: "other",
            granteeType: "any",
            granteeId: undefined,
            types: ["update"],
            filter: {},
            source: undefined,
          },
        ]),
      );
      expect(await grants()).toHaveLength(2);
    });

    it("$owner is the DB's owner; grants to it are tracked and untracked with the grantee", async () => {
      const toOrg = {
        granteeType: "org",
        granteeId: "$owner",
        types: ["read"],
        filter: { group: { $in: "$groups" } },
      };
      await apply(admin, { rules: { collections: { posts: [toOrg] } } });
      const [grant] = await grants();
      expect(grant!.granteeId).toBe(orgId);
      const tracked = () =>
        ctx().stores.grantedPermissions.of(orgId, {
          filter: { appId, permissionId: grant!.id },
        });
      expect(unwrap(await tracked())).toHaveLength(1);

      await apply(admin, { rules: { collections: { posts: [] } } });
      expect(unwrap(await tracked())).toHaveLength(0);
    });

    it("a dry run changes nothing", async () => {
      const reply = await apply(admin, { rules, dryRun: true });
      expect(reply.data!.upToDate).toBe(false);
      expect(reply.data!.created).toHaveLength(2);
      expect(reply.data!.collections.sort()).toEqual(["drafts", "posts"]);
      expect(await grants()).toHaveLength(0);
      const collections = unwrap(
        await (await appDb()).db.schema.listCollections(),
      );
      expect(collections).not.toContain("posts");
    });

    it("a member may not grant: nothing changes, the report says why", async () => {
      const reply = await apply(member, { rules });
      expect(reply.error).toBeUndefined();
      expect(reply.data!.upToDate).toBe(false);
      expect(reply.data!.refused).toBe(
        "No (insert) permissions set for this user and this collection (_meta_db)",
      );
      expect(await grants()).toHaveLength(0);

      await apply(admin, { rules });
      expect((await apply(member, { rules })).data).toEqual({
        upToDate: true,
        created: [],
        deleted: [],
        collections: [],
      });
    });

    it("a grant on _permissions with a filter limits which rule grants one may write", async () => {
      await apply(admin, { rules: { collections: { posts: [] } } });
      // The member may manage grants on `comments` only
      for (const [collectionName, filter] of [
        [collectionNames.permissions, { collectionName: "comments" }],
        [collectionNames.db, {}],
      ] as const) {
        const handed = await call(admin, permissionsCreate, {
          permission: {
            collectionName,
            granteeType: "user",
            granteeId: member.userId,
            types: ["read", "insert", "delete"],
            filter,
          },
        });
        expect(handed.error).toBeUndefined();
      }
      const ok = await apply(member, {
        rules: { collections: { comments: [read] } },
      });
      expect(ok.data!.refused).toBeUndefined();
      expect(ok.data!.created).toHaveLength(1);

      const refused = await apply(member, {
        rules: { collections: { posts: [read] } },
      });
      expect(refused.data!.refused).toBe(
        "Error creating permission: Inserted doc does not match permission filter",
      );
      expect(
        (await grants()).filter((p) => p.collectionName === "posts"),
      ).toHaveLength(0);
    });

    it("a grantee that doesn't exist is refused", async () => {
      const reply = await apply(admin, {
        rules: {
          collections: {
            posts: [
              { granteeType: "user", granteeId: "nobody", types: ["read"] },
            ],
          },
        },
      });
      expect(reply.error).toEqual({
        type: ErrorTypes.TeamDoesNotExist,
        message: "Grantee nobody does not exist.",
      });
      expect(await grants()).toHaveLength(0);
    });

    it("in the caller's own DB, creates it", async () => {
      const reply = await new Promise<Reply>((resolve) => {
        (
          permissionsApply(ctx().serverConfig) as unknown as (
            this: Socket,
            p: unknown,
            cb: (r: Reply) => void,
          ) => void
        ).call(member, { rules }, resolve);
      });
      expect(reply.error).toBeUndefined();
      expect(reply.data!.created).toHaveLength(2);
    });
  });
}

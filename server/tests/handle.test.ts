import { claimHandle, isHandleFree, releaseHandle } from "../utils/handles.ts";
import { collectionNames } from "../db/names.ts";
import { openTestDbs, type TestDbs } from "./helpers/context.ts";
import { migrateBazaar } from "../db/lifecycle/migrate.ts";
import { fillClaims } from "../bazaar/fill.ts";
import { localStores } from "../bazaar/stores.ts";
import { unwrap } from "../types/result.ts";
import { bazaarDb } from "./helpers/bazaar-db.ts";
import { getDbCases } from "./helpers/db-cases.ts";

for (const { factory, name } of getDbCases()) {
  describe(name, () => {
    describe("handles", () => {
      let dbs: TestDbs;

      beforeEach(async () => {
        dbs = await openTestDbs(factory, factory);
        await migrateBazaar(dbs.bazaar);

        // Users and orgs from before the handles table
        const db = bazaarDb(dbs);
        await db.insertOne(collectionNames.users, {
          id: "u1",
          name: "Alice",
          handle: "alice",
          email: "alice@test.com",
        });
        await db.insertOne(collectionNames.users, {
          id: "u2",
          email: "onboarding@test.com",
        });
        await db.insertOne(collectionNames.organizations, {
          id: "o1",
          name: "Acme Corp",
          handle: "acme",
          admins: ["u1"],
        });
        unwrap(await fillClaims(localStores(dbs.stores)));
      });

      afterEach(async () => {
        await dbs.reset();
      });

      it("a restart adds the handles users and orgs already had", async () => {
        const { stores } = dbs;
        expect(unwrap(await stores.handles.getById("alice"))).toEqual({
          id: "alice",
          ownerId: "u1",
          ownerType: "user",
        });
        expect(unwrap(await stores.handles.getById("acme"))).toEqual({
          id: "acme",
          ownerId: "o1",
          ownerType: "org",
        });
        expect(unwrap(await isHandleFree(stores, "alice"))).toBe(false);
        expect(unwrap(await isHandleFree(stores, "acme"))).toBe(false);
        expect(unwrap(await isHandleFree(stores, "newhandle"))).toBe(true);

        // Later starts change nothing
        unwrap(await fillClaims(localStores(dbs.stores)));
        expect(unwrap(await stores.handles.getById("alice"))?.ownerId).toBe(
          "u1",
        );
      });

      it("is case-sensitive", async () => {
        const { stores } = dbs;
        expect(unwrap(await isHandleFree(stores, "Alice"))).toBe(true);
      });

      it("gives a handle to one of two claims made at once", async () => {
        const { stores } = dbs;
        const claims = await Promise.all([
          claimHandle(stores, "race", "u2", "user"),
          claimHandle(stores, "race", "o2", "org"),
        ]);
        expect(claims.map(unwrap).sort()).toEqual([false, true]);
      });

      it("lets the owner claim its handle again", async () => {
        const { stores } = dbs;
        expect(unwrap(await claimHandle(stores, "alice", "u1", "user"))).toBe(
          true,
        );
        expect(unwrap(await claimHandle(stores, "alice", "u2", "user"))).toBe(
          false,
        );
      });

      it("frees a handle only for its owner", async () => {
        const { stores } = dbs;
        unwrap(await releaseHandle(stores, "alice", "u2"));
        expect(unwrap(await isHandleFree(stores, "alice"))).toBe(false);
        unwrap(await releaseHandle(stores, "alice", "u1"));
        expect(unwrap(await isHandleFree(stores, "alice"))).toBe(true);
      });
    });
  });
}

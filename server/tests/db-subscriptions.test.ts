import "dotenv/config";

import { getDbName } from "../db/names.ts";
import { getAllDbCases, getCrossFactoryCases } from "./helpers/db-cases.ts";
import { useTestContext, createAppDB } from "./helpers/context.ts";
import { unwrap } from "../types/result.ts";
import type { CollectionDB } from "../db/collection/types.ts";
import type { SubscriptionChange } from "../types/api.ts";

const testCases = getAllDbCases();
const crossFactoryCases = getCrossFactoryCases();

const ownerId = "test-owner-id";
const appId = "test-sub-app";

// ── Group 1: Multiple subscriptions on same CollectionDB object ───────────

for (const t of testCases) {
  describe(`Subscriptions - ${t.name}`, () => {
    const ctx = useTestContext({ factory: t.factory });
    let appDb: CollectionDB;
    const col = "subcol";

    beforeEach(async () => {
      const { dbs } = ctx();
      appDb = await createAppDB(dbs, getDbName(ownerId, appId), ownerId);
      unwrap(await appDb.schema.createCollection(col));
    });

    describe("multiple subscriptions on same CollectionDB", () => {
      it("two subscribeOne on same doc both fire on update", async () => {
        unwrap(await appDb.insertOne(col, { id: "d1", val: 1 }));

        const cursor1 = unwrap(await appDb.subscribeOne(col, "d1"));
        const cursor2 = unwrap(await appDb.subscribeOne(col, "d1"));
        const changes1: SubscriptionChange[] = [];
        const changes2: SubscriptionChange[] = [];

        cursor1.each((_err: Error | null, change: SubscriptionChange) => {
          changes1.push(change);
        });
        cursor2.each((_err: Error | null, change: SubscriptionChange) => {
          changes2.push(change);
        });

        unwrap(await appDb.updateOne(col, { id: "d1", val: 2 }));
        await new Promise((r) => setTimeout(r, 500));

        expect(changes1.length).toBeGreaterThanOrEqual(1);
        expect(changes2.length).toBeGreaterThanOrEqual(1);

        try {
          await cursor1.close();
        } catch {
          /* ignore */
        }
        try {
          await cursor2.close();
        } catch {
          /* ignore */
        }
      });

      it("subscribeOne + subscribeAll both fire on update", async () => {
        unwrap(await appDb.insertOne(col, { id: "d2", val: 1 }));

        const cursorOne = unwrap(await appDb.subscribeOne(col, "d2"));
        const cursorAll = unwrap(await appDb.subscribeAll(col, {}));
        const changesOne: SubscriptionChange[] = [];
        const changesAll: SubscriptionChange[] = [];

        cursorOne.each((_err: Error | null, change: SubscriptionChange) => {
          changesOne.push(change);
        });
        cursorAll.each((_err: Error | null, change: SubscriptionChange) => {
          changesAll.push(change);
        });

        unwrap(await appDb.updateOne(col, { id: "d2", val: 2 }));
        await new Promise((r) => setTimeout(r, 500));

        expect(changesOne.length).toBeGreaterThanOrEqual(1);
        expect(changesAll.length).toBeGreaterThanOrEqual(1);

        try {
          await cursorOne.close();
        } catch {
          /* ignore */
        }
        try {
          await cursorAll.close();
        } catch {
          /* ignore */
        }
      });

      it("two subscribeAll with different filters fire selectively", async () => {
        const cursorA = unwrap(
          await appDb.subscribeAll(col, {
            filter: { category: "a" },
          }),
        );
        const cursorB = unwrap(
          await appDb.subscribeAll(col, {
            filter: { category: "b" },
          }),
        );
        const changesA: SubscriptionChange[] = [];
        const changesB: SubscriptionChange[] = [];

        cursorA.each((_err: Error | null, change: SubscriptionChange) => {
          changesA.push(change);
        });
        cursorB.each((_err: Error | null, change: SubscriptionChange) => {
          changesB.push(change);
        });

        // Insert doc matching only filter A
        unwrap(
          await appDb.insertOne(col, { id: "fa1", category: "a", val: 1 }),
        );
        await new Promise((r) => setTimeout(r, 500));

        expect(changesA.length).toBeGreaterThanOrEqual(1);
        expect(changesB).toHaveLength(0);

        try {
          await cursorA.close();
        } catch {
          /* ignore */
        }
        try {
          await cursorB.close();
        } catch {
          /* ignore */
        }
      });
    });
  });
}

// ── Group 2: Cross-factory subscription behavior ────────────────

for (const t of crossFactoryCases) {
  describe(`Cross-factory - ${t.name}`, () => {
    const dbName = "crossfactory_test_db";
    const col = "crosscol";
    let dbA: CollectionDB;
    let dbB: CollectionDB;

    beforeEach(async () => {
      dbA = await t.factoryA.openCollection(dbName);
      dbB = await t.factoryB.openCollection(dbName);
      unwrap(await dbA.schema.createCollection(col));
      // For file-based backends, factoryB's CollectionDB also sees the table.
      // For others, ensure the collection exists on both sides.
      await dbB.schema.createCollection(col); // ok if already exists
    });

    afterEach(async () => {
      try {
        await t.factoryA.drop(dbName);
      } catch {
        /* ignore */
      }
      try {
        await t.factoryB.drop(dbName);
      } catch {
        /* ignore */
      }
      await t.factoryA.closeAll();
      await t.factoryB.closeAll();
      if (t.cleanup) await t.cleanup();
    });

    it("write on factoryB does NOT fire factoryA subscription (isolated closures)", async () => {
      const cursor = unwrap(await dbA.subscribeAll(col, {}));
      const changes: SubscriptionChange[] = [];
      cursor.each((_err: Error | null, change: SubscriptionChange) => {
        changes.push(change);
      });

      unwrap(await dbB.insertOne(col, { id: "cross1", val: 42 }));
      await new Promise((r) => setTimeout(r, 500));

      // Subscriptions are closure-scoped: factoryB's write does not notify factoryA
      expect(changes).toHaveLength(0);

      try {
        await cursor.close();
      } catch {
        /* ignore */
      }
    });
  });
}

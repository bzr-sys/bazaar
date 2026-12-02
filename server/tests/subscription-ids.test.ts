import { vi } from "vitest";

import { getAllDbCases } from "./helpers/db-cases.ts";
import { useTestContext, createAppDB } from "./helpers/context.ts";
import { getDbName } from "../db/names.ts";
import { unwrap } from "../types/result.ts";
import type { CollectionDB } from "../db/collection/types.ts";
import type { TableDB } from "../db/table/types.ts";

/**
 * Random ids drawn from a small space used to run out, and the search for a
 * free one spun forever on the main thread. A constant Math.random is that
 * space used up: this throws instead of hanging the test run.
 */
function exhaustMathRandom() {
  let calls = 0;
  vi.spyOn(Math, "random").mockImplementation(() => {
    if (++calls > 100) throw new Error("Spinning on Math.random");
    return 0.5;
  });
}

for (const t of getAllDbCases()) {
  describe(`Subscription ids - ${t.name}`, () => {
    const ctx = useTestContext({ factory: t.factory });
    const col = "subcol";
    const table = "subtable";
    let appDb: CollectionDB;
    let tableDb: TableDB;

    beforeEach(async () => {
      const { dbs } = ctx();
      const dbName = getDbName("id-owner", "id-app");
      appDb = await createAppDB(dbs, dbName, "id-owner");
      unwrap(await appDb.schema.createCollection(col));
      tableDb = dbs.bazaar;
      unwrap(
        await tableDb.schema.createTable(table, [
          { name: "v", type: "string" },
        ]),
      );
      exhaustMathRandom();
    });

    afterEach(() => {
      vi.restoreAllMocks();
    });

    it("collection subscribeAll doesn't depend on Math.random", async () => {
      unwrap(await appDb.subscribeAll(col));
      unwrap(await appDb.subscribeAll(col));
    });

    it("collection subscribeOne doesn't depend on Math.random", async () => {
      unwrap(await appDb.subscribeOne(col, "d1"));
      unwrap(await appDb.subscribeOne(col, "d1"));
    });

    it("table subscribe doesn't depend on Math.random", async () => {
      unwrap(await tableDb.subscribe(table));
      unwrap(await tableDb.subscribe(table));
    });
  });
}

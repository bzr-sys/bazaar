import "dotenv/config";

import * as fc from "fast-check";
import { getDbName } from "../db/names.ts";
import { migrateBazaar } from "../db/lifecycle/migrate.ts";
import { openTestDbs, type TestDbs, createAppDB } from "./helpers/context.ts";
import { getMockDbFactory } from "../db/factory/mock.ts";
import { getSqliteDbFactory } from "../db/factory/sqlite.ts";
import { getPostgresDbFactory } from "../db/factory/postgres.ts";
import { getTableDbCases, hasDockerBackends } from "./helpers/db-cases.ts";
import { unwrap } from "../types/result.ts";
import type { CollectionDB } from "../db/collection/types.ts";
import type { TableDB } from "../db/table/types.ts";
import type { ColumnDef } from "@bzr/bazaar-types";

const testCases = getTableDbCases();

const ownerId = "tprop-test-owner";
const appId = "tprop-test-app";
const NUM_RUNS = 20;

const columns: ColumnDef[] = [
  { name: "name", type: "string", required: true },
  { name: "age", type: "number" },
  { name: "active", type: "boolean", default: true },
];

const arbName = fc.string({ minLength: 1, maxLength: 50 });
const arbAge = fc
  .double({ min: 0, max: 200, noNaN: true, noDefaultInfinity: true })
  .map((v) => (Object.is(v, -0) ? 0 : v));

for (const t of testCases) {
  describe(`TableDB Properties - ${t.name}`, () => {
    let dbs: TestDbs;
    let db: CollectionDB;
    let tableDb: TableDB;
    const tbl = "props";

    beforeEach(async () => {
      dbs = await openTestDbs(t.factory, t.factory);
      await migrateBazaar(dbs.bazaar);
      db = await createAppDB(dbs, getDbName(ownerId, appId), ownerId);
      tableDb = await unwrap(await dbs.appData.open(db.name)).tableDb();
      await tableDb.schema.createTable(tbl, columns);
    });

    afterEach(async () => {
      await dbs.reset();
    });

    async function cleanup(id: string) {
      await tableDb.delete(tbl, id);
    }

    it("insert then get returns equivalent row", async () => {
      await fc.assert(
        fc.asyncProperty(arbName, arbAge, async (name, age) => {
          const row = { name, age };
          const id = unwrap(await tableDb.insert(tbl, { ...row }));
          try {
            const retrieved = unwrap(await tableDb.getById(tbl, id)) as Record<
              string,
              unknown
            >;
            expect(retrieved!.name).toBe(name);
            expect(retrieved!.age).toBe(age);
            expect(retrieved!.active).toBe(true); // default
          } finally {
            await cleanup(id);
          }
        }),
        { numRuns: NUM_RUNS },
      );
    });

    it("delete then get returns null", async () => {
      await fc.assert(
        fc.asyncProperty(arbName, async (name) => {
          const id = unwrap(await tableDb.insert(tbl, { name }));
          unwrap(await tableDb.delete(tbl, id));
          const retrieved = unwrap(await tableDb.getById(tbl, id));
          expect(retrieved).toBeNull();
        }),
        { numRuns: NUM_RUNS },
      );
    });

    it("update preserves unmodified columns", async () => {
      await fc.assert(
        fc.asyncProperty(arbName, arbAge, async (name, age) => {
          const id = unwrap(await tableDb.insert(tbl, { name, age }));
          try {
            unwrap(await tableDb.update(tbl, id, { age: age + 1 }));
            const retrieved = unwrap(await tableDb.getById(tbl, id)) as Record<
              string,
              unknown
            >;
            expect(retrieved!.name).toBe(name); // unchanged
            expect(retrieved!.age).toBe(age + 1); // updated
          } finally {
            await cleanup(id);
          }
        }),
        { numRuns: NUM_RUNS },
      );
    });

    it("replace sets all columns", async () => {
      await fc.assert(
        fc.asyncProperty(arbName, async (name) => {
          const id = unwrap(
            await tableDb.insert(tbl, {
              name,
              age: 30,
              active: false,
            }),
          );
          try {
            unwrap(
              await tableDb.upsert(tbl, {
                id,
                name: "replaced",
                age: 99,
                active: true,
              }),
            );
            const retrieved = unwrap(await tableDb.getById(tbl, id)) as Record<
              string,
              unknown
            >;
            expect(retrieved!.name).toBe("replaced");
            expect(retrieved!.age).toBe(99);
            expect(retrieved!.active).toBe(true);
          } finally {
            await cleanup(id);
          }
        }),
        { numRuns: NUM_RUNS },
      );
    });

    it("getAll with filter is subset of getAll without filter", async () => {
      const rows = Array.from({ length: 10 }, (_, i) => ({
        name: `name-${i}`,
        age: i * 5,
      }));
      for (const r of rows) {
        unwrap(await tableDb.insert(tbl, r));
      }

      const all = unwrap(await tableDb.query(tbl));
      const allIds = new Set(
        (all as Record<string, unknown>[]).map((r) => r.id),
      );
      const filtered = unwrap(
        await tableDb.query(tbl, {
          where: { age: { $gt: 20 } },
        }),
      );
      for (const r of filtered as Record<string, unknown>[]) {
        expect(allIds.has(r.id)).toBe(true);
      }
      expect(filtered.length).toBeLessThanOrEqual(all.length);
    });

    it("orderBy produces correctly sorted results", async () => {
      await fc.assert(
        fc.asyncProperty(
          fc.array(fc.integer({ min: 0, max: 1000 }), {
            minLength: 2,
            maxLength: 10,
          }),
          async (ages) => {
            const ids: string[] = [];
            for (let i = 0; i < ages.length; i++) {
              ids.push(
                unwrap(
                  await tableDb.insert(tbl, {
                    name: `n${i}`,
                    age: ages[i],
                  }),
                ),
              );
            }
            const rows = unwrap(
              await tableDb.query(tbl, {
                orderBy: { age: "asc" },
              }),
            ) as Record<string, unknown>[];
            for (let i = 1; i < rows.length; i++) {
              expect(
                (rows[i]!.age as number) >= (rows[i - 1]!.age as number),
              ).toBe(true);
            }
            for (const id of ids) {
              await cleanup(id);
            }
          },
        ),
        { numRuns: NUM_RUNS },
      );
    });

    it("N inserts without IDs produce N distinct IDs", async () => {
      const n = 10;
      const generatedIds: string[] = [];
      for (let i = 0; i < n; i++) {
        const id = unwrap(await tableDb.insert(tbl, { name: `item-${i}` }));
        generatedIds.push(id);
      }
      const unique = new Set(generatedIds);
      expect(unique.size).toBe(n);
    });

    it("deleteAll with filter then getAll with same filter returns empty", async () => {
      const rows = Array.from({ length: 10 }, (_, i) => ({
        name: i < 5 ? "keep" : "remove",
        age: i,
      }));
      for (const r of rows) {
        unwrap(await tableDb.insert(tbl, r));
      }
      unwrap(
        await tableDb.deleteWhere(tbl, {
          where: { name: "remove" },
        }),
      );
      const removed = unwrap(
        await tableDb.query(tbl, {
          where: { name: "remove" },
        }),
      );
      expect(removed).toHaveLength(0);
      const kept = unwrap(
        await tableDb.query(tbl, {
          where: { name: "keep" },
        }),
      );
      expect(kept).toHaveLength(5);
    });

    it("NOT NULL column rejects null values", async () => {
      // 'name' is required (NOT NULL)
      const result = await tableDb.insert(tbl, { age: 25 });
      expect(result.success).toBe(false);
    });

    it("DEFAULT column gets default when not provided", async () => {
      const id = unwrap(await tableDb.insert(tbl, { name: "test" }));
      const row = unwrap(await tableDb.getById(tbl, id)) as Record<
        string,
        unknown
      >;
      expect(row.active).toBe(true); // default value
    });
  });
}

// ── Cross-backend equivalence ──────────────────────────────────

describe.skipIf(!hasDockerBackends)(
  "TableDB Mock-SQLite-Postgres equivalence",
  () => {
    let mockDbs: TestDbs;
    let sqliteDbs: TestDbs;
    let postgresDbs: TestDbs;

    const mockFactory = getMockDbFactory();
    const sqliteFactory = getSqliteDbFactory({ path: "", inMemory: true });
    const postgresFactory = getPostgresDbFactory({
      host: process.env.POSTGRES_HOST ?? "localhost",
      port: Number(process.env.POSTGRES_PORT) || 5433,
      database: process.env.POSTGRES_DB ?? "bazaar",
      user: process.env.POSTGRES_USER ?? "bazaar",
      password: process.env.POSTGRES_PASSWORD ?? "bazaar",
    });

    const eOwnerId = "tequiv-owner";
    const eAppId = "tequiv-app";
    const tbl = "equiv";
    const cols: ColumnDef[] = [
      { name: "name", type: "string", required: true },
      { name: "age", type: "number" },
      { name: "active", type: "boolean", default: true },
    ];

    let mockTableDb: TableDB;
    let sqliteTableDb: TableDB;
    let postgresTableDb: TableDB;

    beforeEach(async () => {
      mockDbs = await openTestDbs(mockFactory, mockFactory);
      sqliteDbs = await openTestDbs(sqliteFactory, sqliteFactory);
      postgresDbs = await openTestDbs(postgresFactory, postgresFactory);

      await migrateBazaar(mockDbs.bazaar);
      await migrateBazaar(sqliteDbs.bazaar);
      await migrateBazaar(postgresDbs.bazaar);

      const dbName = getDbName(eOwnerId, eAppId);
      const mockDb = await createAppDB(mockDbs, dbName, eOwnerId);
      const sqliteDb = await createAppDB(sqliteDbs, dbName, eOwnerId);
      const postgresDb = await createAppDB(postgresDbs, dbName, eOwnerId);

      mockTableDb = await unwrap(
        await mockDbs.appData.open(mockDb.name),
      ).tableDb();
      sqliteTableDb = await unwrap(
        await sqliteDbs.appData.open(sqliteDb.name),
      ).tableDb();
      postgresTableDb = await unwrap(
        await postgresDbs.appData.open(postgresDb.name),
      ).tableDb();

      await mockTableDb.schema.createTable(tbl, cols);
      await sqliteTableDb.schema.createTable(tbl, cols);
      await postgresTableDb.schema.createTable(tbl, cols);
    });

    afterEach(async () => {
      await mockDbs.reset();
      await sqliteDbs.reset();
      await postgresDbs.reset();
    });

    it("same sequence of operations produces same state", async () => {
      const docs = [
        { name: "Alice", age: 30 },
        { name: "Bob", age: 25 },
        { name: "Charlie", age: 35 },
        { name: "Diana", age: 25 },
      ];

      // Insert with explicit IDs for comparison
      for (let i = 0; i < docs.length; i++) {
        const row = { id: `e${i + 1}`, ...docs[i] };
        unwrap(await mockTableDb.insert(tbl, { ...row }));
        unwrap(await sqliteTableDb.insert(tbl, { ...row }));
        unwrap(await postgresTableDb.insert(tbl, { ...row }));
      }

      // Update
      unwrap(await mockTableDb.update(tbl, "e1", { age: 31 }));
      unwrap(await sqliteTableDb.update(tbl, "e1", { age: 31 }));
      unwrap(await postgresTableDb.update(tbl, "e1", { age: 31 }));

      // Upsert (replace)
      unwrap(
        await mockTableDb.upsert(tbl, {
          id: "e2",
          name: "Bobby",
          age: 26,
          active: false,
        }),
      );
      unwrap(
        await sqliteTableDb.upsert(tbl, {
          id: "e2",
          name: "Bobby",
          age: 26,
          active: false,
        }),
      );
      unwrap(
        await postgresTableDb.upsert(tbl, {
          id: "e2",
          name: "Bobby",
          age: 26,
          active: false,
        }),
      );

      // Delete
      unwrap(await mockTableDb.delete(tbl, "e3"));
      unwrap(await sqliteTableDb.delete(tbl, "e3"));
      unwrap(await postgresTableDb.delete(tbl, "e3"));

      // Compare query (getAll equivalent)
      const mockAll = unwrap(
        await mockTableDb.query(tbl, { orderBy: { id: "asc" } }),
      ) as Record<string, unknown>[];
      const sqliteAll = unwrap(
        await sqliteTableDb.query(tbl, { orderBy: { id: "asc" } }),
      ) as Record<string, unknown>[];
      const postgresAll = unwrap(
        await postgresTableDb.query(tbl, { orderBy: { id: "asc" } }),
      ) as Record<string, unknown>[];

      expect(mockAll.length).toBe(sqliteAll.length);
      expect(sqliteAll.length).toBe(postgresAll.length);
      for (let i = 0; i < mockAll.length; i++) {
        expect(mockAll[i]).toEqual(sqliteAll[i]);
        expect(sqliteAll[i]).toEqual(postgresAll[i]);
      }

      // Compare individual gets
      for (const id of ["e1", "e2", "e3", "e4"]) {
        const md = unwrap(await mockTableDb.getById(tbl, id));
        const sd = unwrap(await sqliteTableDb.getById(tbl, id));
        const pd = unwrap(await postgresTableDb.getById(tbl, id));
        expect(md).toEqual(sd);
        expect(sd).toEqual(pd);
      }

      // Compare filtered query
      const mf = unwrap(
        await mockTableDb.query(tbl, {
          where: { age: { $gt: 25 } },
          orderBy: { id: "asc" },
        }),
      );
      const sf = unwrap(
        await sqliteTableDb.query(tbl, {
          where: { age: { $gt: 25 } },
          orderBy: { id: "asc" },
        }),
      );
      const pf = unwrap(
        await postgresTableDb.query(tbl, {
          where: { age: { $gt: 25 } },
          orderBy: { id: "asc" },
        }),
      );
      expect(mf).toEqual(sf);
      expect(sf).toEqual(pf);
    });
  },
);

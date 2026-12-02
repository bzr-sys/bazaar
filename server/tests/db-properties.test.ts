import "dotenv/config";

import * as fc from "fast-check";
import { getDbName } from "../db/names.ts";
import { migrateBazaar } from "../db/lifecycle/migrate.ts";
import { openTestDbs, type TestDbs, createAppDB } from "./helpers/context.ts";
import { getMockDbFactory } from "../db/factory/mock.ts";
import { getSqliteDbFactory } from "../db/factory/sqlite.ts";
import { getPostgresDbFactory } from "../db/factory/postgres.ts";
import { getAllDbCases, hasDockerBackends } from "./helpers/db-cases.ts";
import { useTestContext } from "./helpers/context.ts";
import { unwrap } from "../types/result.ts";
import type { CollectionDB } from "../db/collection/types.ts";

const testCases = getAllDbCases();

const ownerId = "prop-test-owner";
const appId = "prop-test-app";

const arbId = fc.stringMatching(/^[a-zA-Z0-9]{1,20}$/);

const arbDoc = fc.record({
  name: fc.string({ minLength: 0, maxLength: 50 }),
  age: fc.integer({ min: 0, max: 200 }),
  score: fc
    .double({ min: -1000, max: 1000, noNaN: true, noDefaultInfinity: true })
    .map((v) => (Object.is(v, -0) ? 0 : v)),
  tags: fc.array(fc.string({ minLength: 0, maxLength: 10 }), { maxLength: 5 }),
  active: fc.boolean(),
});

const NUM_RUNS = 20;

for (const t of testCases) {
  describe(`CollectionDB Properties - ${t.name}`, () => {
    const ctx = useTestContext({ factory: t.factory });
    let appDb: CollectionDB;
    const col = "props";

    beforeEach(async () => {
      const { dbs } = ctx();
      appDb = await createAppDB(dbs, getDbName(ownerId, appId), ownerId);
      unwrap(await appDb.schema.createCollection(col));
    });

    async function cleanup(id: string) {
      await appDb.deleteOne(col, id);
    }

    it("insert then get returns equivalent doc", async () => {
      await fc.assert(
        fc.asyncProperty(arbId, arbDoc, async (id, fields) => {
          const doc = { id, ...fields };
          try {
            const returnedId = unwrap(await appDb.insertOne(col, { ...doc }));
            expect(returnedId).toBe(id);
            const retrieved = unwrap(await appDb.getOne(col, id));
            expect(retrieved).toMatchObject(doc);
          } finally {
            await cleanup(id);
          }
        }),
        { numRuns: NUM_RUNS },
      );
    });

    it("delete then get returns null", async () => {
      await fc.assert(
        fc.asyncProperty(arbId, arbDoc, async (id, fields) => {
          const doc = { id, ...fields };
          const insertResult = await appDb.insertOne(col, { ...doc });
          if (!insertResult.success) return;
          unwrap(await appDb.deleteOne(col, id));
          const retrieved = unwrap(await appDb.getOne(col, id));
          expect(retrieved).toBeNull();
        }),
        { numRuns: NUM_RUNS },
      );
    });

    it("update preserves unmodified fields", async () => {
      await fc.assert(
        fc.asyncProperty(arbId, arbDoc, async (id, fields) => {
          const doc = { id, ...fields };
          const insertResult = await appDb.insertOne(col, { ...doc });
          if (!insertResult.success) return;
          try {
            unwrap(await appDb.updateOne(col, { id, extraField: "added" }));
            const retrieved = unwrap(await appDb.getOne(col, id));
            expect(retrieved!.name).toBe(fields.name);
            expect(retrieved!.age).toBe(fields.age);
            expect(retrieved!.active).toBe(fields.active);
            expect((retrieved as Record<string, unknown>).extraField).toBe(
              "added",
            );
          } finally {
            await cleanup(id);
          }
        }),
        { numRuns: NUM_RUNS },
      );
    });

    it("replace erases unmentioned fields", async () => {
      await fc.assert(
        fc.asyncProperty(arbId, arbDoc, async (id, fields) => {
          const doc = { id, ...fields };
          const insertResult = await appDb.insertOne(col, { ...doc });
          if (!insertResult.success) return;
          try {
            unwrap(await appDb.replaceOne(col, { id, onlyField: "kept" }));
            const retrieved = unwrap(await appDb.getOne(col, id));
            expect(retrieved!.id).toBe(id);
            expect((retrieved as Record<string, unknown>).onlyField).toBe(
              "kept",
            );
            expect((retrieved as Record<string, unknown>).name).toBeUndefined();
            expect((retrieved as Record<string, unknown>).age).toBeUndefined();
          } finally {
            await cleanup(id);
          }
        }),
        { numRuns: NUM_RUNS },
      );
    });

    it("getAll with filter is subset of getAll without filter", async () => {
      const docs = Array.from({ length: 10 }, (_, i) => ({
        id: `subset-${i}`,
        age: i * 5,
        name: `name-${i}`,
      }));
      for (const d of docs) {
        unwrap(await appDb.insertOne(col, d));
      }

      const all = unwrap(await appDb.getAll(col));
      const allIds = new Set(all.map((d) => d.id));
      const filtered = unwrap(
        await appDb.getAll(col, {
          filter: { age: { $gt: 20 } },
        }),
      );
      for (const d of filtered) {
        expect(allIds.has(d.id)).toBe(true);
      }
      expect(filtered.length).toBeLessThanOrEqual(all.length);
      for (const d of docs) {
        await cleanup(d.id);
      }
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
              const id = `ord-${i}`;
              ids.push(id);
              await appDb.insertOne(col, { id, age: ages[i] });
            }
            const docs = unwrap(
              await appDb.getAll(col, { orderBy: { age: "asc" } }),
            );
            for (let i = 1; i < docs.length; i++) {
              expect(docs[i].age >= docs[i - 1].age).toBe(true);
            }
            for (const id of ids) {
              await cleanup(id);
            }
          },
        ),
        { numRuns: NUM_RUNS },
      );
    });

    it("getMany returns only docs with requested IDs", async () => {
      const ids = ["gm-1", "gm-2", "gm-3"];
      for (const id of ids) {
        unwrap(await appDb.insertOne(col, { id, val: 1 }));
      }
      const requested = ["gm-1", "gm-3", "gm-missing"];
      const docs = unwrap(await appDb.getMany(col, requested));
      for (const d of docs!) {
        expect(requested).toContain(d.id);
      }
      expect(docs!.find((d) => d.id === "gm-2")).toBeUndefined();
      for (const id of ids) {
        await cleanup(id);
      }
    });

    it("N inserts without IDs produce N distinct IDs", async () => {
      const n = 10;
      const generatedIds: string[] = [];
      for (let i = 0; i < n; i++) {
        const id = unwrap(await appDb.insertOne(col, { val: i }));
        generatedIds.push(id);
      }
      const unique = new Set(generatedIds);
      expect(unique.size).toBe(n);
      for (const id of generatedIds) {
        await cleanup(id);
      }
    });

    it("after deleteAll with filter, getAll with same filter returns empty", async () => {
      const docs = Array.from({ length: 10 }, (_, i) => ({
        id: `da-${i}`,
        category: i < 5 ? "keep" : "remove",
      }));
      for (const d of docs) {
        unwrap(await appDb.insertOne(col, d));
      }
      unwrap(await appDb.deleteAll(col, { filter: { category: "remove" } }));
      const removed = unwrap(
        await appDb.getAll(col, {
          filter: { category: "remove" },
        }),
      );
      expect(removed).toHaveLength(0);
      const kept = unwrap(
        await appDb.getAll(col, { filter: { category: "keep" } }),
      );
      expect(kept).toHaveLength(5);
      for (const d of docs) {
        await cleanup(d.id);
      }
    });
  });
}

// ── Property 10: Mock-SQLite-Postgres equivalence ───────────────

describe.skipIf(!hasDockerBackends)("Mock-SQLite-Postgres equivalence", () => {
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

  const ownerId = "equiv-owner";
  const appId = "equiv-app";
  const col = "equiv";
  let mockDb: CollectionDB, sqliteDb: CollectionDB, postgresDb: CollectionDB;

  beforeEach(async () => {
    mockDbs = await openTestDbs(mockFactory, mockFactory);
    sqliteDbs = await openTestDbs(sqliteFactory, sqliteFactory);
    postgresDbs = await openTestDbs(postgresFactory, postgresFactory);

    await migrateBazaar(mockDbs.bazaar);
    await migrateBazaar(sqliteDbs.bazaar);
    await migrateBazaar(postgresDbs.bazaar);

    mockDb = await createAppDB(mockDbs, getDbName(ownerId, appId), ownerId);
    sqliteDb = await createAppDB(sqliteDbs, getDbName(ownerId, appId), ownerId);
    postgresDb = await createAppDB(
      postgresDbs,
      getDbName(ownerId, appId),
      ownerId,
    );

    unwrap(await mockDb.schema.createCollection(col));
    unwrap(await sqliteDb.schema.createCollection(col));
    unwrap(await postgresDb.schema.createCollection(col));
  });

  afterEach(async () => {
    await mockDbs.reset();
    await sqliteDbs.reset();
    await postgresDbs.reset();
  });

  it("same sequence of operations produces same state", async () => {
    const docs = [
      { id: "e1", name: "Alice", age: 30 },
      { id: "e2", name: "Bob", age: 25 },
      { id: "e3", name: "Charlie", age: 35 },
      { id: "e4", name: "Diana", age: 25 },
    ];
    for (const d of docs) {
      unwrap(await mockDb.insertOne(col, { ...d }));
      unwrap(await sqliteDb.insertOne(col, { ...d }));
      unwrap(await postgresDb.insertOne(col, { ...d }));
    }

    unwrap(await mockDb.updateOne(col, { id: "e1", age: 31, extra: "x" }));
    unwrap(await sqliteDb.updateOne(col, { id: "e1", age: 31, extra: "x" }));
    unwrap(await postgresDb.updateOne(col, { id: "e1", age: 31, extra: "x" }));

    unwrap(await mockDb.replaceOne(col, { id: "e2", name: "Bobby", age: 26 }));
    unwrap(
      await sqliteDb.replaceOne(col, { id: "e2", name: "Bobby", age: 26 }),
    );
    unwrap(
      await postgresDb.replaceOne(col, { id: "e2", name: "Bobby", age: 26 }),
    );

    unwrap(await mockDb.deleteOne(col, "e3"));
    unwrap(await sqliteDb.deleteOne(col, "e3"));
    unwrap(await postgresDb.deleteOne(col, "e3"));

    const mockAll = unwrap(
      await mockDb.getAll(col, { orderBy: { id: "asc" } }),
    );
    const sqliteAll = unwrap(
      await sqliteDb.getAll(col, { orderBy: { id: "asc" } }),
    );
    const postgresAll = unwrap(
      await postgresDb.getAll(col, {
        orderBy: { id: "asc" },
      }),
    );

    expect(mockAll.length).toBe(postgresAll.length);
    expect(sqliteAll.length).toBe(postgresAll.length);
    for (let i = 0; i < mockAll.length; i++) {
      expect(mockAll[i]).toEqual(postgresAll[i]);
      expect(sqliteAll[i]).toEqual(postgresAll[i]);
    }

    for (const id of ["e1", "e2", "e3", "e4"]) {
      const md = unwrap(await mockDb.getOne(col, id));
      const sd = unwrap(await sqliteDb.getOne(col, id));
      const pd = unwrap(await postgresDb.getOne(col, id));
      expect(md).toEqual(pd);
      expect(sd).toEqual(pd);
    }

    const mf = unwrap(
      await mockDb.getAll(col, {
        filter: { age: { $gt: 25 } },
        orderBy: { id: "asc" },
      }),
    );
    const sf = unwrap(
      await sqliteDb.getAll(col, {
        filter: { age: { $gt: 25 } },
        orderBy: { id: "asc" },
      }),
    );
    const pf = unwrap(
      await postgresDb.getAll(col, {
        filter: { age: { $gt: 25 } },
        orderBy: { id: "asc" },
      }),
    );
    expect(mf).toEqual(pf);
    expect(sf).toEqual(pf);

    const mm = unwrap(await mockDb.getMany(col, ["e1", "e4"]))!.sort((a, b) =>
      (a.id as string).localeCompare(b.id as string),
    );
    const sm = unwrap(await sqliteDb.getMany(col, ["e1", "e4"]))!.sort((a, b) =>
      (a.id as string).localeCompare(b.id as string),
    );
    const pm = unwrap(await postgresDb.getMany(col, ["e1", "e4"]))!.sort(
      (a, b) => (a.id as string).localeCompare(b.id as string),
    );
    expect(mm).toEqual(pm);
    expect(sm).toEqual(pm);
  });

  it("update array replacement semantics match", async () => {
    const doc = { id: "arr1", tags: [1, 2, 3], nested: { a: 1 } };
    unwrap(await mockDb.insertOne(col, { ...doc }));
    unwrap(await sqliteDb.insertOne(col, { ...doc }));
    unwrap(await postgresDb.insertOne(col, { ...doc }));

    unwrap(
      await mockDb.updateOne(col, {
        id: "arr1",
        tags: [4, 5],
        nested: { b: 2 },
      }),
    );
    unwrap(
      await sqliteDb.updateOne(col, {
        id: "arr1",
        tags: [4, 5],
        nested: { b: 2 },
      }),
    );
    unwrap(
      await postgresDb.updateOne(col, {
        id: "arr1",
        tags: [4, 5],
        nested: { b: 2 },
      }),
    );

    const md = unwrap(await mockDb.getOne(col, "arr1"));
    const sd = unwrap(await sqliteDb.getOne(col, "arr1"));
    const pd = unwrap(await postgresDb.getOne(col, "arr1"));
    expect(md).toEqual(pd);
    expect(sd).toEqual(pd);
  });
});

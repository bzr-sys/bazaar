import "dotenv/config";

import { getDbName } from "../db/names.ts";
import { getAllDbCases } from "./helpers/db-cases.ts";
import { useTestContext, createAppDB } from "./helpers/context.ts";
import { unwrap } from "../types/result.ts";
import type { CollectionDB } from "../db/collection/types.ts";
import type { SubscriptionChange } from "../types/api.ts";

const testCases = getAllDbCases();

const ownerId = "test-owner-id";
const appId = "test-app";

for (const t of testCases) {
  describe(`CollectionDB Interface - ${t.name}`, () => {
    const ctx = useTestContext({ factory: t.factory });
    let appDb: CollectionDB;
    const col = "testcol";

    beforeEach(async () => {
      const { dbs } = ctx();
      appDb = await createAppDB(dbs, getDbName(ownerId, appId), ownerId);
      unwrap(await appDb.schema.createCollection(col));
    });

    describe("getOne", () => {
      it("returns a document by ID", async () => {
        unwrap(await appDb.insertOne(col, { id: "d1", value: "hello" }));
        const doc = unwrap(await appDb.getOne(col, "d1"));
        expect(doc).toMatchObject({ id: "d1", value: "hello" });
      });

      it("returns null for a nonexistent ID", async () => {
        const doc = unwrap(await appDb.getOne(col, "no-such-id"));
        expect(doc).toBeNull();
      });
    });

    describe("getMany", () => {
      beforeEach(async () => {
        unwrap(await appDb.insertOne(col, { id: "a", x: 1 }));
        unwrap(await appDb.insertOne(col, { id: "b", x: 2 }));
        unwrap(await appDb.insertOne(col, { id: "c", x: 3 }));
      });

      it("returns all docs for given IDs", async () => {
        const docs = unwrap(await appDb.getMany(col, ["a", "b", "c"]));
        expect(docs).toHaveLength(3);
        const ids = docs!.map((d) => d.id).sort();
        expect(ids).toEqual(["a", "b", "c"]);
      });

      it("returns partial results when some IDs do not exist", async () => {
        const docs = unwrap(await appDb.getMany(col, ["a", "missing"]));
        expect(docs).toHaveLength(1);
        expect(docs![0].id).toBe("a");
      });

      it("returns empty array for no matching IDs", async () => {
        const docs = unwrap(await appDb.getMany(col, ["x", "y"]));
        expect(docs).toHaveLength(0);
      });

      it("handles empty docIds array", async () => {
        const docs = unwrap(await appDb.getMany(col, []));
        expect(docs).toHaveLength(0);
      });
    });

    describe("getAll", () => {
      beforeEach(async () => {
        unwrap(await appDb.insertOne(col, { id: "1", name: "Zoe", age: 30 }));
        unwrap(await appDb.insertOne(col, { id: "2", name: "April", age: 20 }));
        unwrap(
          await appDb.insertOne(col, { id: "3", name: "Walter", age: 25 }),
        );
        unwrap(await appDb.insertOne(col, { id: "4", name: "Mary", age: 20 }));
      });

      it("returns all docs with no options", async () => {
        const docs = unwrap(await appDb.getAll(col));
        expect(docs).toHaveLength(4);
      });

      it("returns empty array for empty collection", async () => {
        unwrap(await appDb.schema.createCollection("empty"));
        const docs = unwrap(await appDb.getAll("empty"));
        expect(docs).toHaveLength(0);
      });

      it("orderBy ascending", async () => {
        const docs = unwrap(
          await appDb.getAll(col, { orderBy: { age: "asc" } }),
        );
        const ages = docs.map((d) => d.age);
        expect(ages).toEqual([20, 20, 25, 30]);
      });

      it("orderBy descending", async () => {
        const docs = unwrap(
          await appDb.getAll(col, { orderBy: { age: "desc" } }),
        );
        const ages = docs.map((d) => d.age);
        expect(ages).toEqual([30, 25, 20, 20]);
      });

      it("startOffset + endOffset pagination", async () => {
        const docs = unwrap(
          await appDb.getAll(col, {
            orderBy: { age: "asc" },
            startOffset: 1,
            endOffset: 3,
          }),
        );
        expect(docs).toHaveLength(2);
      });

      it("startOffset without endOffset", async () => {
        const docs = unwrap(
          await appDb.getAll(col, {
            orderBy: { age: "asc" },
            startOffset: 2,
          }),
        );
        expect(docs).toHaveLength(2);
      });

      it("filter with equality", async () => {
        const docs = unwrap(await appDb.getAll(col, { filter: { age: 20 } }));
        expect(docs).toHaveLength(2);
        docs.forEach((d) => expect(d.age).toBe(20));
      });

      it("filter with $gt operator", async () => {
        const docs = unwrap(
          await appDb.getAll(col, { filter: { age: { $gt: 20 } } }),
        );
        expect(docs).toHaveLength(2);
        docs.forEach((d) => expect(d.age).toBeGreaterThan(20));
      });

      it("filter + orderBy combined", async () => {
        const docs = unwrap(
          await appDb.getAll(col, {
            filter: { age: { $ge: 20 } },
            orderBy: { name: "asc" },
          }),
        );
        expect(docs.length).toBeGreaterThanOrEqual(3);
        const names = docs.map((d) => d.name);
        for (let i = 1; i < names.length; i++) {
          expect(names[i] >= names[i - 1]).toBe(true);
        }
      });
    });

    describe("insertOne", () => {
      it("with explicit ID returns that ID", async () => {
        const id = unwrap(
          await appDb.insertOne(col, { id: "explicit", val: 1 }),
        );
        expect(id).toBe("explicit");
        const doc = unwrap(await appDb.getOne(col, "explicit"));
        expect(doc).toMatchObject({ id: "explicit", val: 1 });
      });

      it("without ID auto-generates one", async () => {
        const id = unwrap(await appDb.insertOne(col, { val: 42 }));
        expect(typeof id).toBe("string");
        expect(id.length).toBeGreaterThan(0);
        const doc = unwrap(await appDb.getOne(col, id));
        expect(doc).toMatchObject({ val: 42 });
      });

      it("duplicate explicit ID returns error", async () => {
        unwrap(await appDb.insertOne(col, { id: "dup", val: 1 }));
        const result = await appDb.insertOne(col, { id: "dup", val: 2 });
        expect(result.success).toBe(false);
      });

      it("custom genId option is used", async () => {
        let called = false;
        const id = unwrap(
          await appDb.insertOne(
            col,
            { val: 1 },
            {
              genId: () => {
                called = true;
                return "custom-id";
              },
            },
          ),
        );
        expect(called).toBe(true);
        expect(id).toBe("custom-id");
      });
    });

    describe("updateOne", () => {
      it("merges new fields, preserves existing", async () => {
        unwrap(await appDb.insertOne(col, { id: "u1", a: 1, b: 2 }));
        unwrap(await appDb.updateOne(col, { id: "u1", c: 3 }));
        const doc = unwrap(await appDb.getOne(col, "u1"));
        expect(doc).toMatchObject({ id: "u1", a: 1, b: 2, c: 3 });
      });

      it("array fields are fully replaced", async () => {
        unwrap(await appDb.insertOne(col, { id: "u2", tags: [1, 2, 3] }));
        unwrap(await appDb.updateOne(col, { id: "u2", tags: [4, 5] }));
        const doc = unwrap(await appDb.getOne(col, "u2"));
        expect(doc!.tags).toEqual([4, 5]);
      });

      it("nonexistent doc is a no-op", async () => {
        const result = await appDb.updateOne(col, { id: "ghost", x: 1 });
        expect(result.success).toBe(true);
      });
    });

    describe("replaceOne", () => {
      it("replaces entire doc (old fields removed)", async () => {
        unwrap(await appDb.insertOne(col, { id: "r1", a: 1, b: 2 }));
        unwrap(await appDb.replaceOne(col, { id: "r1", c: 3 }));
        const doc = unwrap(await appDb.getOne(col, "r1"));
        expect(doc).toMatchObject({ id: "r1", c: 3 });
        expect((doc as Record<string, unknown>).a).toBeUndefined();
        expect((doc as Record<string, unknown>).b).toBeUndefined();
      });

      it("nonexistent doc is a no-op", async () => {
        const result = await appDb.replaceOne(col, { id: "ghost", x: 1 });
        expect(result.success).toBe(true);
      });
    });

    describe("deleteOne", () => {
      it("deletes doc; getOne returns null after", async () => {
        unwrap(await appDb.insertOne(col, { id: "del1", x: 1 }));
        unwrap(await appDb.deleteOne(col, "del1"));
        const doc = unwrap(await appDb.getOne(col, "del1"));
        expect(doc).toBeNull();
      });

      it("nonexistent doc does not throw", async () => {
        const result = await appDb.deleteOne(col, "no-such");
        expect(result.success).toBe(true);
      });
    });

    describe("deleteAll", () => {
      beforeEach(async () => {
        unwrap(
          await appDb.insertOne(col, { id: "da1", category: "a", val: 1 }),
        );
        unwrap(
          await appDb.insertOne(col, { id: "da2", category: "a", val: 2 }),
        );
        unwrap(
          await appDb.insertOne(col, { id: "db1", category: "b", val: 3 }),
        );
      });

      it("deletes docs matching filter", async () => {
        unwrap(await appDb.deleteAll(col, { filter: { category: "a" } }));
        const remaining = unwrap(await appDb.getAll(col));
        expect(remaining).toHaveLength(1);
        expect(remaining[0].id).toBe("db1");
      });

      it("docs not matching filter survive", async () => {
        unwrap(await appDb.deleteAll(col, { filter: { category: "b" } }));
        const remaining = unwrap(await appDb.getAll(col));
        expect(remaining).toHaveLength(2);
        const ids = remaining.map((d) => d.id).sort();
        expect(ids).toEqual(["da1", "da2"]);
      });
    });

    describe("subscribeOne", () => {
      it("callback fires on update", async () => {
        unwrap(await appDb.insertOne(col, { id: "s1", val: 1 }));
        const cursor = unwrap(await appDb.subscribeOne(col, "s1"));
        const changes: SubscriptionChange[] = [];
        cursor.each((_err: Error | null, change: SubscriptionChange) => {
          changes.push(change);
        });
        unwrap(await appDb.updateOne(col, { id: "s1", val: 2 }));
        await new Promise((r) => setTimeout(r, 500));
        expect(changes.length).toBeGreaterThanOrEqual(1);
        const last = changes[changes.length - 1];
        expect(last.newDoc).toBeTruthy();
        try {
          await cursor.close();
        } catch {
          /* ignore */
        }
      });

      it("callback fires on delete", async () => {
        unwrap(await appDb.insertOne(col, { id: "s2", val: 1 }));
        const cursor = unwrap(await appDb.subscribeOne(col, "s2"));
        const changes: SubscriptionChange[] = [];
        cursor.each((_err: Error | null, change: SubscriptionChange) => {
          changes.push(change);
        });
        unwrap(await appDb.deleteOne(col, "s2"));
        await new Promise((r) => setTimeout(r, 500));
        expect(changes.length).toBeGreaterThanOrEqual(1);
        const last = changes[changes.length - 1];
        expect(last.newDoc).toBeNull();
        try {
          await cursor.close();
        } catch {
          /* ignore */
        }
      });

      it("close stops notifications", async () => {
        unwrap(await appDb.insertOne(col, { id: "s3", val: 1 }));
        const cursor = unwrap(await appDb.subscribeOne(col, "s3"));
        const changes: SubscriptionChange[] = [];
        cursor.each((_err: Error | null, change: SubscriptionChange) => {
          changes.push(change);
        });
        cursor.close();
        unwrap(await appDb.updateOne(col, { id: "s3", val: 2 }));
        await new Promise((r) => setTimeout(r, 200));
        expect(changes).toHaveLength(0);
      });
    });

    describe("subscribeAll", () => {
      it("callback fires on insert", async () => {
        const cursor = unwrap(await appDb.subscribeAll(col, {}));
        const changes: SubscriptionChange[] = [];
        cursor.each((_err: Error | null, change: SubscriptionChange) => {
          changes.push(change);
        });
        unwrap(await appDb.insertOne(col, { id: "sa1", val: 1 }));
        await new Promise((r) => setTimeout(r, 500));
        expect(changes.length).toBeGreaterThanOrEqual(1);
        try {
          await cursor.close();
        } catch {
          /* ignore */
        }
      });

      it("callback fires on delete", async () => {
        unwrap(await appDb.insertOne(col, { id: "sa2", val: 1 }));
        const cursor = unwrap(await appDb.subscribeAll(col, {}));
        const changes: SubscriptionChange[] = [];
        cursor.each((_err: Error | null, change: SubscriptionChange) => {
          changes.push(change);
        });
        unwrap(await appDb.deleteOne(col, "sa2"));
        await new Promise((r) => setTimeout(r, 500));
        expect(changes.length).toBeGreaterThanOrEqual(1);
        try {
          await cursor.close();
        } catch {
          /* ignore */
        }
      });
    });

    describe("collection management", () => {
      it("createCollection creates a new collection", async () => {
        const result = unwrap(await appDb.schema.createCollection("newcol"));
        expect(result).toBeTruthy();
        unwrap(await appDb.insertOne("newcol", { id: "1", x: 1 }));
        const doc = unwrap(await appDb.getOne("newcol", "1"));
        expect(doc).toMatchObject({ id: "1", x: 1 });
      });

      it("createCollection on existing collection does not throw", async () => {
        unwrap(await appDb.schema.createCollection("existcol"));
        const result = await appDb.schema.createCollection("existcol");
        expect(result.success).toBe(true);
      });

      it("createCollection many times at once: none fails", async () => {
        for (let round = 0; round < 5; round++) {
          const name = `racecol${round}`;
          const results = await Promise.all(
            Array.from({ length: 8 }, () =>
              appDb.schema.createCollection(name),
            ),
          );
          expect(results.every((r) => r.success)).toBe(true);
          expect(results.some((r) => r.success && r.value)).toBe(true);
        }
      });

      it("dropCollection removes collection", async () => {
        unwrap(await appDb.schema.createCollection("dropcol"));
        unwrap(await appDb.insertOne("dropcol", { id: "1", x: 1 }));
        unwrap(await appDb.schema.dropCollection("dropcol"));
        const result = await appDb.getAll("dropcol");
        expect(result.success).toBe(false);
      });

      it("listCollections includes created collections", async () => {
        unwrap(await appDb.schema.createCollection("listcol"));
        const collections = unwrap(await appDb.schema.listCollections());
        expect(collections).toContain("listcol");
      });
    });

    describe("database management", () => {
      // Schema namespace holds a single DB per factory; it lists none.
      it.skipIf(t.name === "PostgresDB (schema namespace)")(
        "listDatabases includes known databases",
        async () => {
          const dbs = await ctx().dbs.appData.list();
          const dbName = getDbName(ownerId, appId);
          expect(dbs).toContain(dbName);
        },
      );

      it("dropDatabase removes database", async () => {
        const { dbs } = ctx();
        const tempOwner = "temp-owner";
        const tempApp = "temp-app";
        const tempDbName = getDbName(tempOwner, tempApp);
        await createAppDB(dbs, tempDbName, tempOwner);

        await dbs.appData.drop(tempDbName);

        const result = await dbs.appData.open(tempDbName);
        expect(result.success).toBe(false);
      });
    });

    describe("error handling", () => {
      it("getOne on nonexistent collection returns error", async () => {
        const result = await appDb.getOne("nonexistent", "1");
        expect(result.success).toBe(false);
      });

      it("insertOne on nonexistent collection returns error", async () => {
        const result = await appDb.insertOne("nonexistent", { id: "1" });
        expect(result.success).toBe(false);
      });
    });
  });
}

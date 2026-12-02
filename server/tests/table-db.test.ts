import { describe, it, expect, beforeEach, afterEach } from "vitest";
import { getDbName } from "../db/names.ts";
import { migrateBazaar } from "../db/lifecycle/migrate.ts";
import { openTestDbs, type TestDbs, createAppDB } from "./helpers/context.ts";
import { unwrap } from "../types/result.ts";
import { getTableDbCases } from "./helpers/db-cases.ts";
import type { CollectionDB } from "../db/collection/types.ts";
import type { TableDB } from "../db/table/types.ts";
import type { ColumnDef } from "@bzr/bazaar-types";
import type { SubscriptionChange } from "../types/api.ts";

const testCases = getTableDbCases();

const ownerId = "table-test-owner";
const appId = "table-test-app";

const taskColumns: ColumnDef[] = [
  { name: "title", type: "string", required: true },
  { name: "done", type: "boolean", default: false },
  { name: "priority", type: "number" },
];

for (const t of testCases) {
  describe(`TableDB - ${t.name}`, () => {
    let dbs: TestDbs;
    let db: CollectionDB;
    let tableDb: TableDB;

    beforeEach(async () => {
      dbs = await openTestDbs(t.factory, t.factory);
      await migrateBazaar(dbs.bazaar);
      db = await createAppDB(dbs, getDbName(ownerId, appId), ownerId);
      tableDb = await unwrap(await dbs.appData.open(db.name)).tableDb();
    });

    afterEach(async () => {
      await dbs.reset();
    });

    describe("DDL", () => {
      it("creates a table and lists it", async () => {
        const result = await tableDb.schema.createTable("tasks", taskColumns);
        expect(result.success).toBe(true);
        expect(result.value).toBe(true);

        const listResult = await tableDb.schema.listTables();
        expect(listResult.success).toBe(true);
        expect(listResult.value).toContain("tasks");
      });

      it("returns false for duplicate create", async () => {
        await tableDb.schema.createTable("tasks", taskColumns);
        const result = await tableDb.schema.createTable("tasks", taskColumns);
        expect(result.success).toBe(true);
        expect(result.value).toBe(false);
      });

      it("describes a table", async () => {
        await tableDb.schema.createTable("tasks", taskColumns);
        const result = await tableDb.schema.describeTable("tasks");
        expect(result.success).toBe(true);
        const columns = result.value as ColumnDef[];
        expect(columns).toHaveLength(3);
        expect(columns.map((c) => c.name)).toEqual([
          "title",
          "done",
          "priority",
        ]);
        expect(columns[0].type).toBe("string");
        expect(columns[0].required).toBe(true);
        expect(columns[1].type).toBe("boolean");
        expect(columns[2].type).toBe("number");
      });

      it("returns null for non-existent table", async () => {
        const result = await tableDb.schema.describeTable("nonexistent");
        expect(result.success).toBe(true);
        expect(result.value).toBeNull();
      });

      it("drops a table", async () => {
        await tableDb.schema.createTable("tasks", taskColumns);
        const dropResult = await tableDb.schema.dropTable("tasks");
        expect(dropResult.success).toBe(true);

        const listResult = await tableDb.schema.listTables();
        expect(listResult.value).not.toContain("tasks");
      });
    });

    describe("Row CRUD", () => {
      beforeEach(async () => {
        await tableDb.schema.createTable("tasks", taskColumns);
      });

      it("inserts and retrieves a row", async () => {
        const insertResult = await tableDb.insert("tasks", {
          title: "Buy milk",
          done: false,
          priority: 3,
        });
        expect(insertResult.success).toBe(true);
        const id = insertResult.value as string;
        expect(id).toBeTruthy();

        const getResult = await tableDb.getById("tasks", id);
        expect(getResult.success).toBe(true);
        const row = getResult.value as Record<string, unknown>;
        expect(row.title).toBe("Buy milk");
        expect(row.done).toBe(false);
        expect(row.priority).toBe(3);
        expect(row.id).toBe(id);
      });

      it("applies DEFAULT on insert when field not provided", async () => {
        const insertResult = await tableDb.insert("tasks", {
          title: "Task without done",
        });
        expect(insertResult.success).toBe(true);
        const id = insertResult.value as string;

        const getResult = await tableDb.getById("tasks", id);
        const row = getResult.value as Record<string, unknown>;
        expect(row.title).toBe("Task without done");
        expect(row.done).toBe(false);
      });

      it("rejects insert with missing NOT NULL column", async () => {
        const result = await tableDb.insert("tasks", {
          done: true,
          priority: 5,
        });
        expect(result.success).toBe(false);
      });

      it("gets all rows", async () => {
        await tableDb.insert("tasks", { title: "A", priority: 1 });
        await tableDb.insert("tasks", { title: "B", priority: 2 });
        await tableDb.insert("tasks", { title: "C", priority: 3 });

        const result = await tableDb.query("tasks");
        expect(result.success).toBe(true);
        expect(result.value).toHaveLength(3);
      });

      it("filters rows", async () => {
        await tableDb.insert("tasks", { title: "Low", priority: 1 });
        await tableDb.insert("tasks", { title: "High", priority: 5 });

        const result = await tableDb.query("tasks", {
          where: { priority: { $gt: 3 } },
        });
        expect(result.success).toBe(true);
        expect(result.value).toHaveLength(1);
        expect((result.value as Record<string, unknown>[])[0].title).toBe(
          "High",
        );
      });

      it("orders rows", async () => {
        await tableDb.insert("tasks", { title: "B", priority: 2 });
        await tableDb.insert("tasks", { title: "A", priority: 1 });
        await tableDb.insert("tasks", { title: "C", priority: 3 });

        const result = await tableDb.query("tasks", {
          orderBy: { priority: "asc" },
        });
        expect(result.success).toBe(true);
        const titles = (result.value as Record<string, unknown>[]).map(
          (r) => r.title,
        );
        expect(titles).toEqual(["A", "B", "C"]);
      });

      it("supports select (column projection)", async () => {
        await tableDb.insert("tasks", {
          title: "Task",
          priority: 5,
          done: true,
        });

        const result = await tableDb.query("tasks", {
          select: ["title"],
        });
        expect(result.success).toBe(true);
        const row = (result.value as Record<string, unknown>[])[0];
        expect(row.id).toBeTruthy();
        expect(row.title).toBe("Task");
      });

      it("paginates with offset/limit", async () => {
        await tableDb.insert("tasks", { title: "A", priority: 1 });
        await tableDb.insert("tasks", { title: "B", priority: 2 });
        await tableDb.insert("tasks", { title: "C", priority: 3 });

        const result = await tableDb.query("tasks", {
          orderBy: { priority: "asc" },
          offset: 1,
          limit: 2,
        });
        expect(result.success).toBe(true);
        expect(result.value).toHaveLength(2);
      });

      it("updates a row", async () => {
        const insertResult = await tableDb.insert("tasks", {
          title: "Old",
          priority: 1,
        });
        const id = insertResult.value as string;

        await tableDb.update("tasks", id, { priority: 5 });

        const getResult = await tableDb.getById("tasks", id);
        const row = getResult.value as Record<string, unknown>;
        expect(row.title).toBe("Old");
        expect(row.priority).toBe(5);
      });

      it("replaces a row (upsert)", async () => {
        const insertResult = await tableDb.insert("tasks", {
          title: "Old",
          priority: 1,
          done: true,
        });
        const id = insertResult.value as string;

        await tableDb.upsert("tasks", {
          id,
          title: "New",
          priority: 10,
          done: false,
        });

        const getResult = await tableDb.getById("tasks", id);
        const row = getResult.value as Record<string, unknown>;
        expect(row.title).toBe("New");
        expect(row.priority).toBe(10);
        expect(row.done).toBe(false);
      });

      it("deletes a row", async () => {
        const insertResult = await tableDb.insert("tasks", {
          title: "Del",
        });
        const id = insertResult.value as string;

        await tableDb.delete("tasks", id);

        const getResult = await tableDb.getById("tasks", id);
        expect(getResult.value).toBeNull();
      });

      it("deletes all rows with filter", async () => {
        await tableDb.insert("tasks", {
          title: "Keep",
          priority: 1,
        });
        await tableDb.insert("tasks", {
          title: "Delete",
          priority: 5,
        });

        await tableDb.deleteWhere("tasks", {
          where: { priority: { $gt: 3 } },
        });

        const result = await tableDb.query("tasks");
        expect(result.value).toHaveLength(1);
        expect((result.value as Record<string, unknown>[])[0].title).toBe(
          "Keep",
        );
      });
    });

    describe("Schema Migrations", () => {
      beforeEach(async () => {
        await tableDb.schema.createTable("tasks", taskColumns);
      });

      it("adds a column", async () => {
        const result = await tableDb.schema.addColumn("tasks", {
          name: "description",
          type: "string",
        });
        expect(result.success).toBe(true);

        const columns = (await tableDb.schema.describeTable("tasks"))
          .value as ColumnDef[];
        expect(columns).toHaveLength(4);
        expect(columns[3].name).toBe("description");
      });

      it("removes a column", async () => {
        const result = await tableDb.schema.removeColumn("tasks", "priority");
        expect(result.success).toBe(true);

        const columns = (await tableDb.schema.describeTable("tasks"))
          .value as ColumnDef[];
        expect(columns).toHaveLength(2);
        expect(columns.map((c) => c.name)).not.toContain("priority");
      });

      it("renames a column", async () => {
        const result = await tableDb.schema.renameColumn(
          "tasks",
          "done",
          "completed",
        );
        expect(result.success).toBe(true);

        const columns = (await tableDb.schema.describeTable("tasks"))
          .value as ColumnDef[];
        expect(columns.map((c) => c.name)).toContain("completed");
        expect(columns.map((c) => c.name)).not.toContain("done");

        const insertResult = await tableDb.insert("tasks", {
          title: "Test",
          completed: true,
          priority: 1,
        });
        expect(insertResult.success).toBe(true);
      });
    });

    describe("Subscriptions", () => {
      it("sends rows entering, changing and leaving a filter", async () => {
        unwrap(await tableDb.schema.createTable("tasks", taskColumns));
        const changes: SubscriptionChange[] = [];
        const cursor = unwrap(
          await tableDb.subscribe("tasks", { where: { done: false } }),
        );
        cursor.each((_e, change) => changes.push(change));

        unwrap(await tableDb.insert("tasks", { id: "t1", title: "A" }));
        unwrap(await tableDb.update("tasks", "t1", { priority: 2 }));
        unwrap(await tableDb.update("tasks", "t1", { done: true }));
        unwrap(await tableDb.upsert("tasks", { id: "t2", title: "B" }));
        unwrap(await tableDb.delete("tasks", "t2"));
        unwrap(
          await tableDb.insertMany("tasks", [
            { id: "t3", title: "C" },
            { id: "t4", title: "D", done: true },
          ]),
        );
        unwrap(await tableDb.deleteWhere("tasks", { where: { id: "t3" } }));
        cursor.close();
        unwrap(await tableDb.insert("tasks", { id: "t5", title: "E" }));

        const summary = changes.map((c) => [
          c.oldDoc?.id ?? null,
          c.newDoc?.id ?? null,
        ]);
        expect(summary).toEqual([
          [null, "t1"],
          ["t1", "t1"],
          ["t1", null],
          [null, "t2"],
          ["t2", null],
          [null, "t3"],
          ["t3", null],
        ]);
        expect(changes[1]!.newDoc).toMatchObject({ title: "A", priority: 2 });
        expect(changes[1]!.oldDoc).toMatchObject({ priority: null });
      });
    });

    describe("Values and indices", () => {
      it("refuses a contains index on a column that isn't json", async () => {
        await tableDb.schema.createTable("tasks", taskColumns);
        const result = await tableDb.schema.createIndex("tasks", "t", "title", {
          contains: true,
        });
        expect(result.success).toBe(false);
        expect(result.error?.message).toBe("Column title is not json");
      });

      it("stores a Date in datetime and string columns", async () => {
        unwrap(
          await tableDb.schema.createTable("events", [
            { name: "at", type: "datetime", required: true },
            { name: "label", type: "string" },
          ]),
        );
        const at = new Date("2026-01-02T03:04:05.006Z");
        unwrap(await tableDb.insert("events", { id: "e1", at, label: at }));

        const row = unwrap(await tableDb.getById("events", "e1"));
        expect(new Date(row!.at as string).toISOString()).toBe(
          at.toISOString(),
        );
        if (t.name !== "MockDB") {
          expect(row!.label).toBe(at.toISOString());
        }
      });

      it("keeps a string in a json column a string", async () => {
        unwrap(
          await tableDb.schema.createTable("docs", [
            { name: "value", type: "json" },
          ]),
        );
        unwrap(await tableDb.insert("docs", { id: "d1", value: "openid" }));
        unwrap(await tableDb.insert("docs", { id: "d2", value: ["openid"] }));
        expect(unwrap(await tableDb.getById("docs", "d1"))!.value).toBe(
          "openid",
        );
        expect(unwrap(await tableDb.getById("docs", "d2"))!.value).toEqual([
          "openid",
        ]);
      });

      it.skipIf(t.name === "MockDB")(
        "refuses a row breaking a unique index, keeping its id",
        async () => {
          unwrap(await tableDb.schema.createTable("tasks", taskColumns));
          unwrap(
            await tableDb.schema.createIndex("tasks", "title", ["title"], {
              unique: true,
            }),
          );
          unwrap(await tableDb.insert("tasks", { id: "t1", title: "A" }));
          const dup = await tableDb.insert("tasks", { title: "A" });
          expect(dup.success).toBe(false);
          if (!dup.success) {
            expect(dup.error.type).toBe("DUPLICATE_VALUE");
            expect(dup.error.message).toMatch(/unique|duplicate/i);
          }
          const sameId = await tableDb.insert("tasks", {
            id: "t1",
            title: "B",
          });
          expect(sameId.success).toBe(false);
          if (!sameId.success) expect(sameId.error.type).toBe("DUPLICATE_ID");
        },
      );
    });

    describe("Collection coexistence", () => {
      it("collection and table can share the same name", async () => {
        unwrap(await db.schema.createCollection("items"));
        await tableDb.schema.createTable("items", [
          { name: "name", type: "string" },
        ]);

        unwrap(
          await db.insertOne("items", {
            id: "c1",
            name: "Collection item",
          }),
        );
        await tableDb.insert("items", { name: "Table item" });

        const colData = unwrap(await db.getOne("items", "c1"));
        expect(colData).not.toBeNull();
        expect((colData as Record<string, unknown>).name).toBe(
          "Collection item",
        );

        const tblData = unwrap(await tableDb.query("items"));
        expect(tblData).toHaveLength(1);
        expect((tblData as Record<string, unknown>[])[0].name).toBe(
          "Table item",
        );
      });
    });
  });
}

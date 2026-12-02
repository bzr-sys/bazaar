import { describe, it, expect, beforeAll, beforeEach } from "vitest";
import type { Doc } from "../../src/index";
import {
  createTestClient,
  uniqueCollectionName,
  type TestClient,
} from "./setup/test-client";

interface TestRow extends Doc {
  name: string;
  age?: number;
}

function waitFor<T>(timeout = 5000): {
  promise: Promise<T>;
  resolve: (value: T) => void;
  reject: (err: Error) => void;
} {
  let resolve!: (value: T) => void;
  let reject!: (err: Error) => void;
  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    const timer = setTimeout(
      () => rej(new Error("waitFor timed out")),
      timeout,
    );
    reject = (err) => {
      clearTimeout(timer);
      rej(err);
    };
  });
  return { promise, resolve, reject };
}

describe("Table API", () => {
  let client: TestClient;
  let tableName: string;

  beforeAll(async () => {
    client = await createTestClient();
  }, 15000);

  beforeEach(async () => {
    tableName = uniqueCollectionName("tbl");
    await client.bzr.tables.create(tableName, [
      { name: "name", type: "string", required: true },
      { name: "age", type: "number" },
    ]);
  });

  describe("insertOne", () => {
    it("should insert a row and return its ID", async () => {
      const tbl = client.bzr.table<TestRow>(tableName);
      const id = await tbl.insertOne({ name: "Alice" });
      expect(typeof id).toBe("string");
      expect(id.length).toBeGreaterThan(0);
    });
  });

  describe("getOne", () => {
    it("should get a row by ID", async () => {
      const tbl = client.bzr.table<TestRow>(tableName);
      const id = await tbl.insertOne({ name: "Bob", age: 25 });
      const row = await tbl.getOne(id);
      expect(row).not.toBeNull();
      expect(row!.id).toBe(id);
      expect(row!.name).toBe("Bob");
      expect(row!.age).toBe(25);
    });

    it("should return null for non-existent row", async () => {
      const tbl = client.bzr.table<TestRow>(tableName);
      await tbl.insertOne({ name: "placeholder" });
      const row = await tbl.getOne("nonexistent-id");
      expect(row).toBeNull();
    });
  });

  describe("getAll", () => {
    it("should get all rows", async () => {
      const tbl = client.bzr.table<TestRow>(tableName);
      await tbl.insertOne({ name: "Alice", age: 30 });
      await tbl.insertOne({ name: "Bob", age: 25 });

      const rows = await tbl.getAll();
      expect(rows.length).toBe(2);
    });

    it("should filter rows", async () => {
      const tbl = client.bzr.table<TestRow>(tableName);
      await tbl.insertOne({ name: "Alice", age: 30 });
      await tbl.insertOne({ name: "Bob", age: 25 });

      const rows = await tbl.getAll({ filter: { name: { $eq: "Alice" } } });
      expect(rows.length).toBe(1);
      expect(rows[0].name).toBe("Alice");
    });

    it("should respect limit", async () => {
      const tbl = client.bzr.table<TestRow>(tableName);
      await tbl.insertOne({ name: "A", age: 1 });
      await tbl.insertOne({ name: "B", age: 2 });
      await tbl.insertOne({ name: "C", age: 3 });

      const rows = await tbl.getAll({ limit: 2 });
      expect(rows.length).toBe(2);
    });

    it("should order rows", async () => {
      const tbl = client.bzr.table<TestRow>(tableName);
      await tbl.insertOne({ name: "B", age: 2 });
      await tbl.insertOne({ name: "A", age: 1 });
      await tbl.insertOne({ name: "C", age: 3 });

      const rows = await tbl.getAll({ orderBy: { name: "asc" } });
      expect(rows.map((r) => r.name)).toEqual(["A", "B", "C"]);
    });
  });

  describe("getPage", () => {
    it("should return paginated results", async () => {
      const tbl = client.bzr.table<TestRow>(tableName);
      await tbl.insertOne({ name: "A", age: 1 });
      await tbl.insertOne({ name: "B", age: 2 });
      await tbl.insertOne({ name: "C", age: 3 });

      const page = await tbl.getPage(0, 2);
      expect(page.length).toBe(2);

      const page2 = await tbl.getPage(1, 2);
      expect(page2.length).toBe(1);
    });
  });

  describe("updateOne", () => {
    it("should update a row", async () => {
      const tbl = client.bzr.table<TestRow>(tableName);
      const id = await tbl.insertOne({ name: "Alice", age: 30 });

      await tbl.updateOne(id, { age: 31 });
      const row = await tbl.getOne(id);
      expect(row!.name).toBe("Alice");
      expect(row!.age).toBe(31);
    });
  });

  describe("replaceOne", () => {
    it("should replace a row", async () => {
      const tbl = client.bzr.table<TestRow>(tableName);
      const id = await tbl.insertOne({ name: "Alice", age: 30 });

      await tbl.replaceOne(id, { name: "Carol" });
      const row = await tbl.getOne(id);
      expect(row!.name).toBe("Carol");
      expect(row!.age).toBeNull();
    });
  });

  describe("deleteOne", () => {
    it("should delete a row", async () => {
      const tbl = client.bzr.table<TestRow>(tableName);
      const id = await tbl.insertOne({ name: "ToDelete" });

      await tbl.deleteOne(id);
      const row = await tbl.getOne(id);
      expect(row).toBeNull();
    });
  });

  describe("deleteAll", () => {
    it("should delete all rows", async () => {
      const tbl = client.bzr.table<TestRow>(tableName);
      await tbl.insertOne({ name: "A" });
      await tbl.insertOne({ name: "B" });
      await tbl.insertOne({ name: "C" });

      await tbl.deleteAll();
      const rows = await tbl.getAll();
      expect(rows.length).toBe(0);
    });

    it("should delete rows matching filter", async () => {
      const tbl = client.bzr.table<TestRow>(tableName);
      await tbl.insertOne({ name: "Alice", age: 30 });
      await tbl.insertOne({ name: "Bob", age: 25 });
      await tbl.insertOne({ name: "Carol", age: 30 });

      await tbl.deleteAll({ age: { $eq: 30 } });
      const rows = await tbl.getAll();
      expect(rows.length).toBe(1);
      expect(rows[0].name).toBe("Bob");
    });
  });

  describe("subscribeAll", () => {
    it("should fire onAdd when a row is inserted", async () => {
      const tbl = client.bzr.table<TestRow>(tableName);

      const { promise, resolve } = waitFor<TestRow>();
      const unsub = await tbl.subscribeAll(
        {},
        {
          onAdd: (row) => resolve(row),
        },
      );

      await tbl.insertOne({ name: "new item" });
      const row = await promise;
      expect(row.name).toBe("new item");

      await unsub();
    });

    it("should fire onChange when a row is updated", async () => {
      const tbl = client.bzr.table<TestRow>(tableName);
      const id = await tbl.insertOne({ name: "original", age: 1 });

      const { promise, resolve } = waitFor<{
        oldDoc: TestRow;
        newDoc: TestRow;
      }>();
      const unsub = await tbl.subscribeAll(
        {},
        {
          onChange: (oldDoc, newDoc) => resolve({ oldDoc, newDoc }),
        },
      );

      await tbl.updateOne(id, { age: 2 });
      const { oldDoc, newDoc } = await promise;
      expect(oldDoc.age).toBe(1);
      expect(newDoc.age).toBe(2);

      await unsub();
    });

    it("should fire onDelete when a row is deleted", async () => {
      const tbl = client.bzr.table<TestRow>(tableName);
      const id = await tbl.insertOne({ name: "to delete" });

      const { promise, resolve } = waitFor<TestRow>();
      const unsub = await tbl.subscribeAll(
        {},
        {
          onDelete: (row) => resolve(row),
        },
      );

      await tbl.deleteOne(id);
      const deleted = await promise;
      expect(deleted.name).toBe("to delete");

      await unsub();
    });
  });

  describe("subscribeOne", () => {
    it("should fire onChange when the subscribed row is updated", async () => {
      const tbl = client.bzr.table<TestRow>(tableName);
      const id = await tbl.insertOne({ name: "watched", age: 0 });

      const { promise, resolve } = waitFor<{
        oldDoc: TestRow;
        newDoc: TestRow;
      }>();
      const unsub = await tbl.subscribeOne(id, {
        onChange: (oldDoc, newDoc) => resolve({ oldDoc, newDoc }),
      });

      await tbl.updateOne(id, { age: 5 });
      const { oldDoc, newDoc } = await promise;
      expect(oldDoc.age).toBe(0);
      expect(newDoc.age).toBe(5);

      await unsub();
    });

    it("should fire onDelete when the subscribed row is deleted", async () => {
      const tbl = client.bzr.table<TestRow>(tableName);
      const id = await tbl.insertOne({ name: "will be deleted" });

      const { promise, resolve } = waitFor<TestRow>();
      const unsub = await tbl.subscribeOne(id, {
        onDelete: (row) => resolve(row),
      });

      await tbl.deleteOne(id);
      const deleted = await promise;
      expect(deleted.name).toBe("will be deleted");

      await unsub();
    });
  });

  describe("unsubscribe", () => {
    it("should stop receiving events after unsubscribe", async () => {
      const tbl = client.bzr.table<TestRow>(tableName);

      const events: TestRow[] = [];
      const unsub = await tbl.subscribeAll(
        {},
        {
          onAdd: (row) => events.push(row),
        },
      );

      await tbl.insertOne({ name: "before unsub" });
      await new Promise((r) => setTimeout(r, 200));
      expect(events.length).toBe(1);

      await unsub();

      await tbl.insertOne({ name: "after unsub" });
      await new Promise((r) => setTimeout(r, 200));
      expect(events.length).toBe(1);
    });
  });
});

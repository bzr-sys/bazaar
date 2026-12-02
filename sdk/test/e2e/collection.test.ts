import { describe, it, expect, beforeAll, beforeEach } from "vitest";
import type { Doc } from "../../src/index";
import {
  createTestClient,
  uniqueCollectionName,
  type TestClient,
} from "./setup/test-client";

interface TestDoc extends Doc {
  name: string;
  age?: number;
}

describe("Collection API", () => {
  let client: TestClient;
  let collectionName: string;

  beforeAll(async () => {
    client = await createTestClient();
  }, 15000);

  beforeEach(() => {
    collectionName = uniqueCollectionName("doc");
  });

  describe("insertOne", () => {
    it("should insert a document and return its ID", async () => {
      const col = client.bzr.collection<TestDoc>(collectionName);
      const id = await col.insertOne({ name: "Alice" });
      expect(typeof id).toBe("string");
      expect(id.length).toBeGreaterThan(0);
    });

    it("should auto-create collection on first insert", async () => {
      const newCol = uniqueCollectionName("autocreate");
      const col = client.bzr.collection<TestDoc>(newCol);
      await col.insertOne({ name: "AutoCreated" });

      const list = await client.bzr.collections.list();
      expect(list).toContain(newCol);
    });
  });

  describe("getOne", () => {
    it("should get a document by ID", async () => {
      const col = client.bzr.collection<TestDoc>(collectionName);
      const id = await col.insertOne({ name: "Bob" });
      const doc = await col.getOne(id);
      expect(doc).not.toBeNull();
      expect(doc!.id).toBe(id);
      expect(doc!.name).toBe("Bob");
    });

    it("should return null for non-existent document", async () => {
      const col = client.bzr.collection<TestDoc>(collectionName);
      await col.insertOne({ name: "placeholder" });
      const doc = await col.getOne("nonexistent-id");
      expect(doc).toBeNull();
    });
  });

  describe("getAll", () => {
    it("should get all documents", async () => {
      const col = client.bzr.collection<TestDoc>(collectionName);
      await col.insertOne({ name: "Alice", age: 30 });
      await col.insertOne({ name: "Bob", age: 25 });

      const docs = await col.getAll();
      expect(docs.length).toBe(2);
    });

    it("should filter documents", async () => {
      const col = client.bzr.collection<TestDoc>(collectionName);
      await col.insertOne({ name: "Alice", age: 30 });
      await col.insertOne({ name: "Bob", age: 25 });

      const docs = await col.getAll({ name: { $eq: "Alice" } });
      expect(docs.length).toBe(1);
      expect(docs[0].name).toBe("Alice");
    });
  });

  describe("getPage", () => {
    it("should return paginated results", async () => {
      const col = client.bzr.collection<TestDoc>(collectionName);
      await col.insertOne({ name: "A", age: 1 });
      await col.insertOne({ name: "B", age: 2 });
      await col.insertOne({ name: "C", age: 3 });

      const page = await col.getPage(0, 2);
      expect(page.length).toBe(2);

      const page2 = await col.getPage(1, 2);
      expect(page2.length).toBe(1);
    });
  });

  describe("updateOne", () => {
    it("should update a document", async () => {
      const col = client.bzr.collection<TestDoc>(collectionName);
      const id = await col.insertOne({ name: "Alice", age: 30 });

      await col.updateOne(id, { age: 31 });
      const doc = await col.getOne(id);
      expect(doc!.name).toBe("Alice");
      expect(doc!.age).toBe(31);
    });
  });

  describe("replaceOne", () => {
    it("should replace a document", async () => {
      const col = client.bzr.collection<TestDoc>(collectionName);
      const id = await col.insertOne({ name: "Alice", age: 30 });

      await col.replaceOne(id, { name: "Carol" });
      const doc = await col.getOne(id);
      expect(doc!.name).toBe("Carol");
      expect(doc!.age).toBeUndefined();
    });
  });

  describe("deleteOne", () => {
    it("should delete a document", async () => {
      const col = client.bzr.collection<TestDoc>(collectionName);
      const id = await col.insertOne({ name: "ToDelete" });

      await col.deleteOne(id);
      const doc = await col.getOne(id);
      expect(doc).toBeNull();
    });
  });

  describe("deleteAll", () => {
    it("should delete all documents", async () => {
      const col = client.bzr.collection<TestDoc>(collectionName);
      await col.insertOne({ name: "A" });
      await col.insertOne({ name: "B" });
      await col.insertOne({ name: "C" });

      await col.deleteAll();
      const docs = await col.getAll();
      expect(docs.length).toBe(0);
    });
  });
});

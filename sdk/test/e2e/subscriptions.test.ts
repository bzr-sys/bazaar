import { describe, it, expect, beforeAll } from "vitest";
import type { Doc } from "../../src/index";
import {
  createTestClient,
  uniqueCollectionName,
  type TestClient,
} from "./setup/test-client";

interface TestDoc extends Doc {
  title: string;
  count?: number;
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

describe("Subscriptions", () => {
  let client: TestClient;

  beforeAll(async () => {
    client = await createTestClient();
  }, 15000);

  describe("subscribeAll", () => {
    it("should fire onAdd when a document is inserted", async () => {
      const colName = uniqueCollectionName("sub_add");
      const col = client.bzr.collection<TestDoc>(colName);
      await client.bzr.collections.create(colName);

      const { promise, resolve } = waitFor<TestDoc>();
      const unsub = await col.subscribeAll(
        {},
        {
          onAdd: (doc) => resolve(doc),
        },
      );

      await col.insertOne({ title: "new item" });
      const doc = await promise;
      expect(doc.title).toBe("new item");

      await unsub();
    });

    it("should fire onChange when a document is updated", async () => {
      const colName = uniqueCollectionName("sub_change");
      const col = client.bzr.collection<TestDoc>(colName);

      const id = await col.insertOne({ title: "original", count: 1 });

      const { promise, resolve } = waitFor<{
        oldDoc: TestDoc;
        newDoc: TestDoc;
      }>();
      const unsub = await col.subscribeAll(
        {},
        {
          onChange: (oldDoc, newDoc) => resolve({ oldDoc, newDoc }),
        },
      );

      await col.updateOne(id, { count: 2 });
      const { oldDoc, newDoc } = await promise;
      expect(oldDoc.count).toBe(1);
      expect(newDoc.count).toBe(2);

      await unsub();
    });

    it("should fire onDelete when a document is deleted", async () => {
      const colName = uniqueCollectionName("sub_del");
      const col = client.bzr.collection<TestDoc>(colName);

      const id = await col.insertOne({ title: "to delete" });

      const { promise, resolve } = waitFor<TestDoc>();
      const unsub = await col.subscribeAll(
        {},
        {
          onDelete: (doc) => resolve(doc),
        },
      );

      await col.deleteOne(id);
      const deleted = await promise;
      expect(deleted.title).toBe("to delete");

      await unsub();
    });
  });

  describe("subscribeOne", () => {
    it("should fire onChange when the subscribed document is updated", async () => {
      const colName = uniqueCollectionName("sub_one");
      const col = client.bzr.collection<TestDoc>(colName);

      const id = await col.insertOne({ title: "watched", count: 0 });

      const { promise, resolve } = waitFor<{
        oldDoc: TestDoc;
        newDoc: TestDoc;
      }>();
      const unsub = await col.subscribeOne(id, {
        onChange: (oldDoc, newDoc) => resolve({ oldDoc, newDoc }),
      });

      await col.updateOne(id, { count: 5 });
      const { oldDoc, newDoc } = await promise;
      expect(oldDoc.count).toBe(0);
      expect(newDoc.count).toBe(5);

      await unsub();
    });

    it("should fire onDelete when the subscribed document is deleted", async () => {
      const colName = uniqueCollectionName("sub_one_del");
      const col = client.bzr.collection<TestDoc>(colName);

      const id = await col.insertOne({ title: "will be deleted" });

      const { promise, resolve } = waitFor<TestDoc>();
      const unsub = await col.subscribeOne(id, {
        onDelete: (doc) => resolve(doc),
      });

      await col.deleteOne(id);
      const deleted = await promise;
      expect(deleted.title).toBe("will be deleted");

      await unsub();
    });
  });

  describe("unsubscribe", () => {
    it("should stop receiving events after unsubscribe", async () => {
      const colName = uniqueCollectionName("sub_unsub");
      const col = client.bzr.collection<TestDoc>(colName);
      await client.bzr.collections.create(colName);

      const events: TestDoc[] = [];
      const unsub = await col.subscribeAll(
        {},
        {
          onAdd: (doc) => events.push(doc),
        },
      );

      await col.insertOne({ title: "before unsub" });
      // Wait a bit for the event to arrive
      await new Promise((r) => setTimeout(r, 200));
      expect(events.length).toBe(1);

      await unsub();

      await col.insertOne({ title: "after unsub" });
      await new Promise((r) => setTimeout(r, 200));
      // Should still be 1 since we unsubscribed
      expect(events.length).toBe(1);
    });
  });
});

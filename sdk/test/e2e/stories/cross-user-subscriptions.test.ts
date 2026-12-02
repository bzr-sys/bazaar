import { describe, it, expect, beforeAll } from "vitest";
import {
  PermissionType,
  GranteeType,
  SendNotification,
  type Doc,
} from "../../../src/index";
import {
  createTestClient,
  uniqueCollectionName,
  type TestClient,
} from "../setup/test-client";

interface NoteDoc extends Doc {
  title: string;
  body?: string;
}

function waitFor<T>(timeout = 5000): {
  promise: Promise<T>;
  resolve: (value: T) => void;
} {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    setTimeout(() => rej(new Error("waitFor timed out")), timeout);
  });
  return { promise, resolve };
}

describe("Story: Cross-User Subscriptions", () => {
  let clientA: TestClient;
  let clientB: TestClient;

  beforeAll(async () => {
    clientA = await createTestClient({ name: "Publisher A" });
    localStorage.clear();
    clientB = await createTestClient({ name: "Subscriber B" });
  }, 30000);

  it("User B subscribes to User A's shared collection and gets live updates", async () => {
    // 1. User A creates collection, grants READ to User B
    const colName = uniqueCollectionName("notes");
    const colA = clientA.bzr.collection<NoteDoc>(colName);
    await clientA.bzr.collections.create(colName);

    await clientA.bzr.permissions.create(
      {
        collectionName: colName,
        granteeId: clientB.userId,
        types: [PermissionType.READ],
        granteeType: GranteeType.USER,
      },
      { createNotification: false, sendMessage: SendNotification.NEVER },
    );

    // 2. Wait for propagation
    await new Promise((r) => setTimeout(r, 500));

    // 3. User B creates context for User A's data
    const ctx = await clientB.bzr.createContext({ ownerId: clientA.userId });
    const colB = ctx.collection<NoteDoc>(colName);

    // 4. User B subscribes to User A's collection (subscribeAll)
    const addWaiter = waitFor<NoteDoc>();
    const changeWaiter = waitFor<{ oldDoc: NoteDoc; newDoc: NoteDoc }>();
    const deleteWaiter = waitFor<NoteDoc>();

    const unsub = await colB.subscribeAll(
      {},
      {
        onAdd: (doc) => addWaiter.resolve(doc),
        onChange: (oldDoc, newDoc) => changeWaiter.resolve({ oldDoc, newDoc }),
        onDelete: (doc) => deleteWaiter.resolve(doc),
      },
    );

    // 5. User A inserts a document - User B receives onAdd
    const docId = await colA.insertOne({ title: "Hello", body: "World" });
    const addedDoc = await addWaiter.promise;
    expect(addedDoc.title).toBe("Hello");
    expect(addedDoc.body).toBe("World");

    // 6. User A updates the document - User B receives onChange
    await colA.updateOne(docId, { body: "Updated" });
    const { oldDoc, newDoc } = await changeWaiter.promise;
    expect(oldDoc.body).toBe("World");
    expect(newDoc.body).toBe("Updated");

    // 7. User A deletes the document - User B receives onDelete
    await colA.deleteOne(docId);
    const deletedDoc = await deleteWaiter.promise;
    expect(deletedDoc.title).toBe("Hello");

    // 8. User B unsubscribes
    await unsub();
  });
});

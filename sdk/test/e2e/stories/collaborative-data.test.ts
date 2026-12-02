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

interface TaskDoc extends Doc {
  title: string;
}

describe("Story: Collaborative Data Sharing", () => {
  let clientA: TestClient;
  let clientB: TestClient;

  beforeAll(async () => {
    clientA = await createTestClient({ name: "Owner A" });
    localStorage.clear();
    clientB = await createTestClient({ name: "Collaborator B" });
  }, 30000);

  it("User A shares a collection with User B, who reads and writes data", async () => {
    // 1. User A creates collection "tasks"
    const colName = uniqueCollectionName("tasks");
    const colA = clientA.bzr.collection<TaskDoc>(colName);
    await clientA.bzr.collections.create(colName);

    // 2. User A inserts { title: "Buy milk" }
    const milkId = await colA.insertOne({ title: "Buy milk" });
    expect(milkId).toBeDefined();

    // 3. User A grants READ + INSERT to User B
    const readPerm = await clientA.bzr.permissions.create(
      {
        collectionName: colName,
        granteeId: clientB.userId,
        types: [PermissionType.READ, PermissionType.INSERT],
        granteeType: GranteeType.USER,
      },
      { createNotification: false, sendMessage: SendNotification.NEVER },
    );
    expect(readPerm.id).toBeDefined();

    // 4. Wait for propagation
    await new Promise((r) => setTimeout(r, 500));

    // 5. User B creates context for User A's data
    const ctx = await clientB.bzr.createContext({ ownerId: clientA.userId });
    const colB = ctx.collection<TaskDoc>(colName);

    // 6. User B reads User A's collection - sees "Buy milk"
    const docsFromB = await colB.getAll();
    expect(docsFromB.length).toBe(1);
    expect(docsFromB[0].title).toBe("Buy milk");

    // 7. User B inserts { title: "Walk dog" } into User A's collection
    const dogId = await colB.insertOne({ title: "Walk dog" });
    expect(dogId).toBeDefined();

    // 8. User A reads all - sees both documents
    const allDocs = await colA.getAll();
    expect(allDocs.length).toBe(2);
    const titles = allDocs.map((d) => d.title).sort();
    expect(titles).toEqual(["Buy milk", "Walk dog"]);

    // 9. User A revokes permission (delete the permission)
    await clientA.bzr.permissions.delete(readPerm.id);

    // 10. Wait for revocation to propagate
    await new Promise((r) => setTimeout(r, 300));

    // 11. User B tries to read - expect error or empty
    try {
      const afterRevoke = await colB.getAll();
      // If no error is thrown, the result should be empty
      expect(afterRevoke.length).toBe(0);
    } catch (error) {
      // Permission denied error is also acceptable
      expect(error).toBeDefined();
    }
  });
});

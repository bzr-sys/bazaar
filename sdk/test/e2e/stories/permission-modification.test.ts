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

interface ItemDoc extends Doc {
  name: string;
}

describe("Story: Permission Modification", () => {
  let clientA: TestClient;
  let clientB: TestClient;

  beforeAll(async () => {
    clientA = await createTestClient({ name: "Admin A" });
    localStorage.clear();
    clientB = await createTestClient({ name: "Member B" });
  }, 30000);

  it("Upgrade and downgrade permissions", async () => {
    // 1. User A creates collection, inserts data
    const colName = uniqueCollectionName("items");
    const colA = clientA.bzr.collection<ItemDoc>(colName);
    await clientA.bzr.collections.create(colName);

    await colA.insertOne({ name: "Existing item" });

    // 2. User A grants READ to User B
    const readPerm = await clientA.bzr.permissions.create(
      {
        collectionName: colName,
        granteeId: clientB.userId,
        types: [PermissionType.READ],
        granteeType: GranteeType.USER,
      },
      { createNotification: false, sendMessage: SendNotification.NEVER },
    );

    // 3. Wait, User B creates context
    await new Promise((r) => setTimeout(r, 500));
    const ctx = await clientB.bzr.createContext({ ownerId: clientA.userId });
    const colB = ctx.collection<ItemDoc>(colName);

    // 4. User B reads - succeeds
    const docs = await colB.getAll();
    expect(docs.length).toBe(1);
    expect(docs[0].name).toBe("Existing item");

    // 5. User B tries to insert - should fail (no INSERT permission)
    try {
      await colB.insertOne({ name: "Unauthorized item" });
      // If we reach here, the insert did not fail as expected
      expect.unreachable(
        "Insert should have been rejected without INSERT permission",
      );
    } catch (error) {
      expect(error).toBeDefined();
    }

    // 6. User A grants INSERT to User B (additional permission)
    const insertPerm = await clientA.bzr.permissions.create(
      {
        collectionName: colName,
        granteeId: clientB.userId,
        types: [PermissionType.INSERT],
        granteeType: GranteeType.USER,
      },
      { createNotification: false, sendMessage: SendNotification.NEVER },
    );

    // 7. Wait for propagation
    await new Promise((r) => setTimeout(r, 500));

    // 8. User B inserts - succeeds
    const newId = await colB.insertOne({ name: "Authorized item" });
    expect(newId).toBeDefined();

    // Verify User A sees both items
    const allDocs = await colA.getAll();
    expect(allDocs.length).toBe(2);

    // 9. User A deletes the INSERT permission
    await clientA.bzr.permissions.delete(insertPerm.id);

    // 10. Wait for propagation
    await new Promise((r) => setTimeout(r, 500));

    // 11. User B tries to insert - fails again
    try {
      await colB.insertOne({ name: "Should fail again" });
      expect.unreachable(
        "Insert should have been rejected after permission revocation",
      );
    } catch (error) {
      expect(error).toBeDefined();
    }

    // 12. User B reads - still succeeds (READ still active)
    const stillReadable = await colB.getAll();
    expect(stillReadable.length).toBe(2);
    const names = stillReadable.map((d) => d.name).sort();
    expect(names).toEqual(["Authorized item", "Existing item"]);
  });
});

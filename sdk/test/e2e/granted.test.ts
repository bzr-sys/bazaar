import { describe, it, expect, beforeAll } from "vitest";
import { PermissionType, GranteeType, SendNotification } from "../../src/index";
import {
  createTestClient,
  uniqueCollectionName,
  type TestClient,
} from "./setup/test-client";

describe("Granted Permissions API", () => {
  let clientA: TestClient;
  let clientB: TestClient;

  beforeAll(async () => {
    clientA = await createTestClient({ name: "Granter" });
    localStorage.clear();
    clientB = await createTestClient({ name: "Grantee" });
  }, 30000);

  it("should list granted permissions", async () => {
    const colName = uniqueCollectionName("granted");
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

    // Wait for the permission to propagate
    await new Promise((r) => setTimeout(r, 300));

    const granted = await clientB.bzr.permissions.granted.list();
    expect(granted.length).toBeGreaterThan(0);
  });

  it("should delete a granted permission", async () => {
    const colName = uniqueCollectionName("granted_del");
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

    await new Promise((r) => setTimeout(r, 300));

    const before = await clientB.bzr.permissions.granted.list({
      collectionName: colName,
    });
    expect(before.length).toBeGreaterThan(0);

    await clientB.bzr.permissions.granted.delete(before[0].id);

    const after = await clientB.bzr.permissions.granted.list({
      collectionName: colName,
    });
    const found = after.find((gp) => gp.id === before[0].id);
    expect(found).toBeUndefined();
  });

  it("should subscribe to granted permissions", async () => {
    const colName = uniqueCollectionName("granted_sub");
    await clientA.bzr.collections.create(colName);

    // Subscribe before granting
    const added = new Promise<any>((resolve) => {
      const timeout = setTimeout(() => resolve(null), 5000);
      clientB.bzr.permissions.granted
        .subscribe(
          {},
          {
            onAdd: (gp) => {
              clearTimeout(timeout);
              resolve(gp);
            },
          },
        )
        .catch(() => resolve(null));
    });

    // Wait for subscription to be established
    await new Promise((r) => setTimeout(r, 200));

    // Grant permission — should trigger onAdd
    await clientA.bzr.permissions.create(
      {
        collectionName: colName,
        granteeId: clientB.userId,
        types: [PermissionType.READ],
        granteeType: GranteeType.USER,
      },
      { createNotification: false, sendMessage: SendNotification.NEVER },
    );

    const granted = await added;
    expect(granted).not.toBeNull();
  });
});

import { describe, it, expect, beforeAll } from "vitest";
import { PermissionType, GranteeType, SendNotification } from "../../src/index";
import {
  createTestClient,
  uniqueCollectionName,
  type TestClient,
} from "./setup/test-client";

describe("Permissions API", () => {
  let clientA: TestClient;
  let clientB: TestClient;

  beforeAll(async () => {
    clientA = await createTestClient({ name: "User A" });
    localStorage.clear();
    clientB = await createTestClient({ name: "User B" });
  }, 30000);

  it("should create a permission", async () => {
    const colName = uniqueCollectionName("perm");
    await clientA.bzr.collections.create(colName);

    const result = await clientA.bzr.permissions.create(
      {
        collectionName: colName,
        granteeId: clientB.userId,
        types: [PermissionType.READ],
        granteeType: GranteeType.USER,
      },
      { createNotification: false, sendMessage: SendNotification.NEVER },
    );
    expect(result.id).toBeDefined();
    expect(typeof result.id).toBe("string");
  });

  it("should list permissions", async () => {
    const colName = uniqueCollectionName("perm_list");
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

    const permissions = await clientA.bzr.permissions.list({
      collectionName: colName,
    });
    expect(permissions.length).toBeGreaterThan(0);
    expect(permissions[0].collectionName).toBe(colName);
  });

  it("should delete a permission", async () => {
    const colName = uniqueCollectionName("perm_del");
    await clientA.bzr.collections.create(colName);

    const { id } = await clientA.bzr.permissions.create(
      {
        collectionName: colName,
        granteeId: clientB.userId,
        types: [PermissionType.READ],
        granteeType: GranteeType.USER,
      },
      { createNotification: false, sendMessage: SendNotification.NEVER },
    );

    await clientA.bzr.permissions.delete(id);

    const permissions = await clientA.bzr.permissions.list({
      collectionName: colName,
    });
    const found = permissions.find((p) => p.id === id);
    expect(found).toBeUndefined();
  });
});

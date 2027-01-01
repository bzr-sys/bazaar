import { describe, it, expect, beforeAll } from "vitest";
import { PermissionType } from "../../src/index";
import {
  createTestClient,
  uniqueCollectionName,
  type TestClient,
} from "./setup/test-client";

describe("Permission Links API", () => {
  let client: TestClient;

  beforeAll(async () => {
    client = await createTestClient();
  }, 15000);

  it("should create a permission link", async () => {
    const colName = uniqueCollectionName("link");
    await client.bzr.collections.create(colName);

    const link = await client.bzr.permissions.links.create(
      { collectionName: colName, types: [PermissionType.READ] },
      "Test link",
      5,
    );
    expect(link).toBeDefined();
    expect(link.id).toBeDefined();
    expect(link.url).toBeDefined();
  });

  it("takes its description and limit as options, and the permission type as a string", async () => {
    const colName = uniqueCollectionName("link_opts");
    await client.bzr.collections.create(colName);

    const link = await client.bzr.permissions.links.create(
      { collectionName: colName, types: ["read"] },
      { description: "Options link", limit: 3 },
    );
    const [listed] = await client.bzr.permissions.links.list({
      collectionName: colName,
      type: "read",
    });
    expect(listed).toEqual(
      expect.objectContaining({
        id: link.id,
        description: "Options link",
        limit: 3,
      }),
    );
  });

  it("should list permission links", async () => {
    const colName = uniqueCollectionName("link_list");
    await client.bzr.collections.create(colName);

    await client.bzr.permissions.links.create(
      { collectionName: colName, types: [PermissionType.READ] },
      "Listed link",
    );

    const links = await client.bzr.permissions.links.list({
      collectionName: colName,
    });
    expect(links.length).toBeGreaterThan(0);
  });

  it("should delete a permission link", async () => {
    const colName = uniqueCollectionName("link_del");
    await client.bzr.collections.create(colName);

    const link = await client.bzr.permissions.links.create(
      { collectionName: colName, types: [PermissionType.READ] },
      "To delete",
    );

    await client.bzr.permissions.links.delete(link.id);

    const links = await client.bzr.permissions.links.list({
      collectionName: colName,
    });
    const found = links.find((l) => l.id === link.id);
    expect(found).toBeUndefined();
  });

  it("should subscribe to link changes", async () => {
    const colName = uniqueCollectionName("link_sub");
    await client.bzr.collections.create(colName);

    const added = new Promise<any>((resolve) => {
      const timeout = setTimeout(() => resolve(null), 5000);
      client.bzr.permissions.links
        .subscribe(
          { collectionName: colName },
          {
            onAdd: (link) => {
              clearTimeout(timeout);
              resolve(link);
            },
          },
        )
        .catch(() => resolve(null));
    });

    // Wait for subscription to be established
    await new Promise((r) => setTimeout(r, 200));

    await client.bzr.permissions.links.create(
      { collectionName: colName, types: [PermissionType.READ] },
      "Subscribed link",
    );

    const link = await added;
    expect(link).not.toBeNull();
  });
});

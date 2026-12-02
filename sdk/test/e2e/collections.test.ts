import { describe, it, expect, beforeAll } from "vitest";
import {
  createTestClient,
  uniqueCollectionName,
  type TestClient,
} from "./setup/test-client";

describe("Collections API", () => {
  let client: TestClient;

  beforeAll(async () => {
    client = await createTestClient();
  }, 15000);

  it("should create a collection", async () => {
    const name = uniqueCollectionName("col_create");
    await client.bzr.collections.create(name);
    const list = await client.bzr.collections.list();
    expect(list).toContain(name);
  });

  it("should list collections", async () => {
    const name = uniqueCollectionName("col_list");
    await client.bzr.collections.create(name);
    const list = await client.bzr.collections.list();
    expect(Array.isArray(list)).toBe(true);
    expect(list).toContain(name);
  });

  it("should drop a collection", async () => {
    const name = uniqueCollectionName("col_drop");
    await client.bzr.collections.create(name);

    let list = await client.bzr.collections.list();
    expect(list).toContain(name);

    await client.bzr.collections.drop(name);
    list = await client.bzr.collections.list();
    expect(list).not.toContain(name);
  });
});

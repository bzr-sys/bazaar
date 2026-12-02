import { describe, it, expect, beforeAll } from "vitest";
import {
  createTestClient,
  uniqueHandle,
  type TestClient,
} from "./setup/test-client";

describe("Social API", () => {
  let client: TestClient;
  let handle: string;

  beforeAll(async () => {
    handle = uniqueHandle("social");
    client = await createTestClient({
      name: "Social User",
      handle,
    });
  }, 15000);

  it("should get current user info", async () => {
    const user = await client.bzr.social.getUser();
    expect(user).toBeDefined();
    expect(user.id).toBe(client.userId);
    expect(user.name).toBe("Social User");
  });

  it("should get user by ID", async () => {
    const user = await client.bzr.social.getUser({ userId: client.userId });
    expect(user).toBeDefined();
    expect(user.id).toBe(client.userId);
  });

  it("should get user by handle", async () => {
    const user = await client.bzr.social.getUser({ handle });
    expect(user).toBeDefined();
    expect(user.handle).toBe(handle);
  });

  it("should list contacts (initially empty)", async () => {
    const contacts = await client.bzr.social.contacts.list();
    expect(Array.isArray(contacts)).toBe(true);
  });

  it("should subscribe to contacts", async () => {
    // Verify subscribe returns an unsubscribe function without errors
    const unsub = await client.bzr.social.contacts.subscribe({
      onAdd: () => {},
    });
    expect(typeof unsub).toBe("function");
    await unsub();
  });
});

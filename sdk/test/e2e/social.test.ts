import { describe, it, expect, beforeAll, vi } from "vitest";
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

  it("gets many users in one call, in the order asked, unknown left out", async () => {
    const a = await createTestClient({ name: "Ana" });
    const b = await createTestClient({ name: "Bob" });
    const fresh = await createTestClient();
    const emit = vi.spyOn(
      (fresh.bzr as unknown as { connection: { emit: () => unknown } })
        .connection,
      "emit",
    );

    const users = await fresh.bzr.social.getUsers([
      b.userId,
      "nobody",
      fresh.userId,
      a.userId,
      b.userId,
    ]);

    expect(users.map((u) => u.name)).toEqual([
      "Bob",
      "Test User",
      "Ana",
      "Bob",
    ]);
    expect(emit.mock.calls.map((c) => c[0])).toEqual(["v1:users:getMany"]);
    // Known this session: no call
    expect(await fresh.bzr.social.getUser({ userId: a.userId })).toEqual(
      users[2],
    );
    await fresh.bzr.social.getUsers([a.userId, b.userId]);
    expect(emit).toHaveBeenCalledOnce();
  });

  it("a user asked twice at once is fetched once", async () => {
    const a = await createTestClient({ name: "Ana" });
    const fresh = await createTestClient();
    const emit = vi.spyOn(
      (fresh.bzr as unknown as { connection: { emit: () => unknown } })
        .connection,
      "emit",
    );
    const [one, two] = await Promise.all([
      fresh.bzr.social.getUser({ userId: a.userId }),
      fresh.bzr.social.getUser({ userId: a.userId }),
    ]);
    expect(one).toEqual(two);
    expect(emit).toHaveBeenCalledOnce();
  });

  it("an unknown user isn't kept: asked again, fetched again", async () => {
    const fresh = await createTestClient();
    const emit = vi.spyOn(
      (fresh.bzr as unknown as { connection: { emit: () => unknown } })
        .connection,
      "emit",
    );
    await expect(
      fresh.bzr.social.getUser({ userId: "nobody" }),
    ).rejects.toThrow("does not exist");
    await expect(
      fresh.bzr.social.getUser({ userId: "nobody" }),
    ).rejects.toThrow("does not exist");
    expect(emit).toHaveBeenCalledTimes(2);
  });

  it("peeks at users got this session, without a call", async () => {
    const a = await createTestClient({ name: "Ana" });
    const fresh = await createTestClient();
    expect(fresh.bzr.social.peekUser(a.userId)).toBeNull();
    await fresh.bzr.social.getUsers([a.userId]);
    expect(fresh.bzr.social.peekUser(a.userId)?.name).toBe("Ana");
    await vi.waitFor(() => expect(fresh.bzr.auth.user).not.toBeNull());
    expect(fresh.bzr.social.peekUser(fresh.userId)).toEqual(
      fresh.bzr.auth.user,
    );
  });
});

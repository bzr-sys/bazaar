import { describe, it, expect, beforeAll } from "vitest";
import { createTestClient, type TestClient } from "./setup/test-client";

describe("Permission Groups API", () => {
  let clientA: TestClient;
  let clientB: TestClient;

  beforeAll(async () => {
    clientA = await createTestClient({ name: "Group Owner" });
    localStorage.clear();
    clientB = await createTestClient({ name: "Group Member" });
  }, 30000);

  function getGroupsApi(client: TestClient) {
    return client.bzr.permissions.groups;
  }

  it("should create a group", async () => {
    const groups = getGroupsApi(clientA);
    // Groups require at least 1 member
    const { id } = await groups.create({
      label: "Test Group",
      members: [clientB.userId],
    });
    expect(id).toBeDefined();
    expect(typeof id).toBe("string");
  });

  it("should get a group by ID", async () => {
    const groups = getGroupsApi(clientA);
    const { id } = await groups.create({
      label: "Get Group",
      members: [clientB.userId],
    });

    const group = await groups.get(id);
    expect(group.id).toBe(id);
    expect(group.label).toBe("Get Group");
  });

  it("should list groups", async () => {
    const groups = getGroupsApi(clientA);
    await groups.create({ label: "Listed Group", members: [clientB.userId] });

    const list = await groups.list();
    expect(list.length).toBeGreaterThan(0);
  });

  it("should add a member to a group", async () => {
    const groups = getGroupsApi(clientA);
    const { id } = await groups.create({
      label: "Add Member",
      members: [clientA.userId],
    });

    await groups.addMember(id, clientB.userId);

    const group = await groups.get(id);
    expect(group.members).toContain(clientB.userId);
  });

  it("should remove a member from a group", async () => {
    const groups = getGroupsApi(clientA);
    const { id } = await groups.create({
      label: "Rm Member",
      members: [clientA.userId, clientB.userId],
    });

    await groups.removeMember(id, clientB.userId);

    const group = await groups.get(id);
    expect(group.members).not.toContain(clientB.userId);
  });

  it("should delete a group", async () => {
    const groups = getGroupsApi(clientA);
    const { id } = await groups.create({
      label: "Delete Group",
      members: [clientB.userId],
    });

    await groups.delete(id);

    const list = await groups.list();
    const found = list.find((g: any) => g.id === id);
    expect(found).toBeUndefined();
  });
});

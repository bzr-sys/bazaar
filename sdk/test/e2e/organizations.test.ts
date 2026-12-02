import { describe, it, expect, beforeAll } from "vitest";
import {
  createTestClient,
  uniqueHandle,
  type TestClient,
} from "./setup/test-client";
import { BAZAAR_URI } from "./setup/constants";

describe("Organizations API", () => {
  let client: TestClient;

  beforeAll(async () => {
    client = await createTestClient();
  }, 15000);

  it("should list organizations (empty for new user)", async () => {
    const orgs = await client.bzr.orgs.list();
    expect(Array.isArray(orgs)).toBe(true);
  });

  it("should list teams", async () => {
    const teams = await client.bzr.orgs.teams.list();
    expect(Array.isArray(teams)).toBe(true);
    expect(teams.length).toBeGreaterThanOrEqual(1);
  });

  it("should list user-type teams", async () => {
    const teams = await client.bzr.orgs.teams.list({ type: "user" });
    expect(Array.isArray(teams)).toBe(true);
    expect(teams.length).toBeGreaterThanOrEqual(1);
  });

  it("should get an org by ID and by handle", async () => {
    const handle = uniqueHandle("org");
    const res = await fetch(`${BAZAAR_URI}/api/v1/organizations`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Authorization: `Bearer ${client.auth.jwtToken}`,
      },
      body: JSON.stringify({ handle, name: "Get Org" }),
    });
    expect(res.status).toBe(200);
    const { id } = await res.json();

    expect(await client.bzr.orgs.get({ orgId: id })).toMatchObject({
      id,
      handle,
      name: "Get Org",
    });
    expect(await client.bzr.orgs.get({ handle })).toMatchObject({ id, handle });
  });
});

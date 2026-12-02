import { describe, expect, it } from "vitest";
import { normalizeOrgDetail } from "@/utils/org-detail";

describe("normalizeOrgDetail", () => {
  it("fills missing membership lists on a migrated org", () => {
    const org = normalizeOrgDetail({
      id: "bzr",
      name: "Bazaar",
      handle: "bzr",
      primaryTeam: {
        id: "bzr",
        name: "Entire org",
        admins: ["user-1"],
        members: [],
      },
    });

    expect(org).not.toBeNull();
    expect(org?.admins).toEqual([]);
    expect(org?.primaryTeam.admins).toEqual(["user-1"]);
    expect(org?.primaryTeam.members).toEqual([]);
    expect(org?.primaryTeam.invites).toEqual([]);
    expect(org?.primaryTeam.requests).toEqual([]);
  });

  it("keeps a missing primary team from throwing", () => {
    const org = normalizeOrgDetail({
      id: "bzr",
      name: "Bazaar",
      handle: "bzr",
    });

    expect(org?.primaryTeam.id).toBe("bzr");
    expect(org?.primaryTeam.invites).toEqual([]);
    expect(org?.primaryTeam.requests).toEqual([]);
  });

  it("rejects an empty payload", () => {
    expect(normalizeOrgDetail(null)).toBeNull();
    expect(normalizeOrgDetail(undefined)).toBeNull();
  });
});

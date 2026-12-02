import { isAdmin, isMember } from "../utils/auth-checks.ts";

describe("isAdmin", () => {
  it("returns true when userId is in admins", () => {
    expect(isAdmin({ admins: ["u1", "u2"] }, "u1")).toBe(true);
  });

  it("returns false when userId is not in admins", () => {
    expect(isAdmin({ admins: ["u1", "u2"] }, "u3")).toBe(false);
  });

  it("returns false for empty admins array", () => {
    expect(isAdmin({ admins: [] }, "u1")).toBe(false);
  });

  it("handles loosely-typed CollectionDB records", () => {
    const record: Record<string, unknown> = { id: "1", admins: ["u1"] };
    expect(isAdmin(record, "u1")).toBe(true);
    expect(isAdmin(record, "u2")).toBe(false);
  });

  it("returns false when admins is not an array", () => {
    const record: Record<string, unknown> = { id: "1" };
    expect(isAdmin(record, "u1")).toBe(false);
  });
});

describe("isMember", () => {
  it("returns true when userId is an admin", () => {
    expect(isMember({ admins: ["u1"], members: [] }, "u1")).toBe(true);
  });

  it("returns true when userId is a member", () => {
    expect(isMember({ admins: [], members: ["u2"] }, "u2")).toBe(true);
  });

  it("returns false when userId is neither admin nor member", () => {
    expect(isMember({ admins: ["u1"], members: ["u2"] }, "u3")).toBe(false);
  });

  it("returns false for empty arrays", () => {
    expect(isMember({ admins: [], members: [] }, "u1")).toBe(false);
  });

  it("handles loosely-typed CollectionDB records", () => {
    const record: Record<string, unknown> = {
      id: "1",
      admins: ["u1"],
      members: ["u2"],
    };
    expect(isMember(record, "u1")).toBe(true);
    expect(isMember(record, "u2")).toBe(true);
    expect(isMember(record, "u3")).toBe(false);
  });

  it("returns false when admins/members are not arrays", () => {
    const record: Record<string, unknown> = { id: "1" };
    expect(isMember(record, "u1")).toBe(false);
  });
});

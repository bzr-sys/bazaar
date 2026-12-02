import { describe, expect, it } from "vitest";
import { isProfileComplete, missingProfileFields } from "../utils/profile.ts";

describe("profile completeness", () => {
  it("needs both a handle and a name", () => {
    expect(isProfileComplete({ handle: "someone", name: "Someone" })).toBe(
      true,
    );
    expect(isProfileComplete({ handle: "someone" })).toBe(false);
    expect(isProfileComplete({ name: "Someone" })).toBe(false);
  });

  it("treats null and empty strings as missing", () => {
    expect(missingProfileFields({ handle: null, name: "" })).toEqual({
      requiresHandle: true,
      requiresName: true,
    });
  });
});

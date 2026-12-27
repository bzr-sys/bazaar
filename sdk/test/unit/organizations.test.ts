import { describe, it, expect, vi } from "vitest";
import { OrganizationsAPI } from "../../src/api/organizations";
import type { API } from "../../src/api/raw";

function popupPath(...args: Parameters<OrganizationsAPI["openPopup"]>) {
  const openPopup = vi.fn();
  new OrganizationsAPI({ openPopup } as unknown as API).openPopup(...args);
  return openPopup.mock.calls[0][0];
}

describe("organizations.openPopup", () => {
  it("opens the org list by default", () => {
    expect(popupPath()).toBe("/m/org");
    expect(popupPath(() => {})).toBe("/m/org?hasOnMessage");
  });

  it("opens the given org", () => {
    expect(popupPath(null, null, { orgId: "org 1" })).toBe(
      "/m/org?orgId=org%201",
    );
    expect(popupPath(() => {}, null, { orgId: "org-1" })).toBe(
      "/m/org?hasOnMessage&orgId=org-1",
    );
  });
});

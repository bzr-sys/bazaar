import { afterEach, describe, expect, it, vi } from "vitest";
import { logoutUtil } from "@/utils";
import { getLogoutUrl, getToken, setLogoutUrl, setToken } from "@/utils/token";

const workosLogout =
  "https://auth.example/user_management/sessions/logout?session_id=session_1";

describe("logoutUtil", () => {
  afterEach(() => {
    localStorage.clear();
    vi.unstubAllGlobals();
  });

  // Dropping the token alone kept the WorkOS session: the next login was the
  // same user, unasked
  it("ends the login's identity provider session", () => {
    const location = { href: "/", reload: vi.fn() };
    vi.stubGlobal("location", location);
    setToken("t");
    setLogoutUrl(workosLogout);

    logoutUtil();

    expect(location.href).toBe(workosLogout);
    expect(location.reload).not.toHaveBeenCalled();
    expect(getToken()).toBeNull();
    expect(getLogoutUrl()).toBeNull();
  });

  it("reloads when the login named no logout URL", () => {
    const location = { href: "/", reload: vi.fn() };
    vi.stubGlobal("location", location);
    setToken("t");

    logoutUtil();

    expect(location.href).toBe("/");
    expect(location.reload).toHaveBeenCalledOnce();
    expect(getToken()).toBeNull();
  });
});

import { afterEach, describe, expect, it, vi } from "vitest";

const post = vi.fn();
vi.mock("@/http", () => ({ http: { post: (...a: unknown[]) => post(...a) } }));

import { logOut } from "@/utils/log-out";
import { getToken, setToken } from "@/utils/token";

describe("logOut", () => {
  afterEach(() => {
    localStorage.clear();
    vi.unstubAllGlobals();
    post.mockReset();
  });

  it("ends the login on the server, then drops the token", async () => {
    vi.stubGlobal("location", { href: "/", reload: vi.fn() });
    setToken("t");
    post.mockImplementation(async () => {
      // Sent while the token is still there to send
      expect(getToken()).toBe("t");
    });

    await logOut();

    expect(post).toHaveBeenCalledWith("/auth/logout");
    expect(getToken()).toBeNull();
  });

  it("drops the token though the server can't be reached", async () => {
    vi.stubGlobal("location", { href: "/", reload: vi.fn() });
    setToken("t");
    post.mockRejectedValue(new Error("offline"));

    await logOut();

    expect(getToken()).toBeNull();
  });
});

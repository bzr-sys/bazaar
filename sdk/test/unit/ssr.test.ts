// @vitest-environment node
import { describe, it, expect, vi } from "vitest";
import { BazaarApp } from "../../src/index";

/** Rendering on a server (Next.js, Astro, SvelteKit): no window, storage or location */
describe("on a server", () => {
  it("has no browser globals here", () => {
    expect(typeof window).toBe("undefined");
    expect(typeof localStorage).toBe("undefined");
    expect(typeof location).toBe("undefined");
  });

  it("constructs without touching them, logged out", () => {
    const onLogin = vi.fn(async () => {});
    const bzr = new BazaarApp({ appId: "a", onLogin });
    expect(bzr.auth.status).toBe("loggedOut");
    expect(bzr.auth.user).toBeNull();
    expect(bzr.isLoggedIn()).toBe(false);
    expect(bzr.isConnected()).toBe(false);
    bzr.logOut();
    expect(onLogin).not.toHaveBeenCalled();
  });

  it("refuses to log in, and calls fail as logged out", async () => {
    const bzr = new BazaarApp({ appId: "a" });
    await expect(bzr.login()).rejects.toThrow("Login needs a browser");
    await expect(bzr.collection("x").getAll()).rejects.toThrow(
      "Uninitialized data API",
    );
  });
});

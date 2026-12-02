import { h } from "vue";
import { createPinia, setActivePinia } from "pinia";
import { createMemoryHistory, createRouter, type Router } from "vue-router";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const httpGet = vi.hoisted(() => vi.fn());

vi.mock("@/http", () => ({
  http: {
    get: httpGet,
    put: vi.fn(),
    post: vi.fn(),
    delete: vi.fn(),
    defaults: { headers: { common: {} } },
  },
  getHttpErrorMessage: (e: unknown) =>
    e instanceof Error ? e.message : "error",
}));

// A deployment whose accounts can be busy for a while
vi.mock("@/extensions", () => ({
  extensions: {
    accountBusy: (info: { busy?: boolean }) => info.busy === true,
  },
}));

import { profileGuard } from "./profile-guard";

const blank = { render: () => h("div") };
const OAUTH_PATH =
  "/oauth2?client_id=test&response_type=code&redirect_uri=http%3A%2F%2Flocalhost%3A5173%2F";

describe("profileGuard", () => {
  let router: Router;
  let stored: Map<string, string>;

  beforeEach(async () => {
    sessionStorage.clear();
    stored = new Map([["token", "tok"]]);
    vi.stubGlobal("localStorage", {
      getItem: (k: string) => stored.get(k) ?? null,
      setItem: (k: string, v: string) => stored.set(k, v),
      removeItem: (k: string) => stored.delete(k),
    });
    setActivePinia(createPinia());
    router = createRouter({
      history: createMemoryHistory(),
      routes: [
        { path: "/", name: "home", component: blank },
        { path: "/account", name: "account", component: blank },
        { path: "/oauth2", name: "oauth2Login", component: blank },
        { path: "/l/:linkId", name: "link", component: blank },
        {
          path: "/login",
          name: "login",
          component: blank,
          meta: { allowIncompleteProfile: true },
        },
        {
          path: "/auth/callback",
          name: "authCallback",
          component: blank,
          meta: { allowIncompleteProfile: true },
        },
        {
          path: "/onboarding",
          name: "onboarding",
          component: blank,
          meta: { allowIncompleteProfile: true },
        },
        {
          path: "/p/:handle",
          name: "profile",
          component: blank,
          meta: { allowIncompleteProfile: true },
        },
      ],
    });
    router.beforeEach(profileGuard);
  });

  afterEach(() => {
    vi.unstubAllGlobals();
    vi.clearAllMocks();
  });

  function meIs(user: Record<string, unknown>) {
    httpGet.mockImplementation((url: string) =>
      url === "/users"
        ? Promise.resolve({ data: { id: "u1", ...user } })
        : Promise.reject(new Error(`unexpected ${url}`)),
    );
  }

  it.each([
    ["the authorize page", OAUTH_PATH],
    ["a share link", "/l/link-1"],
    ["the dashboard", "/"],
  ])(
    "sends an incomplete profile from %s to onboarding and stores the return URL",
    async (_label, path) => {
      meIs({ handle: "", name: "" });

      await router.push(path);

      expect(router.currentRoute.value.name).toBe("onboarding");
      expect(sessionStorage.getItem("authReturnTo")).toBe(
        new URL(path, window.location.origin).href,
      );
    },
  );

  it.each([
    ["the dashboard", "/"],
    ["the authorize page", OAUTH_PATH],
  ])(
    "sends a busy account from %s to the account page",
    async (_label, path) => {
      meIs({ handle: "someone", name: "Some One", busy: true });

      await router.push(path);

      expect(router.currentRoute.value.name).toBe("account");
    },
  );

  it("leaves an account that isn't busy where it was going", async () => {
    meIs({ handle: "someone", name: "Some One" });

    await router.push("/");

    expect(router.currentRoute.value.name).toBe("home");
  });

  it("treats a missing name as incomplete", async () => {
    meIs({ handle: "someone" });

    await router.push("/l/link-1");

    expect(router.currentRoute.value.name).toBe("onboarding");
  });

  it("lets a complete profile through without storing a return URL", async () => {
    meIs({ handle: "someone", name: "Someone" });

    await router.push(OAUTH_PATH);

    expect(router.currentRoute.value.fullPath).toBe(OAUTH_PATH);
    expect(sessionStorage.getItem("authReturnTo")).toBeNull();
  });

  it.each(["/login", "/auth/callback?code=c", "/onboarding", "/p/someone"])(
    "does not redirect %s",
    async (path) => {
      meIs({ handle: "", name: "" });

      await router.push(path);

      expect(router.currentRoute.value.fullPath).toBe(path);
      expect(httpGet).not.toHaveBeenCalled();
      expect(sessionStorage.getItem("authReturnTo")).toBeNull();
    },
  );

  it("leaves logged-out visitors alone", async () => {
    stored.delete("token");

    await router.push(OAUTH_PATH);

    expect(router.currentRoute.value.fullPath).toBe(OAUTH_PATH);
    expect(httpGet).not.toHaveBeenCalled();
  });

  it("does not lock a user out when their profile cannot be loaded", async () => {
    httpGet.mockRejectedValue(new Error("network"));

    await router.push(OAUTH_PATH);

    expect(router.currentRoute.value.fullPath).toBe(OAUTH_PATH);
  });
});

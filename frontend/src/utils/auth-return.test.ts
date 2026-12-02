import { describe, expect, it } from "vitest";
import { createPinia, setActivePinia } from "pinia";
import router from "@/router";
import { useStateStore } from "@/stores/state";
import {
  authReturnToNavigate,
  authReturnToStore,
  postLoginPath,
} from "@/utils/auth-return";

const origin = "https://cloud.example.test";

describe("auth return url", () => {
  it("does not send a login-page sign-in back to the login page", () => {
    expect(authReturnToStore(`${origin}/login`)).toBe(`${origin}/`);
  });

  it("keeps the page the user was trying to open", () => {
    expect(authReturnToStore(`${origin}/login?redirectedFrom=%2Faccount`)).toBe(
      `${origin}/account`,
    );
  });

  it("returns to a management page after sign-in", () => {
    expect(
      authReturnToStore(
        `${origin}/login?redirectedFrom=${encodeURIComponent("/m/org?hasOnMessage")}`,
      ),
    ).toBe(`${origin}/m/org?hasOnMessage`);
  });

  it("keeps oauth and link pages so the callback can resume them", () => {
    const oauth = `${origin}/oauth2?client_id=app`;
    expect(authReturnToStore(oauth)).toBe(oauth);
  });

  it("drops a stored login url and foreign origins", () => {
    expect(authReturnToNavigate(`${origin}/login`, origin)).toBe(`${origin}/`);
    expect(authReturnToNavigate("https://evil.example/account", origin)).toBe(
      null,
    );
    expect(authReturnToNavigate(`${origin}/oauth2?client_id=app`, origin)).toBe(
      `${origin}/oauth2?client_id=app`,
    );
  });

  it("ignores open redirects hidden in redirectedFrom", () => {
    expect(postLoginPath("https://evil.example")).toBe("/");
    expect(postLoginPath("//evil.example")).toBe("/");
    expect(postLoginPath("/login")).toBe("/");
    expect(postLoginPath("/account?tab=usage")).toBe("/account?tab=usage");
  });
});

describe("dev login navigation", () => {
  it("leaves the login page once a token is stored", async () => {
    // The router's profile guard reads the signed-in user from the store.
    setActivePinia(createPinia());
    const store = useStateStore();
    store.info.id = "dev-user";
    store.info.handle = "devuser";
    store.info.name = "Dev User";
    localStorage.removeItem("token");
    await router.replace("/login");
    await router.push("/account");
    expect(router.currentRoute.value.name).toBe("login");

    localStorage.setItem("token", "dev-token");
    const next = postLoginPath(
      router.currentRoute.value.redirectedFrom?.fullPath ??
        (typeof router.currentRoute.value.query.redirectedFrom === "string"
          ? router.currentRoute.value.query.redirectedFrom
          : undefined),
    );
    await router.push(next);
    expect(router.currentRoute.value.name).not.toBe("login");
    expect(router.currentRoute.value.path).toBe("/account");
    localStorage.removeItem("token");
  });
});

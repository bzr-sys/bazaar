import { createApp, h, nextTick, type App } from "vue";
import { createPinia, setActivePinia } from "pinia";
import {
  RouterView,
  createMemoryHistory,
  createRouter,
  type Router,
} from "vue-router";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  AUTH_NONCE_STORAGE_KEY,
  AUTH_PEER_STORAGE_KEY,
  AUTH_POPUP_MESSAGE,
  AUTH_POPUP_STORAGE_KEY,
} from "@/utils/auth-popup";

const httpPost = vi.hoisted(() => vi.fn());

vi.mock("@/http", () => ({
  http: {
    get: vi.fn(),
    put: vi.fn(),
    post: httpPost,
    delete: vi.fn(),
    defaults: { headers: { common: {} } },
  },
  getHttpErrorMessage: (e: unknown) =>
    e instanceof Error ? e.message : "error",
}));

import AuthCallbackView from "./AuthCallbackView.vue";

const ORIGIN = "http://localhost:3377";
const blank = { render: () => h("div") };

async function flush() {
  for (let i = 0; i < 8; i++) {
    await new Promise((r) => setTimeout(r, 0));
    await nextTick();
  }
}

describe("AuthCallbackView in the AuthKit popup", () => {
  let host: HTMLDivElement;
  let app: App;
  let router: Router;
  let opener: { closed: boolean; postMessage: ReturnType<typeof vi.fn> };
  let fakeLocation: { href: string; origin: string };
  let closeSpy: ReturnType<typeof vi.fn>;
  const realLocation = window.location;

  beforeEach(() => {
    sessionStorage.clear();
    sessionStorage.setItem(AUTH_POPUP_STORAGE_KEY, "1");
    sessionStorage.setItem(AUTH_NONCE_STORAGE_KEY, "n");
    sessionStorage.setItem("authReturnTo", `${ORIGIN}/m/org?hasOnMessage`);
    opener = { closed: false, postMessage: vi.fn() };
    Object.defineProperty(window, "opener", {
      value: opener,
      configurable: true,
    });
    fakeLocation = {
      href: `${ORIGIN}/auth/callback?code=c`,
      origin: ORIGIN,
    };
    Object.defineProperty(window, "location", {
      value: fakeLocation,
      configurable: true,
    });
    closeSpy = vi.fn();
    vi.stubGlobal("close", closeSpy);
  });

  afterEach(() => {
    app?.unmount();
    host?.remove();
    Object.defineProperty(window, "opener", {
      value: null,
      configurable: true,
    });
    Object.defineProperty(window, "location", {
      value: realLocation,
      configurable: true,
    });
    vi.unstubAllGlobals();
    vi.clearAllMocks();
  });

  async function runCallback(needsOnboarding: boolean) {
    httpPost.mockResolvedValue({
      data: {
        token: "tok",
        needsOnboarding,
        logoutUrl: "https://auth.example/logout?session_id=s",
      },
    });
    const pinia = createPinia();
    setActivePinia(pinia);
    router = createRouter({
      history: createMemoryHistory(),
      routes: [
        { path: "/", component: blank },
        { path: "/login", name: "login", component: blank },
        {
          path: "/onboarding",
          name: "onboarding",
          component: blank,
        },
        { path: "/auth/callback", component: AuthCallbackView },
      ],
    });
    await router.push("/auth/callback?code=c&state=s");
    await router.isReady();

    host = document.createElement("div");
    document.body.appendChild(host);
    app = createApp({ render: () => h(RouterView) });
    app.use(pinia);
    app.use(router);
    app.mount(host);
    await flush();
  }

  it("waits for onboarding before handing the token to the opener", async () => {
    await runCallback(true);

    expect(router.currentRoute.value.name).toBe("onboarding");
    expect(opener.postMessage).not.toHaveBeenCalled();
    expect(closeSpy).not.toHaveBeenCalled();
    // Onboarding needs both to finish the popup.
    expect(sessionStorage.getItem(AUTH_POPUP_STORAGE_KEY)).toBe("1");
    expect(sessionStorage.getItem("authReturnTo")).toBe(
      `${ORIGIN}/m/org?hasOnMessage`,
    );
  });

  it("sends the state and this tab's nonce, once", async () => {
    await runCallback(false);

    expect(httpPost).toHaveBeenCalledWith("/auth/callback", {
      code: "c",
      state: "s",
      nonce: "n",
    });
    expect(sessionStorage.getItem(AUTH_NONCE_STORAGE_KEY)).toBeNull();
  });

  it("names the peer server this tab sent the user to, once", async () => {
    sessionStorage.setItem(AUTH_PEER_STORAGE_KEY, "https://peer.example");
    await runCallback(false);

    expect(httpPost).toHaveBeenCalledWith("/auth/callback", {
      code: "c",
      state: "s",
      nonce: "n",
      peer: "https://peer.example",
    });
    expect(sessionStorage.getItem(AUTH_PEER_STORAGE_KEY)).toBeNull();
  });

  it("hands the token to the opener and closes when no onboarding is needed", async () => {
    await runCallback(false);

    expect(opener.postMessage).toHaveBeenCalledWith(
      {
        type: AUTH_POPUP_MESSAGE,
        token: "tok",
        // Logging out in the opener ends the identity provider session too
        logoutUrl: "https://auth.example/logout?session_id=s",
      },
      ORIGIN,
    );
    expect(closeSpy).toHaveBeenCalledOnce();
    expect(sessionStorage.getItem(AUTH_POPUP_STORAGE_KEY)).toBeNull();
  });
});

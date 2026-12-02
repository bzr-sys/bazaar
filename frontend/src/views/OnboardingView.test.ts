import { createApp, defineComponent, h, nextTick, type App } from "vue";
import { createPinia, setActivePinia } from "pinia";
import {
  RouterView,
  createMemoryHistory,
  createRouter,
  type Router,
} from "vue-router";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { AUTH_POPUP_MESSAGE, AUTH_POPUP_STORAGE_KEY } from "@/utils/auth-popup";

const httpGet = vi.hoisted(() => vi.fn());
const httpPost = vi.hoisted(() => vi.fn());

vi.mock("@/http", () => ({
  http: {
    get: httpGet,
    put: vi.fn(),
    post: httpPost,
    delete: vi.fn(),
    defaults: { headers: { common: {} } },
  },
  getHttpErrorMessage: (e: unknown) =>
    e instanceof Error ? e.message : "error",
}));

// No deployment fields, unless a test sets some
const deployment = vi.hoisted(() => ({ extensions: undefined as unknown }));
vi.mock("@/extensions", () => ({
  get extensions() {
    return deployment.extensions;
  },
}));

import OnboardingView from "./OnboardingView.vue";

const ORIGIN = "http://localhost:3377";
const RETURN_TO = `${ORIGIN}/m/org?hasOnMessage`;
const blank = { render: () => h("div") };

async function flush() {
  for (let i = 0; i < 8; i++) {
    await new Promise((r) => setTimeout(r, 0));
    await nextTick();
  }
}

describe("OnboardingView", () => {
  let host: HTMLDivElement;
  let app: App;
  let router: Router;
  let opener: { closed: boolean; postMessage: ReturnType<typeof vi.fn> };
  let fakeLocation: { href: string; origin: string };
  let closeSpy: ReturnType<typeof vi.fn>;
  const realLocation = window.location;

  beforeEach(() => {
    sessionStorage.clear();
    sessionStorage.setItem("authReturnTo", RETURN_TO);
    const stored = new Map([["token", "tok"]]);
    vi.stubGlobal("localStorage", {
      getItem: (k: string) => stored.get(k) ?? null,
      setItem: (k: string, v: string) => stored.set(k, v),
      removeItem: (k: string) => stored.delete(k),
    });
    opener = { closed: false, postMessage: vi.fn() };
    Object.defineProperty(window, "opener", {
      value: opener,
      configurable: true,
    });
    fakeLocation = { href: `${ORIGIN}/onboarding`, origin: ORIGIN };
    Object.defineProperty(window, "location", {
      value: fakeLocation,
      configurable: true,
    });
    closeSpy = vi.fn();
    vi.stubGlobal("close", closeSpy);
    httpGet.mockResolvedValue({ data: {} });
    httpPost.mockResolvedValue({ data: { user: {} } });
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

  async function completeSetup() {
    const pinia = createPinia();
    setActivePinia(pinia);
    router = createRouter({
      history: createMemoryHistory(),
      routes: [
        { path: "/", component: blank },
        { path: "/onboarding", component: OnboardingView },
      ],
    });
    await router.push("/onboarding");
    await router.isReady();

    host = document.createElement("div");
    document.body.appendChild(host);
    app = createApp({ render: () => h(RouterView) });
    app.use(pinia);
    app.use(router);
    app.mount(host);
    await flush();

    for (const [id, value] of [
      ["handle", "newuser"],
      ["name", "New User"],
    ]) {
      const input = host.querySelector<HTMLInputElement>(`#${id}`)!;
      input.value = value!;
      input.dispatchEvent(new Event("input"));
    }
    host.querySelector("form")!.dispatchEvent(new Event("submit"));
    await flush();
  }

  it("hands the token to the opener and closes when it runs in the AuthKit popup", async () => {
    sessionStorage.setItem(AUTH_POPUP_STORAGE_KEY, "1");

    await completeSetup();

    expect(httpPost).toHaveBeenCalledWith("/auth/complete-profile", {
      handle: "newuser",
      name: "New User",
    });
    expect(opener.postMessage).toHaveBeenCalledWith(
      { type: AUTH_POPUP_MESSAGE, token: "tok" },
      ORIGIN,
    );
    expect(closeSpy).toHaveBeenCalledOnce();
    expect(sessionStorage.getItem(AUTH_POPUP_STORAGE_KEY)).toBeNull();
    expect(sessionStorage.getItem("authReturnTo")).toBeNull();
  });

  it("resumes the stored page without messaging an opener outside a popup", async () => {
    await completeSetup();

    expect(opener.postMessage).not.toHaveBeenCalled();
    expect(closeSpy).not.toHaveBeenCalled();
    expect(fakeLocation.href).toBe(RETURN_TO);
  });

  it("sends what a deployment's fields add", async () => {
    deployment.extensions = {
      profileFields: defineComponent({
        emits: ["update:modelValue"],
        setup(_props, { emit }) {
          emit("update:modelValue", { color: "blue" });
          return () => h("div");
        },
      }),
    };

    await completeSetup();
    deployment.extensions = undefined;

    expect(httpPost).toHaveBeenCalledWith("/auth/complete-profile", {
      handle: "newuser",
      name: "New User",
      color: "blue",
    });
  });
});

import { createApp, nextTick, type App } from "vue";
import { createPinia, setActivePinia } from "pinia";
import { createMemoryHistory, createRouter } from "vue-router";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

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

import LoginFlow from "./LoginFlow.vue";
import {
  AUTH_NONCE_STORAGE_KEY,
  AUTH_PEER_STORAGE_KEY,
} from "@/utils/auth-popup";

const OAUTH_URL =
  "http://localhost:3377/oauth2?client_id=test&response_type=code&redirect_uri=http%3A%2F%2Flocalhost%3A5173%2F";

async function flush() {
  for (let i = 0; i < 8; i++) {
    await Promise.resolve();
    await nextTick();
  }
}

describe("LoginFlow dev login", () => {
  let host: HTMLDivElement;
  let app: App;
  let fakeLocation: { href: string; origin: string };
  const realLocation = window.location;

  beforeEach(() => {
    sessionStorage.clear();
    fakeLocation = { href: OAUTH_URL, origin: "http://localhost:3377" };
    Object.defineProperty(window, "location", {
      value: fakeLocation,
      configurable: true,
    });
  });

  afterEach(() => {
    app?.unmount();
    host?.remove();
    Object.defineProperty(window, "location", {
      value: realLocation,
      configurable: true,
    });
    vi.clearAllMocks();
  });

  async function signUp(dataFromDevLogin: Record<string, unknown>) {
    httpGet.mockResolvedValue({ data: { method: "dev" } });
    httpPost.mockResolvedValue({ data: dataFromDevLogin });
    const doLogin = vi.fn();

    const pinia = createPinia();
    setActivePinia(pinia);
    const router = createRouter({
      history: createMemoryHistory(),
      routes: [{ path: "/oauth2", component: { template: "<div />" } }],
    });
    await router.push("/oauth2");
    await router.isReady();

    host = document.createElement("div");
    document.body.appendChild(host);
    app = createApp(LoginFlow, { doLogin });
    app.use(pinia);
    app.use(router);
    app.mount(host);
    await flush();

    const input = host.querySelector<HTMLInputElement>("#email")!;
    input.value = "new@example.com";
    input.dispatchEvent(new Event("input"));
    host.querySelector("form")!.dispatchEvent(new Event("submit"));
    await flush();
    return doLogin;
  }

  it("keeps the OAuth page as the return target when a new user must onboard", async () => {
    const doLogin = await signUp({ token: "t", requiresHandle: true });

    expect(httpPost).toHaveBeenCalledWith("/auth/dev-login", {
      email: "new@example.com",
    });
    expect(fakeLocation.href).toBe("/onboarding");
    expect(sessionStorage.getItem("authReturnTo")).toBe(OAUTH_URL);
    expect(doLogin).not.toHaveBeenCalled();
  });

  it("logs an existing user in without onboarding", async () => {
    const doLogin = await signUp({ token: "t" });

    expect(doLogin).toHaveBeenCalledOnce();
    expect(fakeLocation.href).toBe(OAUTH_URL);
    expect(sessionStorage.getItem("authReturnTo")).toBeNull();
  });
});

describe("LoginFlow WorkOS login", () => {
  let host: HTMLDivElement;
  let app: App;
  let fakeLocation: { href: string; origin: string; search: string };
  const realLocation = window.location;

  beforeEach(() => {
    sessionStorage.clear();
    fakeLocation = {
      href: "http://localhost:3377/login",
      origin: "http://localhost:3377",
      search: "",
    };
    Object.defineProperty(window, "location", {
      value: fakeLocation,
      configurable: true,
    });
  });

  afterEach(() => {
    app?.unmount();
    host?.remove();
    Object.defineProperty(window, "location", {
      value: realLocation,
      configurable: true,
    });
    vi.clearAllMocks();
  });

  async function mount(
    path: string,
    method = "workos",
    peers = false,
    props: Record<string, unknown> = {},
  ) {
    httpGet.mockImplementation((url: string) =>
      Promise.resolve({
        data:
          url === "/auth/config"
            ? { method, peers }
            : url === "/auth/peer"
              ? {
                  url: "https://peer.example/peer-login?state=p",
                  nonce: "pn",
                  server: "https://peer.example",
                }
              : url === `/auth/${method}`
                ? {
                    url: "https://authkit.example/authorize?state=s",
                    nonce: "n",
                  }
                : {},
      }),
    );
    const pinia = createPinia();
    setActivePinia(pinia);
    const router = createRouter({
      history: createMemoryHistory(),
      routes: [{ path: "/login", component: { template: "<div />" } }],
    });
    await router.push(path);
    await router.isReady();

    host = document.createElement("div");
    document.body.appendChild(host);
    app = createApp(LoginFlow, { doLogin: vi.fn(), ...props });
    app.use(pinia);
    app.use(router);
    app.mount(host);
    await flush();
  }

  it("keeps the nonce in this tab before leaving for AuthKit", async () => {
    await mount("/login");
    host.querySelector("button")!.click();
    await flush();

    expect(sessionStorage.getItem(AUTH_NONCE_STORAGE_KEY)).toBe("n");
    expect(fakeLocation.href).toBe("https://authkit.example/authorize?state=s");
  });

  it("leaves for an OpenID provider the same way", async () => {
    await mount("/login", "oidc");
    host.querySelector("button")!.click();
    await flush();

    expect(httpGet).toHaveBeenCalledWith("/auth/oidc");
    expect(sessionStorage.getItem(AUTH_NONCE_STORAGE_KEY)).toBe("n");
    expect(fakeLocation.href).toBe("https://authkit.example/authorize?state=s");
  });

  it("leaves for the user's own server, named on the form", async () => {
    await mount("/login", "oidc", true);
    const input = host.querySelector<HTMLInputElement>("#peer-server")!;
    input.value = "peer.example";
    input.dispatchEvent(new Event("input"));
    input.form!.dispatchEvent(new Event("submit"));
    await flush();

    expect(httpGet).toHaveBeenCalledWith("/auth/peer", {
      params: { server: "https://peer.example" },
    });
    expect(sessionStorage.getItem(AUTH_NONCE_STORAGE_KEY)).toBe("pn");
    expect(sessionStorage.getItem(AUTH_PEER_STORAGE_KEY)).toBe(
      "https://peer.example",
    );
    expect(fakeLocation.href).toBe("https://peer.example/peer-login?state=p");
  });

  it("names the server by its origin, as typed or not", async () => {
    await mount("/login", "oidc", true);
    const input = host.querySelector<HTMLInputElement>("#peer-server")!;
    input.value = "HTTPS://Peer.Example/some/path";
    input.dispatchEvent(new Event("input"));
    input.form!.dispatchEvent(new Event("submit"));
    await flush();

    expect(httpGet).toHaveBeenCalledWith("/auth/peer", {
      params: { server: "https://peer.example" },
    });
    expect(sessionStorage.getItem(AUTH_PEER_STORAGE_KEY)).toBe(
      "https://peer.example",
    );
  });

  it("leaves for the home of an account named on the form", async () => {
    await mount("/login", "oidc", true);
    httpPost.mockResolvedValue({
      data: {
        url: "https://peer.example/peer-login?state=p",
        nonce: "pn",
        server: "https://peer.example",
      },
    });
    const input = host.querySelector<HTMLInputElement>("#peer-server")!;
    input.value = " ada@example.com ";
    input.dispatchEvent(new Event("input"));
    input.form!.dispatchEvent(new Event("submit"));
    await flush();

    // In the body: no log has it
    expect(httpPost).toHaveBeenCalledWith("/auth/peer", {
      account: "ada@example.com",
    });
    expect(httpGet).not.toHaveBeenCalledWith("/auth/peer", expect.anything());
    // The home the server found
    expect(sessionStorage.getItem(AUTH_PEER_STORAGE_KEY)).toBe(
      "https://peer.example",
    );
    expect(fakeLocation.href).toBe("https://peer.example/peer-login?state=p");
  });

  it("hands an app login the home of the account named on the form", async () => {
    const atPeer = vi.fn().mockResolvedValue(undefined);
    await mount("/login", "oidc", true, { atPeer });
    httpPost.mockResolvedValue({
      data: {
        url: "https://peer.example/peer-login?state=p",
        nonce: "pn",
        server: "https://peer.example",
      },
    });
    const input = host.querySelector<HTMLInputElement>("#peer-server")!;
    input.value = "ada@example.com";
    input.dispatchEvent(new Event("input"));
    input.form!.dispatchEvent(new Event("submit"));
    await flush();

    expect(httpPost).toHaveBeenCalledWith("/auth/peer", {
      account: "ada@example.com",
    });
    expect(atPeer).toHaveBeenCalledWith("https://peer.example");
    // No login here
    expect(sessionStorage.getItem(AUTH_PEER_STORAGE_KEY)).toBeNull();
    expect(fakeLocation.href).not.toBe(
      "https://peer.example/peer-login?state=p",
    );
  });

  it("forgets an unfinished peer login when leaving for the provider", async () => {
    sessionStorage.setItem(AUTH_PEER_STORAGE_KEY, "https://peer.example");
    await mount("/login", "oidc", true);
    host.querySelector<HTMLButtonElement>("button")!.click();
    await flush();

    expect(httpGet).toHaveBeenCalledWith("/auth/oidc");
    expect(sessionStorage.getItem(AUTH_PEER_STORAGE_KEY)).toBeNull();
  });

  it("offers no other server when this one has no peers", async () => {
    await mount("/login", "oidc");
    expect(host.querySelector("#peer-server")).toBeNull();
  });

  it("keeps the nonce in the AuthKit popup", async () => {
    await mount("/login?authPopup=1");

    expect(sessionStorage.getItem(AUTH_NONCE_STORAGE_KEY)).toBe("n");
    expect(fakeLocation.href).toBe("https://authkit.example/authorize?state=s");
  });
});

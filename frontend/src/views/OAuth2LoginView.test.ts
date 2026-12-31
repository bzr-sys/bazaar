import { createApp, h, nextTick, type App } from "vue";
import { createPinia, setActivePinia } from "pinia";
import { RouterView, createMemoryHistory, createRouter } from "vue-router";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const httpGet = vi.hoisted(() => vi.fn());
const httpPost = vi.hoisted(() => vi.fn());

// No deployment, unless a test sets one
const deployment = vi.hoisted(() => ({ extensions: undefined as unknown }));
vi.mock("@/extensions", () => ({
  get extensions() {
    return deployment.extensions;
  },
}));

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
  apiUrl: () => "https://cloud.example.com",
}));

import OAuth2LoginView from "./OAuth2LoginView.vue";
import { useStateStore } from "@/stores/state";

const PAGE = "https://cloud.example.com/oauth2";
const EVIL = "javascript:document.title='pwned'//?code=c&state=s";
const QUERY =
  "client_id=app-1&redirect_uri=x&response_type=code&state=s&scope=openid&code_challenge=c&code_challenge_method=S256";

async function flush() {
  for (let i = 0; i < 8; i++) {
    await new Promise((r) => setTimeout(r, 0));
    await nextTick();
  }
}

/** A link naming a server for an app the home itself has */
const OWN_APP_NAMED_ELSEWHERE = "https://elsewhere.example";

describe("OAuth2LoginView", () => {
  let host: HTMLDivElement;
  let app: App;
  let fakeLocation: { origin: string; href: string };
  const realLocation = window.location;

  beforeEach(() => {
    vi.stubGlobal("localStorage", {
      getItem: () => "token",
      setItem: vi.fn(),
      removeItem: vi.fn(),
    });
  });

  afterEach(() => {
    deployment.extensions = undefined;
    app?.unmount();
    host?.remove();
    Object.defineProperty(window, "location", {
      value: realLocation,
      configurable: true,
    });
    vi.unstubAllGlobals();
    vi.clearAllMocks();
    vi.spyOn(console, "error").mockRestore();
  });

  /** alreadyAuthorized: the page asks for the code by itself, with no click */
  async function open(
    redirectURL: string,
    alreadyAuthorized: boolean,
    query = QUERY,
  ) {
    vi.spyOn(console, "error").mockImplementation(() => {});
    fakeLocation = { origin: "https://cloud.example.com", href: PAGE };
    Object.defineProperty(window, "location", {
      value: fakeLocation,
      configurable: true,
    });
    httpGet.mockImplementation(
      async (url: string, init?: { params?: { server?: string } }) =>
        url.startsWith("/oauth2/app/")
          ? {
              // The server it checked, as the home answers; none for its own
              data: {
                data: {
                  name: "App",
                  server:
                    init?.params?.server === OWN_APP_NAMED_ELSEWHERE
                      ? undefined
                      : init?.params?.server,
                },
              },
            }
          : { data: alreadyAuthorized ? {} : { error: { message: "no" } } },
    );
    httpPost.mockResolvedValue({ data: { redirectURL } });
    const pinia = createPinia();
    setActivePinia(pinia);
    const router = createRouter({
      history: createMemoryHistory(),
      routes: [{ path: "/oauth2", component: OAuth2LoginView }],
    });
    await router.push(`/oauth2?${query}`);
    await router.isReady();
    host = document.createElement("div");
    document.body.appendChild(host);
    app = createApp({ render: () => h(RouterView) });
    app.use(pinia);
    app.use(router);
    app.mount(host);
    await flush();
  }

  async function clickAuthorize() {
    host.querySelector("form")!.dispatchEvent(new Event("submit"));
    await flush();
  }

  const alerts = () => useStateStore().alerts.map((a) => a.message);

  it("goes back to the app with no click when already authorized", async () => {
    const back = "https://app.example.com/cb?code=c&state=s";
    await open(back, true);
    expect(fakeLocation.href).toBe(back);
  });

  // Core has one server: nothing to tell the app's SDK
  it("sends nothing along without a deployment", async () => {
    const back = "https://app.example.com/cb?code=c&state=s";
    await open(back, true);
    expect(fakeLocation.href).toBe(back);
  });

  it("lets a deployment add to it", async () => {
    deployment.extensions = {
      appReturn: (back: URL) =>
        back.searchParams.set("uri", "https://eu.example.com"),
    };
    const back = "https://app.example.com/cb?code=c&state=s";
    await open(back, true);
    expect(fakeLocation.href).toBe(
      `${back}&uri=${encodeURIComponent("https://eu.example.com")}`,
    );
  });

  it("goes back to the app after the click", async () => {
    const back = "https://app.example.com/cb?code=c&state=s";
    await open(back, false);
    expect(fakeLocation.href).toBe(PAGE);
    await clickAuthorize();
    expect(fakeLocation.href).toBe(back);
  });

  // The SDK sends none since 1.13 (app logins have no scopes); older SDKs do
  it("takes a login without scope", async () => {
    const back = "https://app.example.com/cb?code=c&state=s";
    await open(back, false, QUERY.replace("&scope=openid", ""));
    expect(alerts()).toEqual([]);
    await clickAuthorize();
    expect(fakeLocation.href).toBe(back);
  });

  it("doesn't navigate to javascript: when already authorized", async () => {
    await open(EVIL, true);
    expect(httpPost).toHaveBeenCalledTimes(1);
    expect(fakeLocation.href).toBe(PAGE);
    expect(alerts()).toContain("This app's redirect URI is not valid.");
  });

  it("doesn't navigate to javascript: after the click", async () => {
    await open(EVIL, false);
    await clickAuthorize();
    expect(httpPost).toHaveBeenCalledTimes(1);
    expect(fakeLocation.href).toBe(PAGE);
    expect(alerts()).toContain("This app's redirect URI is not valid.");
  });

  it("sends a peer's user to their home, for this login of this server's app", async () => {
    await open("unused", true);
    httpPost.mockResolvedValue({
      data: { error: { message: "at home", home: "https://home.example" } },
    });
    await clickAuthorize();
    expect(httpGet).toHaveBeenCalledWith("/auth/peer", {
      params: { server: "https://home.example" },
    });
    const there = new URL(fakeLocation.href);
    expect(there.origin + there.pathname).toBe("https://home.example/oauth2");
    expect(Object.fromEntries(there.searchParams)).toEqual({
      ...Object.fromEntries(new URLSearchParams(QUERY)),
      server: "https://cloud.example.com",
    });
  });

  it("at the user's home, shows a peer's app, asked of its server", async () => {
    await open(
      "https://app.example.com/cb",
      false,
      `${QUERY}&server=${encodeURIComponent("https://peer.example")}`,
    );
    expect(httpGet).toHaveBeenCalledWith("/oauth2/app/app-1", {
      params: { server: "https://peer.example" },
    });
    expect(host.textContent).toContain("App is at peer.example.");
  });

  it("names no server for the home's own app, whatever the link says", async () => {
    await open(
      "https://app.example.com/cb",
      false,
      `${QUERY}&server=${encodeURIComponent(OWN_APP_NAMED_ELSEWHERE)}`,
    );
    expect(host.textContent).toContain("App");
    expect(host.textContent).not.toContain("is at");
  });
});

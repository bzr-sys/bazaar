import { createApp, h, nextTick, type App } from "vue";
import { createPinia, setActivePinia } from "pinia";
import { RouterView, createMemoryHistory, createRouter } from "vue-router";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const httpGet = vi.hoisted(() => vi.fn());
const httpPut = vi.hoisted(() => vi.fn());

vi.mock("@/http", () => ({
  http: {
    get: httpGet,
    put: httpPut,
    post: vi.fn(),
    delete: vi.fn(),
    defaults: { headers: { common: {} } },
  },
  getHttpErrorMessage: (e: unknown) =>
    e instanceof Error ? e.message : "error",
}));

const DASHBOARD = "https://cloud.example.test";

// A deployment whose logins are on another site than some links
vi.mock("@/extensions", () => ({
  extensions: { loginSite: async () => DASHBOARD, accountBusy: () => false },
}));

import LinkView from "./LinkView.vue";
import { useStateStore } from "@/stores/state";

async function flush() {
  for (let i = 0; i < 8; i++) {
    await new Promise((r) => setTimeout(r, 0));
    await nextTick();
  }
}

describe("LinkView", () => {
  let host: HTMLDivElement;
  let app: App;
  let fakeLocation: {
    origin: string;
    href: string;
    replace: ReturnType<typeof vi.fn>;
  };
  const realLocation = window.location;

  beforeEach(() => {
    vi.stubGlobal("localStorage", {
      getItem: () => null,
      setItem: vi.fn(),
      removeItem: vi.fn(),
    });
    httpGet.mockResolvedValue({
      data: { data: { ownerName: "Dan", appName: "App" } },
    });
  });

  afterEach(() => {
    app?.unmount();
    host?.remove();
    Object.defineProperty(window, "location", {
      value: realLocation,
      configurable: true,
    });
    vi.unstubAllGlobals();
    vi.clearAllMocks();
  });

  async function open(origin: string) {
    fakeLocation = { origin, href: `${origin}/l/link-1`, replace: vi.fn() };
    Object.defineProperty(window, "location", {
      value: fakeLocation,
      configurable: true,
    });
    const pinia = createPinia();
    setActivePinia(pinia);
    const router = createRouter({
      history: createMemoryHistory(),
      routes: [{ path: "/l/:linkId", component: LinkView }],
    });
    await router.push("/l/link-1");
    await router.isReady();
    host = document.createElement("div");
    document.body.appendChild(host);
    app = createApp({ render: () => h(RouterView) });
    app.use(pinia);
    app.use(router);
    app.mount(host);
    await flush();
  }

  it("opens a link on another site on the site logins are on", async () => {
    await open("https://data.example.test");
    expect(fakeLocation.replace).toHaveBeenCalledWith(`${DASHBOARD}/l/link-1`);
  });

  it("asks a logged-out visitor on the dashboard to log in", async () => {
    await open(DASHBOARD);
    expect(fakeLocation.replace).not.toHaveBeenCalled();
    expect(host.textContent).toContain("Dan created this link");
  });

  it("says a link that doesn't exist doesn't work, without a login", async () => {
    httpGet.mockResolvedValue({
      data: { error: { message: "Link does not exist." } },
    });
    await open(DASHBOARD);
    expect(host.textContent).toContain("This link doesn't work");
    expect(host.textContent).toContain("Link does not exist.");
    expect(host.textContent).not.toContain("created this link");
    expect(host.textContent).not.toContain("Log In");
  });

  describe("logged in", () => {
    const EVIL = "javascript:document.title='pwned'//";

    function loggedIn(redirectURL: string, appUrl = redirectURL) {
      vi.stubGlobal("localStorage", {
        getItem: () => "token",
        setItem: vi.fn(),
        removeItem: vi.fn(),
      });
      httpPut.mockResolvedValue({ data: { redirectURL } });
      httpGet.mockResolvedValue({
        data: { data: { ownerName: "Dan", appName: "App", appUrl } },
      });
    }

    it("says a refused link doesn't work, not that it's activated", async () => {
      loggedIn("https://app.example.com/");
      httpPut.mockResolvedValue({
        data: { error: { message: "Link does not exist." } },
      });
      await open(DASHBOARD);
      expect(host.textContent).toContain("This link doesn't work");
      expect(host.textContent).toContain("Link does not exist.");
      expect(host.textContent).not.toContain("Activated link");
    });

    it("goes to the app's URL", async () => {
      loggedIn("https://app.example.com/");
      await open(DASHBOARD);
      expect(fakeLocation.href).toBe("https://app.example.com/");
    });

    it("goes to a stored bare hostname over https, not relative to the page", async () => {
      loggedIn("app.example.com");
      await open(DASHBOARD);
      expect(fakeLocation.href).toBe("https://app.example.com/");
    });

    it("doesn't navigate to a stored javascript: URL", async () => {
      loggedIn(EVIL);
      await open(DASHBOARD);
      expect(fakeLocation.href).toBe(`${DASHBOARD}/l/link-1`);
      expect(useStateStore().alerts.map((a) => a.message)).toContain(
        "App URL is not valid",
      );
    });

    it("offers no link to a stored javascript: URL", async () => {
      loggedIn(EVIL);
      await open(DASHBOARD);
      expect(host.textContent).toContain("Activated link");
      expect(host.querySelector("a[href^='javascript']")).toBeNull();
      expect(host.textContent).not.toContain("Go To");
    });
  });
});

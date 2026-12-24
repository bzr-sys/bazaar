import { createApp, h, nextTick, type App } from "vue";
import { createPinia, setActivePinia } from "pinia";
import { RouterView, createMemoryHistory, createRouter } from "vue-router";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const httpPost = vi.hoisted(() => vi.fn());
const httpGet = vi.hoisted(() => vi.fn());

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

import AppCreateView from "./AppCreateView.vue";

const blank = { render: () => h("div") };

async function flush() {
  for (let i = 0; i < 8; i++) {
    await new Promise((r) => setTimeout(r, 0));
    await nextTick();
  }
}

describe("AppCreateView", () => {
  let host: HTMLDivElement;
  let app: App;

  beforeEach(() => {
    httpPost.mockResolvedValue({ data: { id: "a1", name: "Puzzles" } });
    httpGet.mockResolvedValue({ data: { domain: "sites.test" } });
  });

  afterEach(() => {
    app?.unmount();
    host?.remove();
    vi.clearAllMocks();
  });

  async function create(fields: Record<string, string>) {
    const pinia = createPinia();
    setActivePinia(pinia);
    const router = createRouter({
      history: createMemoryHistory(),
      routes: [
        { path: "/create", component: AppCreateView },
        { path: "/apps/:appId", name: "app", component: blank },
        { path: "/developers", name: "developers", component: blank },
      ],
    });
    await router.push("/create");
    await router.isReady();
    host = document.createElement("div");
    document.body.appendChild(host);
    app = createApp({ render: () => h(RouterView) });
    app.use(pinia);
    app.use(router);
    app.mount(host);
    await flush();

    for (const [id, value] of Object.entries(fields)) {
      const input = host.querySelector<HTMLInputElement>(`#${id}`)!;
      input.value = value;
      input.dispatchEvent(new Event("input"));
      await flush();
    }
    return host;
  }

  const click = async (name: string) => {
    [...host.querySelectorAll("button")]
      .find((b) => b.textContent?.trim() === name)!
      .click();
    await flush();
  };
  const fill = async (id: string, value: string) => {
    const input = host.querySelector<HTMLInputElement>(`#${id}`)!;
    input.value = value;
    input.dispatchEvent(new Event("input"));
    await flush();
  };
  /** Submits as a browser would: only with every required field filled */
  const submit = async () => {
    const valid = host.querySelector("form")!.checkValidity();
    if (valid) {
      host.querySelector("form")!.dispatchEvent(new Event("submit"));
      await flush();
    }
    return valid;
  };
  const siteAddress = () =>
    host.querySelector('[data-testid="site-address"]')?.textContent;
  const redirectUris = () => host.textContent!.includes("Redirect URIs");

  it("creates an app with a name alone, showing its site address as it's typed", async () => {
    await create({});
    expect(siteAddress()).toBe("app-xxxxx.sites.test");
    // Our name gives no address of its own, as on the server
    await fill("app-name", "Bazaar Notes");
    expect(siteAddress()).toBe("app-xxxxx.sites.test");
    await fill("app-name", "Annual Family Reunion Planner");
    expect(siteAddress()).toBe("annual-family-reunion-pl-xxxxx.sites.test");
    await fill("app-name", "Café Puzzles!");
    expect(siteAddress()).toBe("cafe-puzzles-xxxxx.sites.test");
    // Nothing to type for the URL or redirect URIs
    expect(host.querySelector("#app-url")).toBeNull();
    expect(redirectUris()).toBe(false);

    expect(await submit()).toBe(true);
    expect(httpPost).toHaveBeenCalledWith("/apps", { name: "Café Puzzles!" });
  });

  it("takes a URL of its own, with redirect URIs; back to the site address sends none", async () => {
    await create({ "app-name": "Puzzles" });
    await click("Use Your Own URL");
    expect(siteAddress()).toBeUndefined();
    expect(redirectUris()).toBe(true);
    // Asked for, so needed
    expect(await submit()).toBe(false);

    await fill("app-url", "https://example.com/");
    expect(await submit()).toBe(true);
    expect(httpPost).toHaveBeenCalledWith("/apps", {
      name: "Puzzles",
      url: "https://example.com/",
    });
  });

  it("goes back to the site address, dropping the URL typed", async () => {
    await create({ "app-name": "Puzzles" });
    await click("Use Your Own URL");
    await fill("app-url", "https://example.com/");
    await click("Use Site Address");
    expect(siteAddress()).toBe("puzzles-xxxxx.sites.test");
    expect(redirectUris()).toBe(false);

    await submit();
    expect(httpPost).toHaveBeenCalledWith("/apps", { name: "Puzzles" });
  });

  it("needs a URL on a server without sites", async () => {
    httpGet.mockResolvedValue({ data: { domain: null } });
    await create({ "app-name": "Puzzles" });
    expect(siteAddress()).toBeUndefined();
    expect(host.textContent).not.toContain("Use Site Address");
    expect(await submit()).toBe(false);
  });
});

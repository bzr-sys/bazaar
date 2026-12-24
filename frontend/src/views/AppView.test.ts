import { createApp, h, nextTick, type App } from "vue";
import { createPinia, setActivePinia } from "pinia";
import { RouterView, createMemoryHistory, createRouter } from "vue-router";
import { afterEach, describe, expect, it, vi } from "vitest";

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

import AppView from "./AppView.vue";
import { useStateStore } from "@/stores/state";

const blank = { render: () => h("div") };
const site = "https://puzzles-k3x9m.sites.test";
const puzzles = {
  id: "a1",
  name: "Puzzles",
  url: site,
  redirectUris: [site, "https://puzzles.example/"],
  ownerType: "user" as const,
  site: { slug: "puzzles-k3x9m", spa: true },
  siteUrl: site,
};

async function flush() {
  for (let i = 0; i < 8; i++) {
    await new Promise((r) => setTimeout(r, 0));
    await nextTick();
  }
}

describe("AppView: site address", () => {
  let host: HTMLDivElement;
  let app: App;

  afterEach(() => {
    app?.unmount();
    host?.remove();
    vi.clearAllMocks();
  });

  async function open(slugRefusal?: string) {
    httpGet.mockImplementation(async (url: string) => ({
      data:
        url === "/apps/a1"
          ? { ...puzzles, ...(slugRefusal != null ? { slugRefusal } : {}) }
          : [],
    }));
    const pinia = createPinia();
    setActivePinia(pinia);
    useStateStore().addApp(structuredClone(puzzles));
    const router = createRouter({
      history: createMemoryHistory(),
      routes: [
        { path: "/apps/:appId", name: "app", component: AppView },
        { path: "/developers", name: "developers", component: blank },
        { path: "/org", name: "org", component: blank },
        { path: "/u/:handle", name: "profile", component: blank },
      ],
    });
    await router.push("/apps/a1");
    await router.isReady();
    host = document.createElement("div");
    document.body.appendChild(host);
    app = createApp({ render: () => h(RouterView) });
    app.use(pinia);
    app.use(router);
    app.mount(host);
    await flush();
  }

  const address = () =>
    host.querySelector('[data-testid="site-address"]')?.textContent;
  const button = (name: string) =>
    [...host.querySelectorAll("button")].find(
      (b) => b.textContent?.trim() === name,
    )!;

  it("shows the slug under the name; Change saves a new one, moving the URLs on it", async () => {
    await open();
    expect(address()).toBe("puzzles-k3x9m.sites.test");
    expect(button("Change").disabled).toBe(false);

    const moved = "https://puzzles.sites.test";
    httpPut.mockResolvedValue({
      data: {
        ...puzzles,
        url: moved,
        redirectUris: [moved, "https://puzzles.example/"],
        site: { slug: "puzzles", spa: true },
        siteUrl: moved,
      },
    });
    button("Change").click();
    await flush();
    const input = host.querySelector<HTMLInputElement>("#site-slug")!;
    expect(input.value).toBe("puzzles-k3x9m");
    input.value = "puzzles";
    input.dispatchEvent(new Event("input"));
    input.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter" }));
    await flush();

    expect(httpPut).toHaveBeenCalledWith("/apps/a1", { slug: "puzzles" });
    expect(address()).toBe("puzzles.sites.test");
    expect(host.querySelector<HTMLInputElement>("#app-url")!.value).toBe(moved);
  });

  it("greys out Change, saying why, when its owner may not choose one", async () => {
    await open("This account may not choose a slug");
    expect(address()).toBe("puzzles-k3x9m.sites.test");
    expect(button("Change").disabled).toBe(true);
    expect(host.textContent).toContain("This account may not choose a slug");
  });
});

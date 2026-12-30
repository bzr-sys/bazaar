import { createApp, h, nextTick, type App } from "vue";
import { createPinia, setActivePinia } from "pinia";
import {
  RouterView,
  createMemoryHistory,
  createRouter,
  type Router,
} from "vue-router";
import { afterEach, describe, expect, it, vi } from "vitest";

const httpGet = vi.hoisted(() => vi.fn());
const httpPut = vi.hoisted(() => vi.fn());
const httpPost = vi.hoisted(() => vi.fn());

vi.mock("@/http", () => ({
  http: {
    get: httpGet,
    put: httpPut,
    post: httpPost,
    delete: vi.fn(),
    defaults: { headers: { common: {} } },
  },
  getHttpErrorMessage: (e: unknown) =>
    e instanceof Error ? e.message : "error",
}));

import AppView from "./AppView.vue";
import { useStateStore } from "@/stores/state";
import type { Org } from "@/types";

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

describe("AppView", () => {
  let host: HTMLDivElement;
  let app: App;
  let router: Router;

  afterEach(() => {
    app?.unmount();
    host?.remove();
    vi.clearAllMocks();
  });

  /**
   * The app page; `fresh`: more of the app as its own load (not the list) gets it;
   * `listed`: more of it in the app list; `targets`: where it can move; `orgs`: the user's
   */
  async function open(
    fresh: object = {},
    {
      listed = {},
      targets = [],
      orgs = [],
    }: { listed?: object; targets?: object[]; orgs?: Org[] } = {},
  ) {
    httpGet.mockImplementation(async (url: string) => ({
      data:
        url === "/apps/a1"
          ? { ...puzzles, ...fresh }
          : url === "/apps/a1/transfer"
            ? targets
            : [],
    }));
    const pinia = createPinia();
    setActivePinia(pinia);
    const store = useStateStore();
    store.addApp(structuredClone({ ...puzzles, ...listed }));
    store.orgs = orgs;
    router = createRouter({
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
    await open({ slugRefusal: "This account may not choose a slug" });
    expect(address()).toBe("puzzles-k3x9m.sites.test");
    expect(button("Change").disabled).toBe(true);
    expect(host.textContent).toContain("This account may not choose a slug");
  });

  const rows = () =>
    [...host.querySelectorAll('[data-testid="deploys"] li')].map((li) =>
      li.textContent!.replace(/\s+/g, " ").trim(),
    );

  it("lists the deploys served before, newest first; Roll back serves one again", async () => {
    const deploy = (id: string, day: number, activated = true) => ({
      id,
      createdAt: `2026-12-${day}T10:00:00.000Z`,
      files: day,
      bytes: 2048,
      ...(activated ? { activatedAt: `2026-12-${day}T10:01:00.000Z` } : {}),
    });
    // Deployed after the app list loaded: only the app's own load has them
    await open({
      site: {
        slug: "puzzles-k3x9m",
        spa: true,
        deployId: "d2",
        deploys: [deploy("d1", 20), deploy("d2", 21), deploy("d3", 22, false)],
      },
    });
    // d3's upload never finished: nothing to serve
    expect(rows()).toHaveLength(2);
    expect(rows()[0]).toMatch(/21 files · 2 KB ?Serving$/);
    expect(rows()[1]).toMatch(/20 files · 2 KB ?Roll back$/);

    httpPost.mockResolvedValue({
      data: { ...deploy("d1", 20), activatedAt: "2026-12-24T09:00:00.000Z" },
    });
    button("Roll back").click();
    await flush();
    expect(httpPost).toHaveBeenCalledWith("/apps/a1/deploys/d1/activate");
    expect(rows()[0]).toMatch(/Roll back$/);
    expect(rows()[1]).toMatch(/Serving$/);
  });

  const dbSize = () =>
    host.querySelector('[data-testid="app-db-size"]')?.textContent?.trim();

  it("shows the app DB's size and its files'", async () => {
    await open({ appDb: { dbBytes: 2_500_000, fileBytes: 0 } });
    expect(dbSize()).toMatch(/^2\.4 MB\s+· files 0 MB$/);
  });

  it("says when the app has no DB yet, or the server can't tell its size", async () => {
    await open({ appDb: null });
    expect(dbSize()).toBe("No app DB yet.");
    app.unmount();
    host.remove();
    await open({ appDb: { dbBytes: null, fileBytes: 1000 } });
    expect(dbSize()).toContain("Size unknown");
  });

  it("says how to deploy when nothing is", async () => {
    await open();
    expect(host.querySelector('[data-testid="deploys"]')).toBeNull();
    expect(host.textContent).toContain("Nothing deployed yet");
    expect(host.textContent).toContain("bzr apps deploy a1 <dir>");
  });

  it("saving settings stays on the app page and says so", async () => {
    await open();
    httpPut.mockResolvedValue({ data: {} });
    const name = host.querySelector<HTMLInputElement>("#app-name")!;
    name.value = "Puzzles 2";
    name.dispatchEvent(new Event("input"));
    button("Update").closest("form")!.requestSubmit();
    await flush();

    expect(httpPut).toHaveBeenCalledWith(
      "/apps/a1",
      expect.objectContaining({ name: "Puzzles 2" }),
    );
    expect(router.currentRoute.value.name).toBe("app");
    expect(useStateStore().alerts).toContainEqual(
      expect.objectContaining({ message: "App updated!" }),
    );
  });

  const owner = () =>
    host.querySelector('[data-testid="app-owner"]')?.textContent?.trim();

  it("shows the current owner above the new one: you", async () => {
    await open(
      {},
      { targets: [{ ownerId: "o1", ownerType: "org", name: "Acme" }] },
    );
    expect(owner()).toBe("You");
  });

  it("shows the current owner above the new one: an org", async () => {
    await open(
      {},
      {
        listed: { ownerType: "org", ownerId: "o1" },
        orgs: [{ id: "o1", name: "Acme" } as Org],
        targets: [{ ownerId: "u1", ownerType: "user", name: "You" }],
      },
    );
    expect(owner()).toBe("Acme");
  });
});

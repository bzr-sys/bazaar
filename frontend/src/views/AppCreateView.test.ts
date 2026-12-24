import { createApp, h, nextTick, type App } from "vue";
import { createPinia, setActivePinia } from "pinia";
import { RouterView, createMemoryHistory, createRouter } from "vue-router";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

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
  });

  afterEach(() => {
    app?.unmount();
    host?.remove();
    vi.clearAllMocks();
  });

  async function create(fields: Record<string, string>, clicks: string[] = []) {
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

    for (const name of clicks) {
      [...host.querySelectorAll("button")]
        .find((b) => b.textContent?.trim() === name)!
        .click();
      await flush();
    }
    // The URL field is folded away unless asked for
    expect(host.querySelector("#app-url") != null).toBe(
      clicks.includes("Add Custom URL"),
    );
    for (const [id, value] of Object.entries(fields)) {
      const input = host.querySelector<HTMLInputElement>(`#${id}`)!;
      input.value = value;
      input.dispatchEvent(new Event("input"));
    }
    // A browser won't submit with a required field empty; jsdom does
    const valid = host.querySelector("form")!.checkValidity();
    host.querySelector("form")!.dispatchEvent(new Event("submit"));
    await flush();
    return valid;
  }

  it("creates an app with a name alone: the server gives it its site address", async () => {
    expect(await create({ "app-name": "Puzzles" })).toBe(true);
    expect(httpPost).toHaveBeenCalledWith("/apps", { name: "Puzzles" });
  });

  it("sends a URL given; the server makes it the redirect URI", async () => {
    await create({ "app-name": "Puzzles", "app-url": "https://example.com/" }, [
      "Add Custom URL",
    ]);

    expect(httpPost).toHaveBeenCalledWith("/apps", {
      name: "Puzzles",
      url: "https://example.com/",
    });
  });
});

import { createApp, h, nextTick, type App } from "vue";
import { createPinia, setActivePinia } from "pinia";
import { afterEach, describe, expect, it, vi } from "vitest";

const httpGet = vi.hoisted(() => vi.fn());

vi.mock("@/http", () => ({
  http: {
    get: httpGet,
    put: vi.fn(),
    post: vi.fn(),
    delete: vi.fn(),
    defaults: { headers: { common: {} } },
  },
  getHttpErrorMessage: (e: unknown) =>
    e instanceof Error ? e.message : "error",
}));

import AppListingCard from "./AppListingCard.vue";
import NotificationsCard from "./NotificationsCard.vue";

const EVIL = "javascript:document.title='pwned'//";

describe("links to an app", () => {
  let host: HTMLDivElement;
  let app: App;

  afterEach(() => {
    app?.unmount();
    host?.remove();
    vi.clearAllMocks();
  });

  async function render(component: unknown, props = {}) {
    const pinia = createPinia();
    setActivePinia(pinia);
    host = document.createElement("div");
    document.body.appendChild(host);
    app = createApp({ render: () => h(component as never, props) });
    app.use(pinia);
    app.mount(host);
    for (let i = 0; i < 8; i++) {
      await new Promise((r) => setTimeout(r, 0));
      await nextTick();
    }
  }

  const hrefs = () =>
    [...host.querySelectorAll("a")].map((a) => a.getAttribute("href"));

  describe("AppListingCard", () => {
    it("links to the app's URL and shows its address", async () => {
      await render(AppListingCard, {
        name: "App",
        url: "https://app.example.com/start",
      });
      expect(hrefs()).toEqual(["https://app.example.com/start"]);
      expect(host.textContent).toContain("app.example.com/start");
    });

    it("has no href for a stored javascript: URL, nor shows it", async () => {
      await render(AppListingCard, { name: "App", url: EVIL });
      expect(hrefs()).toEqual([null]);
      expect(host.textContent).not.toContain("pwned");
    });
  });

  describe("NotificationsCard", () => {
    function notifications(appUrl: string) {
      httpGet.mockResolvedValue({
        data: [{ id: "n1", senderId: "s", message: "Hi", appId: "a", appUrl }],
      });
    }

    it("opens the app's URL", async () => {
      notifications("https://app.example.com/");
      await render(NotificationsCard);
      expect(hrefs()).toEqual(["https://app.example.com/"]);
    });

    it("offers no link for a stored javascript: URL", async () => {
      notifications(EVIL);
      await render(NotificationsCard);
      expect(host.textContent).toContain("Hi");
      expect(hrefs()).toEqual([]);
    });
  });
});

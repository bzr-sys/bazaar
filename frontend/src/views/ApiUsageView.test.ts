import { flushPromises, mount } from "@vue/test-utils";
import { createPinia } from "pinia";
import { createMemoryHistory, createRouter } from "vue-router";
import { describe, expect, it, vi } from "vitest";

const get = vi.hoisted(() => vi.fn());
vi.mock("@/http", () => ({
  http: { get, defaults: { headers: { common: {} } } },
  getHttpErrorMessage: (e: unknown) =>
    e instanceof Error ? e.message : "error",
}));

import ApiUsageCard from "@/components/ApiUsageCard.vue";
import { useStateStore } from "@/stores/state";
import ApiUsageView from "./ApiUsageView.vue";

const months = [
  { month: "2026-11", total: 31, downloadBytes: 3 * 1024 ** 2 },
  { month: "2026-10", total: 0, downloadBytes: 0 },
  { month: "2026-09", total: 7, downloadBytes: 0 },
];
const context = (
  appId: string,
  appName: string,
  kind: string,
  count: number,
  downloadBytes = 0,
) => ({ appId, appName, ownerId: kind, kind, count, downloadBytes });
const november = {
  month: "2026-11",
  total: 31,
  limit: 100,
  months,
  downloadBytes: 3 * 1024 ** 2,
  downloadLimitBytes: 1024 ** 3,
  contexts: [
    context("b", "Beta", "none", 12),
    context("a", "Alpha", "own", 10, 3 * 1024 ** 2),
    context("a", "Alpha", "app", 9),
  ],
};
const september = {
  ...november,
  month: "2026-09",
  total: 7,
  contexts: [context("b", "Beta", "own", 7)],
};

const router = createRouter({
  history: createMemoryHistory(),
  routes: [
    { path: "/", name: "home", component: { template: "<div />" } },
    {
      path: "/api-usage",
      name: "apiUsage",
      component: { template: "<div />" },
    },
  ],
});

/** Text with no-break spaces as spaces */
const text = (w: { text(): string }) => w.text().replaceAll("\u00a0", " ");

async function mountView() {
  const pinia = createPinia();
  const wrapper = mount(ApiUsageView, {
    global: { plugins: [pinia, router] },
  });
  await flushPromises();
  return { wrapper, pinia };
}

describe("ApiUsageView", () => {
  it("lists every month and opens this one, apps by most calls", async () => {
    get.mockReset().mockResolvedValue({ data: november });
    const { wrapper } = await mountView();

    const cards = wrapper.findAll("ul.flex-col > li");
    expect(
      cards.map((c) => c.find("button").attributes("aria-expanded")),
    ).toEqual(["true", "false", "false"]);
    expect(wrapper.find("header").text()).toContain(
      "31% of your 100 API calls, 0% of your 1 GB downloads",
    );
    expect(text(cards[0]!.find("button"))).toContain("31 calls · 3 MB");
    expect(text(cards[2]!.find("button"))).toContain("7 calls");
    expect(cards[0]!.findAll("h2").map((h) => h.text())).toEqual([
      "Alpha",
      "Beta",
    ]);
    const alpha = cards[0]!.find("section");
    expect(text(alpha.find("div"))).toContain("19 calls · 3 MB");
    expect(alpha.findAll("li").map(text)).toEqual([
      expect.stringMatching(/Your personal data\s*10 calls · 3 MB/),
      expect.stringMatching(/App data\s*9 calls$/),
    ]);
  });

  it("loads a previous month when opened, once", async () => {
    get.mockReset().mockResolvedValue({ data: november });
    const { wrapper } = await mountView();
    get.mockResolvedValue({ data: september });

    const card = wrapper.findAll("ul.flex-col > li")[2]!;
    await card.find("button").trigger("click");
    await flushPromises();
    expect(get).toHaveBeenLastCalledWith("/users/api-usage", {
      params: { month: "2026-09" },
    });
    expect(card.findAll("h2").map((h) => h.text())).toEqual(["Beta"]);

    await card.find("button").trigger("click");
    expect(card.find("h2").exists()).toBe(false);
    await card.find("button").trigger("click");
    await flushPromises();
    expect(get).toHaveBeenCalledTimes(2);
  });

  it("closes the month and alerts when it fails to load", async () => {
    get.mockReset().mockResolvedValue({ data: november });
    const { wrapper, pinia } = await mountView();
    get.mockRejectedValue(new Error("nope"));

    const button = wrapper.findAll("ul.flex-col > li")[2]!.find("button");
    await button.trigger("click");
    await flushPromises();
    expect(button.attributes("aria-expanded")).toBe("false");
    expect(useStateStore(pinia).alerts.map((a) => a.message)).toContain("nope");
  });
});

describe("ApiUsageCard", () => {
  it("links to the page even with no calls this month", async () => {
    get.mockReset().mockResolvedValue({
      data: { ...november, total: 0, contexts: [] },
    });
    const wrapper = mount(ApiUsageCard, {
      global: { plugins: [createPinia(), router] },
    });
    await flushPromises();
    expect(wrapper.find("a").attributes("href")).toBe("/api-usage");
    expect(wrapper.find("ul").exists()).toBe(false);
  });

  it("shows calls and downloads in one card", async () => {
    get.mockReset().mockResolvedValue({
      data: {
        ...november,
        downloadBytes: 256 * 1024 ** 2,
        downloadLimitBytes: 1024 ** 3,
      },
    });
    const wrapper = mount(ApiUsageCard, {
      global: { plugins: [createPinia(), router] },
    });
    await flushPromises();
    const downloads = wrapper.find('[aria-label="Downloads"]');
    expect(downloads.text()).toContain("256 MB");
    expect(downloads.text()).toContain("25% of 1 GB");
    expect(downloads.find("progress").attributes("value")).toBe("25");
    const card = wrapper.find('section[aria-label="Traffic"]');
    expect(card.find('[aria-label="API calls"]').text()).toContain(
      "31% of 100",
    );
    expect(card.find("h2").text()).toContain("Traffic in November");
  });
});

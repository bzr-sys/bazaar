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

import StorageView from "./StorageView.vue";

const mb = 1024 ** 2;
const router = createRouter({
  history: createMemoryHistory(),
  routes: [
    { path: "/", name: "home", component: { template: "<div />" } },
    { path: "/storage", name: "storage", component: { template: "<div />" } },
  ],
});

/** Text with no-break spaces as spaces */
const text = (w: { text(): string }) => w.text().replaceAll("\u00a0", " ");

/** A table row's cells */
const row = (tr: { findAll(s: string): { text(): string }[] }) =>
  tr
    .findAll("th, td")
    .map((c) => text(c))
    .join(" | ");

describe("StorageView", () => {
  it("groups by app, biggest app first, each part with its DB and files apart", async () => {
    get.mockResolvedValue({
      data: [
        {
          appId: "b",
          appName: "Beta",
          kind: "own",
          dbBytes: 1 * mb,
          fileBytes: 5 * mb,
        },
        {
          appId: "a",
          appName: "Alpha",
          kind: "app",
          dbBytes: 2 * mb,
          fileBytes: 1 * mb,
        },
        {
          appId: "a",
          appName: "Alpha",
          kind: "team",
          teamName: "Sales",
          dbBytes: null,
          fileBytes: 2 * mb,
        },
        {
          appId: "a",
          appName: "Alpha",
          kind: "site",
          dbBytes: 0,
          fileBytes: 3 * mb,
        },
      ],
    });
    const wrapper = mount(StorageView, {
      global: { plugins: [createPinia(), router] },
    });
    await flushPromises();

    expect(get).toHaveBeenCalledWith("/users/storage");
    const apps = wrapper.findAll("main li.card, ul > li.card");
    expect(apps.map((a) => text(a.find("h2")))).toEqual(["Alpha", "Beta"]);
    expect(apps[0]!.findAll("tr").map(row)).toEqual([
      "Part | Database | Files",
      "The app's own data | 2 MB | 1 MB",
      "Sales team data | \u2014 | 2 MB",
      "Site | \u2014 | 3 MB",
    ]);
    expect(text(apps[0]!)).toContain("8 MB");
    expect(apps[1]!.findAll("tbody tr").map(row)).toEqual([
      "Your personal data | 1 MB | 5 MB",
    ]);
  });

  it("says so when there's no data", async () => {
    get.mockResolvedValue({ data: [] });
    const wrapper = mount(StorageView, {
      global: { plugins: [createPinia(), router] },
    });
    await flushPromises();
    expect(wrapper.text()).toContain("No data yet.");
  });
});

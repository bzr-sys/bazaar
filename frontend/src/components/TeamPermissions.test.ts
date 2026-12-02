import { flushPromises, mount } from "@vue/test-utils";
import { createPinia } from "pinia";
import { describe, expect, it, vi } from "vitest";

const get = vi.hoisted(() => vi.fn());
vi.mock("@/http", () => ({
  http: { get, defaults: { headers: { common: {} } } },
  getHttpErrorMessage: (e: unknown) =>
    e instanceof Error ? e.message : "error",
}));

import TeamPermissions from "./TeamPermissions.vue";

const grant = {
  collectionName: "_meta_db",
  granteeType: "team",
  granteeId: "t",
  types: ["read"],
};

async function shown(list: unknown, defaults: unknown[]) {
  get.mockImplementation(async (url: string) => ({
    data: url.endsWith("/defaults") ? { defaults } : list,
  }));
  const wrapper = mount(TeamPermissions, {
    props: { teamId: "t", appId: "a" },
    global: { plugins: [createPinia()] },
  });
  await wrapper.get("button").trigger("click");
  await flushPromises();
  return wrapper.text();
}

describe("TeamPermissions", () => {
  it("says so when there's no DB, instead of offering the defaults", async () => {
    const text = await shown({ exists: false, permissions: [] }, [grant]);
    expect(text).toContain("No database yet");
    expect(text).not.toContain("Restore defaults");
  });

  it("offers missing defaults when the DB exists", async () => {
    const text = await shown({ exists: true, permissions: [] }, [grant]);
    expect(text).not.toContain("No database yet");
    expect(text).toContain("Restore defaults");
  });
});

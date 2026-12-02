import { h, nextTick } from "vue";
import { mount } from "@vue/test-utils";
import { createPinia } from "pinia";
import { createMemoryHistory, createRouter } from "vue-router";
import { describe, expect, it, vi } from "vitest";

const httpGet = vi.hoisted(() => vi.fn());
const httpPost = vi.hoisted(() => vi.fn());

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

// No deployment: core
vi.mock("@/extensions", () => ({ extensions: undefined }));

import CreateOrgForm from "./CreateOrgForm.vue";

async function flush() {
  for (let i = 0; i < 8; i++) {
    await new Promise((r) => setTimeout(r, 0));
    await nextTick();
  }
}

describe("CreateOrgForm", () => {
  it("opens the new org and closes the form, without a deployment", async () => {
    httpGet.mockResolvedValue({ data: [] });
    httpPost.mockResolvedValue({ data: { id: "org-new" } });
    const blank = { render: () => h("div") };
    const router = createRouter({
      history: createMemoryHistory(),
      routes: [{ path: "/org", name: "org", component: blank }],
    });
    await router.push("/org");
    const wrapper = mount(CreateOrgForm, {
      global: { plugins: [createPinia(), router] },
    });

    await wrapper.find("#name").setValue("Acme Inc");
    await wrapper.find("#handle").setValue("acme");
    await wrapper.find("form").trigger("submit");
    await flush();

    expect(httpPost).toHaveBeenCalledWith(
      "/organizations",
      expect.objectContaining({ name: "Acme Inc", handle: "acme" }),
    );
    expect(router.currentRoute.value.query.orgId).toBe("org-new");
    expect(wrapper.emitted("hideCreateOrg")).toHaveLength(1);
  });
});

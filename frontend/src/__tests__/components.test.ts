import { describe, it, expect } from "vitest";
import { mount } from "@vue/test-utils";
import { createPinia } from "pinia";
import { createRouter, createMemoryHistory } from "vue-router";

import LoadingIndicator from "@/components/LoadingIndicator.vue";
import BaseCard from "@/components/BaseCard.vue";
import ModalFooter from "@/components/ModalFooter.vue";
import RootAlerts from "@/components/RootAlerts.vue";
import CloseIconSVG from "@/components/CloseIconSVG.vue";
import EmailIconSVG from "@/components/EmailIconSVG.vue";
import LogoFullSVG from "@/components/LogoFullSVG.vue";
import LogoIconSVG from "@/components/LogoIconSVG.vue";
import TrashIconSVG from "@/components/TrashIconSVG.vue";
import UserIconSVG from "@/components/UserIconSVG.vue";

const router = createRouter({
  history: createMemoryHistory(),
  routes: [{ path: "/", component: { template: "<div />" } }],
});

// eslint-disable-next-line @typescript-eslint/no-explicit-any
function mountWithPlugins(component: any, options: Record<string, any> = {}) {
  return mount(component, {
    global: {
      plugins: [createPinia(), router],
      stubs: {
        RouterLink: true,
        RouterView: true,
      },
      ...options.global,
    },
    ...options,
  });
}

describe("LoadingIndicator", () => {
  it("mounts and renders loading element", () => {
    const wrapper = mountWithPlugins(LoadingIndicator);
    expect(wrapper.find(".loading").exists()).toBe(true);
    expect(wrapper.find("[aria-label='Loading']").exists()).toBe(true);
  });
});

describe("BaseCard", () => {
  it("mounts and renders card structure", () => {
    const wrapper = mountWithPlugins(BaseCard, {
      slots: { default: "<p>Content</p>" },
    });
    expect(wrapper.find(".card").exists()).toBe(true);
  });
});

describe("ModalFooter", () => {
  it("mounts and renders", () => {
    const wrapper = mountWithPlugins(ModalFooter);
    expect(wrapper.exists()).toBe(true);
  });
});

describe("RootAlerts", () => {
  it("mounts and renders", () => {
    const wrapper = mountWithPlugins(RootAlerts);
    expect(wrapper.exists()).toBe(true);
  });
});

describe("SVG icon components", () => {
  it("CloseIconSVG mounts", () => {
    const wrapper = mountWithPlugins(CloseIconSVG);
    expect(wrapper.find("svg").exists()).toBe(true);
  });

  it("EmailIconSVG mounts", () => {
    const wrapper = mountWithPlugins(EmailIconSVG);
    expect(wrapper.find("svg").exists()).toBe(true);
  });

  it("LogoFullSVG mounts", () => {
    const wrapper = mountWithPlugins(LogoFullSVG);
    expect(wrapper.find("svg").exists()).toBe(true);
  });

  it("LogoIconSVG mounts", () => {
    const wrapper = mountWithPlugins(LogoIconSVG);
    expect(wrapper.find("svg").exists()).toBe(true);
  });

  it("TrashIconSVG mounts", () => {
    const wrapper = mountWithPlugins(TrashIconSVG);
    expect(wrapper.find("svg").exists()).toBe(true);
  });

  it("UserIconSVG mounts", () => {
    const wrapper = mountWithPlugins(UserIconSVG);
    expect(wrapper.find("svg").exists()).toBe(true);
  });
});

describe("LoginFlow", async () => {
  const { default: LoginFlow } = await import("@/components/LoginFlow.vue");

  it("mounts with required props", () => {
    const wrapper = mountWithPlugins(LoginFlow, {
      props: { doLogin: () => {} },
    });
    expect(wrapper.exists()).toBe(true);
  });
});

describe("AccountUsage", async () => {
  const { default: AccountUsage } =
    await import("@/components/AccountUsage.vue");

  it("mounts and renders stats", () => {
    const wrapper = mountWithPlugins(AccountUsage);
    expect(wrapper.exists()).toBe(true);
    expect(wrapper.find("[aria-label='Storage usage']").exists()).toBe(true);
  });
});

describe("ProfileCard", async () => {
  const { default: ProfileCard } = await import("@/components/ProfileCard.vue");

  it("mounts", () => {
    const wrapper = mountWithPlugins(ProfileCard);
    expect(wrapper.exists()).toBe(true);
  });
});

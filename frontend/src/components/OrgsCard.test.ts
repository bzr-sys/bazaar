import { createApp, defineComponent, h, nextTick, type App } from "vue";
import { mount } from "@vue/test-utils";
import { createPinia, setActivePinia } from "pinia";
import { createMemoryHistory, createRouter, type Router } from "vue-router";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { useStateStore } from "@/stores/state";

const httpGet = vi.hoisted(() => vi.fn());

vi.mock("@/http", () => ({
  http: {
    get: httpGet,
    put: vi.fn(),
    post: vi.fn(),
    delete: vi.fn(),
  },
  getHttpErrorMessage: (e: unknown) =>
    e instanceof Error ? e.message : "error",
}));

import OrgsCard from "./OrgsCard.vue";

const migratedOrg = {
  id: "bzr",
  name: "Bazaar",
  handle: "bzr",
  primaryTeam: {
    id: "bzr",
    name: "Entire org",
    admins: ["user-1"],
    members: ["user-2"],
  },
};

const bazaarOrg = {
  id: "c542891c-7159-452f-bfee-d91a4a998048",
  name: "Bazaar",
  handle: "bzr",
  admins: ["user-1"],
  subscription: null,
  primaryTeam: {
    id: "c542891c-7159-452f-bfee-d91a4a998048",
    name: "Entire org",
    admins: ["user-1"],
    members: ["user-2", "user-3"],
    invites: [],
    requests: [],
  },
};

let orgFixture: Record<string, unknown> = migratedOrg;

async function flush() {
  for (let i = 0; i < 8; i++) {
    await Promise.resolve();
    await nextTick();
  }
}

describe("OrgsCard", () => {
  let host: HTMLDivElement;
  let app: App;
  let router: Router;

  async function mountCard(path = "/m/org?hasOnMessage") {
    httpGet.mockImplementation((url: string) => {
      if (url === "/organizations") {
        return Promise.resolve({ data: [orgFixture] });
      }
      if (url === `/organizations/${String(orgFixture.id)}`) {
        return Promise.resolve({ data: orgFixture });
      }
      if (url === "/teams") {
        return Promise.resolve({ data: [] });
      }
      if (url.startsWith("/users/")) {
        const id = url.slice("/users/".length);
        return Promise.resolve({ data: { id, name: id, handle: id } });
      }
      return Promise.reject(new Error(`unexpected ${url}`));
    });

    const pinia = createPinia();
    setActivePinia(pinia);
    useStateStore().info.id = "user-1";

    router = createRouter({
      history: createMemoryHistory(),
      routes: [
        { path: "/m/org", component: { template: "<div />" } },
        {
          path: "/m/p/:handle",
          name: "profileModal",
          component: { template: "<div />" },
        },
        {
          path: "/p/:handle",
          name: "profile",
          component: { template: "<div />" },
        },
        {
          path: "/m/subscribe-org/:orgId",
          name: "subscribeOrgModal",
          component: { template: "<div />" },
        },
        {
          path: "/subscribe-org/:orgId",
          name: "subscribeOrg",
          component: { template: "<div />" },
        },
      ],
    });
    await router.push(path);
    await router.isReady();

    host = document.createElement("div");
    document.body.appendChild(host);
    app = createApp(OrgsCard, { isModal: true });
    app.use(pinia);
    app.use(router);
    app.config.errorHandler = (err) => {
      throw err;
    };
    app.mount(host);
    await flush();
  }

  beforeEach(async () => {
    orgFixture = migratedOrg;
    await mountCard();
  });

  afterEach(() => {
    app.unmount();
    host.remove();
  });

  it("keeps the way back and the org detail when a migrated org is opened", async () => {
    expect(host.textContent).toContain("Bazaar");

    // The row's button: avatar, name and handle
    const open = host.querySelector<HTMLButtonElement>("li button");
    open!.click();
    await flush();

    expect(host.textContent).toContain("Organizations");
    expect(host.textContent).toContain("Bazaar");
    // No owners sent (strangers get none; this migrated org has none): no list
    expect(host.textContent).not.toContain("Owners");
    expect(host.textContent).toContain("Admins");
    expect(host.textContent).toContain("Members");
    expect(host.querySelector(".card-body")).not.toBeNull();

    const back = [...host.querySelectorAll("button")].find((button) =>
      button.textContent?.includes("Organizations"),
    );
    back!.click();
    await nextTick();

    expect(host.textContent).toContain("My organizations");
    expect(host.textContent).toContain("Bazaar");
  });

  it("keeps room for the name: the badges wrap below it on a phone", () => {
    // jsdom has no layout. A row button that may shrink to nothing
    // (min-w-0) hid the name behind the badges at 320
    const open = host.querySelector<HTMLButtonElement>("li button");
    expect(open!.classList).toContain("min-w-40");
  });

  it("shows owners and members when the org subscription is null", async () => {
    app.unmount();
    host.remove();
    orgFixture = bazaarOrg;
    await mountCard();

    // The row's button: avatar, name and handle
    const open = host.querySelector<HTMLButtonElement>("li button");
    open!.click();
    await flush();

    expect(host.textContent).toContain("Owners");
    expect(host.textContent).toContain("user-1");
    expect(host.textContent).toContain("Admins");
    expect(host.textContent).toContain("Members");
    expect(host.textContent).toContain("user-2");
    expect(host.textContent).toContain("user-3");
    expect(host.querySelector(".card-body")).not.toBeNull();
  });

  it("opens the org given by the orgId query and drops it on the way back", async () => {
    app.unmount();
    host.remove();
    orgFixture = bazaarOrg;
    await mountCard(`/m/org?hasOnMessage&orgId=${bazaarOrg.id}`);

    expect(host.textContent).toContain("Owners");
    expect(host.textContent).toContain("user-2");
    expect(host.textContent).not.toContain("My organizations");

    const back = [...host.querySelectorAll("button")].find((button) =>
      button.textContent?.includes("Organizations"),
    );
    back!.click();
    await flush();

    expect(host.textContent).toContain("My organizations");
    await vi.waitFor(() =>
      expect(router.currentRoute.value.query).toEqual({ hasOnMessage: null }),
    );
    expect(host.textContent).toContain("My organizations");
  });
});

const org = {
  id: "org-1",
  name: "Orchard",
  handle: "orchard",
  admins: ["user-1"],
  primaryTeam: {
    id: "org-1",
    admins: ["user-1"],
    members: [],
    invites: [],
    requests: [],
  },
};

// The org's own card, which the list opens
const OrgCard = defineComponent({
  props: { orgId: { type: String, required: true } },
  setup: (props) => () => h("div", { class: "opened" }, props.orgId),
});

async function settle() {
  for (let i = 0; i < 8; i++) {
    await new Promise((r) => setTimeout(r, 0));
    await nextTick();
  }
}

describe("OrgsCard", () => {
  // Every part of a row opens its org: avatar, name and handle
  it.each(["avatar", "name", "handle"])(
    "opens the org from its row's %s",
    async (part) => {
      httpGet.mockImplementation((url: string) =>
        Promise.resolve({
          data: url === "/organizations" ? [org] : { id: "user-1" },
        }),
      );
      const pinia = createPinia();
      setActivePinia(pinia);
      useStateStore().info.id = "user-1";
      const router = createRouter({
        history: createMemoryHistory(),
        routes: [
          { path: "/org", name: "org", component: { render: () => null } },
        ],
      });
      await router.push("/org");
      const wrapper = mount(OrgsCard, {
        global: {
          plugins: [pinia, router],
          stubs: { OrgCard, SearchOrg: true },
        },
      });
      await settle();

      const row = wrapper.find("li");
      const target = {
        avatar: () => row.find("span"),
        name: () =>
          row
            .findAll("*")
            .find(
              (e) => e.element.children.length === 0 && e.text() === "Orchard",
            )!,
        handle: () => row.find(".handle-text"),
      }[part]!();
      await target.trigger("click");
      await settle();

      expect(wrapper.find(".opened").text()).toBe("org-1");
    },
  );
});

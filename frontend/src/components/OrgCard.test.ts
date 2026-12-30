import { createApp, nextTick, type App } from "vue";
import { createPinia, setActivePinia } from "pinia";
import { createMemoryHistory, createRouter } from "vue-router";
import { afterEach, describe, expect, it, vi } from "vitest";
import { useStateStore } from "@/stores/state";

const httpGet = vi.hoisted(() => vi.fn());
const httpPut = vi.hoisted(() => vi.fn());

vi.mock("@/http", () => ({
  http: { get: httpGet, put: httpPut, post: vi.fn(), delete: vi.fn() },
  getHttpErrorMessage: (e: unknown) =>
    e instanceof Error ? e.message : "error",
}));

// A deployment that limits who an org takes, unless a test says there's none
const deployment = vi.hoisted(() => ({
  extensions: undefined as Record<string, unknown> | undefined,
}));
vi.mock("@/extensions", () => ({
  get extensions() {
    return deployment.extensions;
  },
}));

import OrgCard from "./OrgCard.vue";

const org = {
  id: "org-1",
  name: "Org One",
  handle: "orgone",
  admins: ["user-1"],
  createdAt: "2026-01-01T00:00:00.000Z",
  primaryTeam: {
    id: "org-1",
    name: "Entire org",
    ownerType: "org",
    ownerId: "org-1",
    primary: true,
    admins: ["user-1"],
    members: [] as string[],
    invites: [] as string[],
    requests: [] as string[],
  },
};

async function flush() {
  for (let i = 0; i < 8; i++) {
    await Promise.resolve();
    await nextTick();
  }
}

describe("OrgCard", () => {
  let host: HTMLDivElement;
  let app: App;

  async function mountCard(data: Record<string, unknown> = org) {
    httpGet.mockImplementation((url: string) => {
      if (url === "/organizations/org-1") return Promise.resolve({ data });
      if (url.startsWith("/users/")) {
        const id = url.slice("/users/".length);
        return Promise.resolve({ data: { id, name: id, handle: id } });
      }
      return Promise.resolve({ data: [] });
    });
    const pinia = createPinia();
    setActivePinia(pinia);
    useStateStore().info.id = "user-1";
    const router = createRouter({
      history: createMemoryHistory(),
      routes: [
        { path: "/", name: "home", component: { template: "<div />" } },
        ...["profile", "appCreate", "app", "profileModal"].map((name) => ({
          path: `/${name}/:x?`,
          name,
          component: { template: "<div />" },
        })),
      ],
    });
    await router.push("/");
    await router.isReady();
    host = document.createElement("div");
    document.body.appendChild(host);
    app = createApp(OrgCard, { orgId: "org-1" });
    app.use(pinia);
    app.use(router);
    app.mount(host);
    await flush();
  }

  const invite = () =>
    [...host.querySelectorAll("button")].find(
      (b) => b.textContent?.trim() === "Invite Member",
    );

  afterEach(() => {
    app.unmount();
    host.remove();
    deployment.extensions = undefined;
    httpPut.mockReset();
  });

  it("lets an admin invite members without a deployment that limits it (core)", async () => {
    await mountCard();
    expect(host.textContent).toContain("Org One");
    expect(invite()).toBeDefined();
  });

  it("asks the deployment whether the org takes members", async () => {
    deployment.extensions = {
      takesMembers: () => false,
      orgStatus: () => "",
    };
    await mountCard();
    expect(host.textContent).toContain("Org One");
    expect(invite()).toBeUndefined();
  });

  it("sends one request on a double click, and takes clicks again after an error", async () => {
    await mountCard({
      ...org,
      primaryTeam: { ...org.primaryTeam, requests: ["user-2"] },
    });
    let fail!: (e: Error) => void;
    httpPut.mockReturnValue(new Promise((_, reject) => (fail = reject)));
    const accept = [...host.querySelectorAll("button")].find(
      (b) => b.textContent?.trim() === "Accept",
    )!;
    accept.click();
    await nextTick();
    accept.click();
    await flush();
    expect(httpPut).toHaveBeenCalledTimes(1);
    expect(httpPut).toHaveBeenCalledWith("/teams/org-1/acceptRequest", {
      userId: "user-2",
    });
    expect(accept.disabled).toBe(true);

    fail(new Error("nope"));
    await flush();
    expect(accept.disabled).toBe(false);
    expect(useStateStore().alerts.map((a) => a.message)).toContain("nope");
  });

  const group = (label: string) =>
    host.querySelector(`[role='group'][aria-label="${label}"]`)?.textContent;

  it("shows owners the org's storage and its apps' pool, used of the limit", async () => {
    await mountCard({
      ...org,
      dbStorageUsedBytes: 250_000,
      dbStorageLimitBytes: 1_000_000,
      blobStorageUsedBytes: 0,
      blobStorageLimitBytes: null,
      appDbStorageUsedBytes: 100_000,
      appDbStorageLimitBytes: 400_000,
      appBlobStorageUsedBytes: 0,
      appBlobStorageLimitBytes: 800_000,
    });
    expect(host.textContent).toContain("Storage");
    expect(group("Database")).toContain("25% of");
    expect(group("Files")).not.toContain("% of");
    expect(group("Apps' own data")).toContain("25% of");
  });

  it("shows no storage without it (not an owner)", async () => {
    await mountCard();
    expect(group("Database")).toBeUndefined();
  });
});

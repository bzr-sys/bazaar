import { createApp, nextTick, type App } from "vue";
import { createPinia, setActivePinia } from "pinia";
import { createMemoryHistory, createRouter, type Router } from "vue-router";
import { afterEach, describe, expect, it, vi } from "vitest";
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

// Statuses come from the deployment: one that gives each org a `status`,
// unless a test says there's none (core)
const deployment = vi.hoisted(() => ({ on: true }));
vi.mock("@/extensions", () => ({
  get extensions() {
    return deployment.on
      ? { orgStatus: (org: { status?: string }) => org.status ?? "" }
      : undefined;
  },
}));

import MyOrgsCard from "./MyOrgsCard.vue";

const ownedOrg = {
  id: "org-owned",
  name: "Owned Org",
  handle: "owned",
  admins: ["user-1"],
  status: "active",
  primaryTeam: {
    id: "org-owned",
    admins: ["user-1"],
    members: [],
    invites: [],
    requests: [],
  },
};

// Migrated org: no admins/invites/requests.
const memberOrg = {
  id: "org-member",
  name: "Member Org",
  handle: "member",
  status: "inactive",
  primaryTeam: { id: "org-member", admins: ["user-2"], members: ["user-1"] },
};

const teamAdminOrg = {
  id: "org-team-admin",
  name: "Team Admin Org",
  handle: "teamadmin",
  admins: ["user-2"],
  primaryTeam: { id: "org-team-admin", admins: ["user-1"], members: [] },
};

const invitedOrg = {
  id: "org-invited",
  name: "Invited Org",
  handle: "invited",
  admins: ["user-2"],
  primaryTeam: {
    id: "org-invited",
    admins: ["user-2"],
    members: [],
    invites: ["user-1"],
    requests: [],
  },
};

async function flush() {
  for (let i = 0; i < 8; i++) {
    await Promise.resolve();
    await nextTick();
  }
}

describe("MyOrgsCard", () => {
  let host: HTMLDivElement;
  let app: App;
  let router: Router;

  async function mountCard(orgs: unknown[]) {
    httpGet.mockImplementation((url: string) => {
      if (url === "/organizations") return Promise.resolve({ data: orgs });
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
        { path: "/", name: "home", component: { template: "<div />" } },
        { path: "/org", name: "org", component: { template: "<div />" } },
      ],
    });
    await router.push("/");
    await router.isReady();

    host = document.createElement("div");
    document.body.appendChild(host);
    app = createApp(MyOrgsCard);
    app.use(pinia);
    app.use(router);
    app.config.errorHandler = (err) => {
      throw err;
    };
    app.mount(host);
    await flush();
  }

  afterEach(() => {
    app.unmount();
    host.remove();
  });

  it("lists orgs the user belongs to with role and status, linking to the org", async () => {
    await mountCard([ownedOrg, memberOrg, teamAdminOrg, invitedOrg]);

    const rows = [
      ...host.querySelectorAll('[aria-label="Your organizations"] li'),
    ].map((li) => ({
      text: li.textContent ?? "",
      href: li.querySelector("a")?.getAttribute("href"),
    }));
    expect(rows).toHaveLength(3);

    expect(rows[0]!.text).toContain("Owned Org");
    expect(rows[0]!.text).toContain("@owned");
    expect(rows[0]!.text).toContain("Owner");
    expect(rows[0]!.text).toContain("active");
    expect(rows[0]!.href).toBe("/org?orgId=org-owned");

    expect(rows[1]!.text).toContain("Member Org");
    expect(rows[1]!.text).toContain("Member");
    expect(rows[1]!.text).toContain("inactive");

    expect(rows[2]!.text).toContain("Team Admin Org");
    expect(rows[2]!.text).toContain("Admin");

    // Invites are not memberships: listed apart, with a way to accept
    const invites = host.querySelector('[aria-label="Invitations"]');
    expect(invites?.textContent).toContain("Invited Org");
    expect(invites?.textContent).toContain("Accept invite");
  });

  it("shows no status without a deployment that gives one (core)", async () => {
    deployment.on = false;
    try {
      await mountCard([ownedOrg, memberOrg]);
      const text =
        host.querySelector('[aria-label="Your organizations"]')?.textContent ??
        "";
      expect(text).toContain("Owner");
      expect(text).not.toContain("active");
    } finally {
      deployment.on = true;
    }
  });

  it("shows an empty state linking to the org page", async () => {
    await mountCard([]);

    expect(host.textContent).toContain(
      "You're not part of any organization yet.",
    );
    const link = [...host.querySelectorAll("a")].find((a) =>
      a.textContent?.includes("Create or join an organization"),
    );
    expect(link?.getAttribute("href")).toBe("/org");
  });
});

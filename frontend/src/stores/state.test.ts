import { createPinia, setActivePinia } from "pinia";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { AlertType } from "@/types";
import { useStateStore } from "./state";

// A deployment whose accounts can be busy for a while
vi.mock("@/extensions", () => ({
  extensions: {
    accountBusy: (info: { busy?: boolean }) => info.busy === true,
  },
}));

vi.mock("@/http", () => ({
  http: { defaults: { headers: { common: {} } } },
  getHttpErrorMessage: (e: unknown) => String(e),
}));

describe("addAlert", () => {
  beforeEach(() => setActivePinia(createPinia()));

  it("shows errors", () => {
    const store = useStateStore();
    store.addAlert("Try again soon");
    expect(store.alerts).toHaveLength(1);
  });

  it("keeps errors back while the account is busy: everything is refused then", () => {
    const store = useStateStore();
    (store.info as { busy?: boolean }).busy = true;
    store.addAlert("Try again soon");
    expect(store.alerts).toEqual([]);

    store.addAlert("Name saved", AlertType.SUCCESS);
    expect(store.alerts).toHaveLength(1);
  });
});

describe("userApps", () => {
  beforeEach(() => setActivePinia(createPinia()));

  const auth = (appId: string, lastUsedAt?: string, appIconUrl?: string) => ({
    id: `auth-${appId}`,
    appId,
    appName: appId,
    appUrl: `https://${appId}.test`,
    appIconUrl,
    appDeleted: false,
    error: "",
    scope: "",
    lastUsedAt,
  });

  it("lists the most recently used first, then by name", () => {
    const store = useStateStore();
    store.appAuthorizations = [
      auth("zeta"),
      auth("old", "2026-09-01T00:00:00.000Z"),
      auth("alpha"),
      auth("recent", "2026-11-12T10:00:00.000Z"),
    ];
    store.databases = [
      {
        appId: "data-only",
        appName: "beta",
        appDeleted: false,
        error: "",
        name: "db",
        bytes: 1,
      },
    ];
    expect(store.userApps.map((a) => a.name)).toEqual([
      "recent",
      "old",
      "alpha",
      "beta",
      "zeta",
    ]);
  });

  it("takes the icon from the authorization or the database", () => {
    const store = useStateStore();
    store.appAuthorizations = [auth("a", undefined, "https://icon.test/a")];
    store.databases = [
      {
        appId: "b",
        appName: "b",
        appIconUrl: "https://icon.test/b",
        appDeleted: false,
        error: "",
        name: "db",
        bytes: 1,
      },
    ];
    expect(store.userApps.map((a) => [a.id, a.iconUrl])).toEqual([
      ["a", "https://icon.test/a"],
      ["b", "https://icon.test/b"],
    ]);
  });
});

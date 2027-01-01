import { describe, it, expect, vi } from "vitest";
import { API } from "../../src/api/raw";
import { BazaarError, ErrorTypes } from "../../src/utils/index";
import type { Connection } from "../../src/api/connection";

const rules = { collections: { posts: [] } };
const report = {
  data: { upToDate: true, created: [], deleted: [], collections: [] },
};

/** A connection whose apply answers with `apply`, everything else with nothing */
function fake(apply: () => unknown, uri: string | null = "http://x") {
  const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
  const emit = vi.fn(async (event: string) =>
    event.endsWith(":permissions:apply") ? apply() : { data: [] },
  );
  const api = new API({ bazaarUri: "http://x", rules }, {
    emit,
    uri: () => uri,
  } as unknown as Connection);
  const applies = () =>
    emit.mock.calls.filter(([e]) => e.endsWith(":permissions:apply")).length;
  return { api, applies, warn };
}

describe("The app's rules", () => {
  it("are applied once, before the first call, then again after a reset", async () => {
    const { api, applies } = fake(() => report);
    await Promise.all([api.collectionsList(), api.collectionsList()]);
    await api.rulesReady();
    expect(applies()).toBe(1);
    api.resetRules();
    await api.collectionsList();
    expect(applies()).toBe(2);
  });

  it("refused where the user may not grant: not tried again, no warning", async () => {
    const { api, applies, warn } = fake(() => {
      throw new BazaarError(ErrorTypes.NoPermission, "No (read) permissions");
    });
    await api.collectionsList();
    await api.collectionsList();
    expect(applies()).toBe(1);
    expect(warn).not.toHaveBeenCalled();
    warn.mockRestore();
  });

  it("failed otherwise: the call still goes, and the next tries again", async () => {
    const { api, applies, warn } = fake(() => {
      throw new BazaarError(ErrorTypes.Unspecified, "Server error");
    });
    expect(await api.collectionsList()).toEqual({ data: [] });
    await api.collectionsList();
    expect(applies()).toBe(2);
    expect(warn).toHaveBeenCalledTimes(2);
    warn.mockRestore();
  });

  it("wait for nothing while logged out", async () => {
    const { api, applies } = fake(() => report, null);
    await api.rulesReady();
    expect(applies()).toBe(0);
  });
});

import { describe, it, expect, vi, afterEach } from "vitest";
import { OrganizationsAPI } from "../../src/api/organizations";
import { SocialAPI } from "../../src/api/social";
import { MarketAPI } from "../../src/api/market";
import { API } from "../../src/api/raw";
import type { Connection } from "../../src/api/connection";

// What each call hands the raw API: [path, onMessage, onClose]
function opened(open: (api: API) => void) {
  const openPopup = vi.fn();
  open({ openPopup } as unknown as API);
  return openPopup.mock.calls[0];
}

const pick = () => {};
const close = () => {};

describe("orgs.openPopup", () => {
  it("opens the list", () => {
    expect(opened((api) => new OrganizationsAPI(api).openPopup())).toEqual([
      "/m/org",
      undefined,
      undefined,
    ]);
    expect(
      opened((api) =>
        new OrganizationsAPI(api).openPopup({ onSelect: pick }, close),
      ),
    ).toEqual(["/m/org?hasOnMessage", pick, close]);
  });

  it("opens the given org", () => {
    expect(
      opened((api) => new OrganizationsAPI(api).openPopup({ orgId: "org 1" })),
    ).toEqual(["/m/org?orgId=org%201", undefined, undefined]);
    expect(
      opened((api) =>
        new OrganizationsAPI(api).openPopup(
          { orgId: "org-1", onSelect: pick },
          close,
        ),
      ),
    ).toEqual(["/m/org?hasOnMessage&orgId=org-1", pick, close]);
  });

  it("keeps the positional form", () => {
    expect(
      opened((api) => new OrganizationsAPI(api).openPopup(pick, close)),
    ).toEqual(["/m/org?hasOnMessage", pick, close]);
    expect(
      opened((api) => new OrganizationsAPI(api).openPopup(null, close)),
    ).toEqual(["/m/org", undefined, close]);
    expect(
      opened((api) => new OrganizationsAPI(api).openModal(pick, close)),
    ).toEqual(["/m/org?hasOnMessage", pick, close]);
  });
});

describe("social.openPopup", () => {
  it("takes options", () => {
    expect(opened((api) => new SocialAPI(api).openPopup())).toEqual([
      "/m/social",
      undefined,
      undefined,
    ]);
    expect(
      opened((api) => new SocialAPI(api).openPopup({ onSelect: pick }, close)),
    ).toEqual(["/m/social?hasOnMessage", pick, close]);
    expect(opened((api) => new SocialAPI(api).openPopup({}, close))).toEqual([
      "/m/social",
      undefined,
      close,
    ]);
  });

  it("keeps the positional form", () => {
    expect(opened((api) => new SocialAPI(api).openPopup(pick))).toEqual([
      "/m/social?hasOnMessage",
      pick,
      undefined,
    ]);
    expect(opened((api) => new SocialAPI(api).openPopup(null, close))).toEqual([
      "/m/social",
      undefined,
      close,
    ]);
  });
});

describe("market.openPopup", () => {
  it("takes options", () => {
    expect(opened((api) => new MarketAPI(api, "app").openPopup())).toEqual([
      "/m/market",
      undefined,
      undefined,
    ]);
    expect(
      opened((api) => new MarketAPI(api, "app").openPopup({}, close)),
    ).toEqual(["/m/market", undefined, close]);
  });

  it("keeps the positional form", () => {
    expect(opened((api) => new MarketAPI(api, "app").openPopup(close))).toEqual(
      ["/m/market", undefined, close],
    );
    expect(opened((api) => new MarketAPI(api, "app").openModal(close))).toEqual(
      ["/m/market", undefined, close],
    );
  });
});

describe("a popup the browser blocks", () => {
  afterEach(() => vi.restoreAllMocks());

  const raw = () =>
    new API({ bazaarUri: "http://bzr.test" }, {} as unknown as Connection);

  it("returns false and never calls onClose", () => {
    vi.spyOn(window, "open").mockReturnValue(null);
    vi.spyOn(console, "error").mockImplementation(() => {});
    vi.useFakeTimers();
    const onClose = vi.fn();
    expect(raw().openPopup("/m/org", undefined, onClose)).toBe(false);
    vi.advanceTimersByTime(2000);
    vi.useRealTimers();
    expect(onClose).not.toHaveBeenCalled();
  });

  it("returns true when it opens", () => {
    vi.spyOn(window, "open").mockReturnValue({
      closed: false,
      focus: () => {},
    } as unknown as Window);
    expect(raw().openPopup("/m/org")).toBe(true);
  });

  it("is what every popup returns", () => {
    const api = { openPopup: () => false } as unknown as API;
    const market = new MarketAPI(api, "app");
    expect(new OrganizationsAPI(api).openPopup()).toBe(false);
    expect(new OrganizationsAPI(api).openModal()).toBe(false);
    expect(new SocialAPI(api).openPopup()).toBe(false);
    expect(new SocialAPI(api).openModal()).toBe(false);
    expect(market.openPopup()).toBe(false);
    expect(market.openModal()).toBe(false);
    expect(market.purchases.openPopup({ productId: "p" })).toBe(false);
    expect(market.purchases.make("p")).toBe(false);
    expect(market.purchases.manage("p")).toBe(false);
    expect(market.purchases.openModal({ purchaseId: "p" })).toBe(false);

    const opens = { openPopup: () => true } as unknown as API;
    expect(new OrganizationsAPI(opens).openPopup()).toBe(true);
    expect(
      new MarketAPI(opens, "app").purchases.openPopup({
        sellerId: "s",
        group: "g",
      }),
    ).toBe(true);
  });
});

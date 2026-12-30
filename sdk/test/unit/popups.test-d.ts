import { describe, it, expectTypeOf } from "vitest";
import type { BazaarApp } from "../../src/index";

describe("openPopup", () => {
  it("takes (options, onClose)", () => {
    const check = (bzr: BazaarApp) => {
      bzr.orgs.openPopup();
      bzr.orgs.openPopup(
        { orgId: "o", onSelect: (teamId: string) => teamId },
        () => {},
      );
      bzr.social.openPopup({ onSelect: (userId: string) => userId }, null);
      bzr.market.openPopup({}, () => {});
      // @ts-expect-error orgId is a string
      bzr.orgs.openPopup({ orgId: 1 });
      // @ts-expect-error the seller setup takes no options yet
      bzr.market.openPopup({ orgId: "o" });
    };
    void check;
  });

  it("returns whether it opened", () => {
    const check = (bzr: BazaarApp) => {
      expectTypeOf(bzr.orgs.openPopup()).toEqualTypeOf<boolean>();
      expectTypeOf(bzr.social.openPopup()).toEqualTypeOf<boolean>();
      expectTypeOf(bzr.market.openPopup()).toEqualTypeOf<boolean>();
      expectTypeOf(
        bzr.market.purchases.openPopup({ productId: "p" }),
      ).toEqualTypeOf<boolean>();
    };
    void check;
  });

  it("keeps the positional form", () => {
    const check = (bzr: BazaarApp) => {
      bzr.orgs.openPopup(
        (teamId: string) => teamId,
        () => {},
      );
      bzr.orgs.openPopup(null, () => {});
      bzr.social.openPopup((userId: string) => userId);
      bzr.social.openPopup(null, () => {});
      bzr.market.openPopup(() => {});
      bzr.market.openPopup(null);
    };
    void check;
  });
});

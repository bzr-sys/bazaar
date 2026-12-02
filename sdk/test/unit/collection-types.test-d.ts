import { describe, it, expectTypeOf } from "vitest";
import type { AnyDoc, BazaarApp, BazaarContext } from "../../src/index";
import type { CollectionAPI } from "../../src/api/collection";

type Weight = { id: string; weightKg: number };

describe("collection()", () => {
  it("is open without a type", () => {
    const check = (bzr: BazaarApp, context: BazaarContext) => {
      expectTypeOf(bzr.collection("x")).toEqualTypeOf<CollectionAPI<AnyDoc>>();
      expectTypeOf(context.collection("x")).toEqualTypeOf<
        CollectionAPI<AnyDoc>
      >();
      void bzr.collection("x").updateOne("1", { weightKg: 82 });
      void context.collection("x").updateOne("1", { weightKg: 82 });
    };
    void check;
  });

  it("stays strict with a type", () => {
    const check = (bzr: BazaarApp) => {
      const weights = bzr.collection<Weight>("weights");
      void weights.updateOne("1", { weightKg: 82 });
      // @ts-expect-error unknown field
      void weights.updateOne("1", { heightCm: 180 });
      // @ts-expect-error wrong type
      void weights.updateOne("1", { weightKg: "82" });
    };
    void check;
  });
});

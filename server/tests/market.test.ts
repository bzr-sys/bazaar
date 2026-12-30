/** Core has no market: nobody sells, there are no products to buy */
import {
  marketCanSell,
  monetizationStatus,
  productsCreate,
  productsList,
  purchasesList,
  salesList,
} from "../api/market.ts";
import { getDbCases } from "./helpers/db-cases.ts";
import { useTestContext } from "./helpers/context.ts";
import { seedUserWithTeam } from "./helpers/seed.ts";
import { noMarket, setMarket } from "../market/hooks.ts";
import { ErrorTypes } from "../errors/api.ts";

type Reply = { data?: unknown; error?: { type: number; message: string } };
type Handler = (
  this: { userId: string; appId: string },
  payload: unknown,
  callback: (reply: Reply) => void,
) => unknown;

function emit(handler: Handler, payload: unknown): Promise<Reply> {
  return new Promise((resolve) => {
    void handler.call(
      { userId: "ana-market", appId: "app-market" },
      payload,
      resolve,
    );
  });
}

for (const { factory, name } of getDbCases()) {
  describe(`No market - ${name}`, () => {
    const ctx = useTestContext({ factory });

    beforeEach(async () => {
      await seedUserWithTeam(ctx().db, "ana-market", {
        handle: "anamarket",
      });
    });

    it("refuses to create products", async () => {
      const reply = await emit(productsCreate(ctx().serverConfig) as Handler, {
        product: { name: "Pro", costInCents: 500, repeatInterval: "month" },
      });
      expect(reply.error?.message).toBe("Payments need Bazaar's cloud");
    });

    it("answers the deprecated status: nobody can sell", async () => {
      const reply = await emit(
        monetizationStatus(ctx().serverConfig) as Handler,
        {},
      );
      expect(reply.data).toEqual({
        canMonetize: false,
        paymentsEnabled: false,
      });
    });

    it("answers canSell: nobody can sell", async () => {
      const reply = await emit(
        marketCanSell(ctx().serverConfig) as Handler,
        {},
      );
      expect(reply).toEqual({ data: false });
    });

    it("lists no products, purchases or sales", async () => {
      const config = ctx().serverConfig;
      for (const handler of [productsList, purchasesList, salesList]) {
        const reply = await emit(handler(config) as Handler, {});
        expect(reply).toEqual({ data: [] });
      }
    });
  });

  describe(`Product limit - ${name}`, () => {
    const ctx = useTestContext({ factory });
    const create = (supportEmail?: string) =>
      emit(productsCreate({ ...ctx().serverConfig, supportEmail }) as Handler, {
        product: { name: "Pro", costInCents: 500, repeatInterval: "month" },
      });

    beforeEach(async () => {
      await seedUserWithTeam(ctx().db, "ana-market", {
        handle: "anamarket",
      });
      setMarket({
        ...noMarket,
        sellRefusal: () => null,
        productLimit: () => 0,
      });
    });

    afterEach(() => {
      setMarket(noMarket);
    });

    it("names the instance's support address when set", async () => {
      const reply = await create("help@example.test");
      expect(reply.error?.message).toBe(
        "You reached your product limit. Contact help@example.test to increase limit. Please state your desired limit and reason.",
      );
    });

    it("names no address without one", async () => {
      const reply = await create();
      expect(reply.error?.message).toBe("You reached your product limit.");
    });

    it("says the limit is the seller's own", async () => {
      const reply = await create();
      expect(reply.error).toMatchObject({
        type: ErrorTypes.LimitReached,
        limit: { name: "products", whose: "yours" },
      });
    });
  });
}

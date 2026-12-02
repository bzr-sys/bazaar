/**
 * The mock's market: anyone sells, purchases need no payment. The SDK's
 * purchase and selling popups are plain pages here, with Buy, Switch and
 * Cancel buttons.
 */
import express from "express";
import { uuidv4 } from "uuidv7";
import type { Market } from "@bzr/bazaar-server/market/hooks.ts";
import { ok } from "@bzr/bazaar-server/types/result.ts";
import { defaultProductLimit } from "@bzr/bazaar-server/limits/constants.ts";
import type {
  Extensions,
  ServerConfig,
} from "@bzr/bazaar-server/types/config.ts";
import type {
  ProductRecord,
  PurchaseRecord,
} from "@bzr/bazaar-server/types/db-records.ts";
import type { BazaarStores } from "@bzr/bazaar-server/bazaar/stores.ts";
import { authenticate } from "@bzr/bazaar-server/middleware/auth.ts";
import { popupPage } from "./popup.ts";

export const mockMarket: Market = {
  sellRefusal: () => null,
  status: () => ({ canMonetize: true, paymentsEnabled: true }),
  productLimit: () => defaultProductLimit,
  createPrice: async () =>
    ok({ id: `price_mock_${uuidv4()}`, currency: "usd" }),
  deactivatePrice: async () => ok(undefined),
};

const runningStatuses = ["active", "trialing", "past_due"];

type Refusal = { status: number; message: string };

/** Stores a purchase of `product` by `buyerId`, as a paid checkout would */
export async function buy(
  stores: BazaarStores,
  buyerId: string,
  product: ProductRecord | null | undefined,
  canceled?: boolean,
): Promise<PurchaseRecord | Refusal> {
  if (!product) return { status: 404, message: "Product does not exist" };
  if (!product.active) {
    return { status: 400, message: "This product cannot be purchased" };
  }
  if (product.sellerId === buyerId) {
    return { status: 400, message: "You cannot buy your own product" };
  }
  const subscription = product.repeatInterval !== "never";
  if (subscription) {
    const running = await groupSubscription(stores, buyerId, product);
    if (running) {
      return {
        status: 400,
        message:
          "You're already subscribed to one of these options. Change your subscription instead.",
      };
    }
  }
  const purchase: PurchaseRecord = {
    id: `purchase_mock_${uuidv4()}`,
    productId: product.id,
    buyerId,
    appId: product.appId,
    type: (subscription ? "subscription" : "single") as PurchaseRecord["type"],
    status: "active",
    ...(canceled === true ? { canceled } : {}),
  };
  const inserted = await stores.purchases.insert(purchase);
  if (!inserted.success)
    return { status: 500, message: inserted.error.message };
  return purchase;
}

/** The buyer's running subscription to a product of the same seller, app and group */
async function groupSubscription(
  stores: BazaarStores,
  buyerId: string,
  product: ProductRecord,
): Promise<PurchaseRecord | undefined> {
  const group = await groupProducts(stores, product);
  const found = await stores.purchases.of(buyerId, {
    filter: {
      type: "subscription",
      status: { $in: runningStatuses },
      productId: { $in: group.map((p) => p.id) },
    },
  });
  return found.success ? found.value[0] : undefined;
}

async function groupProducts(
  stores: BazaarStores,
  product: Pick<ProductRecord, "sellerId" | "appId" | "group">,
): Promise<ProductRecord[]> {
  const found = await stores.products.of(product.sellerId, {
    filter: { appId: product.appId, group: product.group, active: true },
  });
  return found.success ? found.value : [];
}

function isRefusal(x: unknown): x is Refusal {
  return typeof x === "object" && x != null && "message" in x && "status" in x;
}

/** The popups' pages and the routes they call */
export function mockMarketExtensions(config: ServerConfig): Extensions {
  const stores = config.stores;
  return {
    root: (app) => {
      app.get("/m/purchase", (_req, res) => {
        res.type("html").send(popupPage("purchase"));
      });
      // /m/monetization: the old name, for SDKs before bzr.market
      app.get(["/m/market", "/m/monetization"], (_req, res) => {
        res.type("html").send(popupPage("market"));
      });
    },
    api: (api) => {
      const router = express.Router();
      router.use(authenticate(config));

      // What the purchase popup shows: products to buy, or the purchase to change
      router.get("/popup", async (req, res) => {
        const userId = req.user as string;
        const q = req.query as Record<string, string | undefined>;
        let product: ProductRecord | null | undefined;
        let purchase: PurchaseRecord | undefined;
        if (q.purchase != null) {
          const found = await stores.purchases.of(userId, {
            filter: { id: q.purchase },
          });
          purchase = found.success ? found.value[0] : undefined;
          if (!purchase) {
            res.status(404).json({ message: "Purchase does not exist" });
            return;
          }
        }
        const productId = purchase?.productId ?? q.product;
        if (productId != null) {
          const found = await stores.products.getById(productId);
          product = found.success ? found.value : null;
          if (!product) {
            res.status(404).json({ message: "Product does not exist" });
            return;
          }
        }
        const group =
          product != null
            ? product.repeatInterval === "never"
              ? [product]
              : await groupProducts(stores, product)
            : await groupProducts(stores, {
                sellerId: q.seller ?? "",
                appId: q.app ?? "",
                group: q.group ?? "",
              });
        const running =
          purchase ??
          (group[0] != null
            ? await groupSubscription(stores, userId, group[0])
            : undefined);
        res.json({ products: group, purchase: running ?? null, userId });
      });

      router.post("/purchases", async (req, res) => {
        const userId = req.user as string;
        const found = await stores.products.getById(
          String(req.body?.productId ?? ""),
        );
        const bought = await buy(
          stores,
          userId,
          found.success ? found.value : null,
        );
        if (isRefusal(bought)) {
          res.status(bought.status).json({ message: bought.message });
          return;
        }
        res.json(bought);
      });

      // Switch to another product of the group, cancel or resume
      router.put("/purchases/:id", async (req, res) => {
        const userId = req.user as string;
        const found = await stores.purchases.of(userId, {
          filter: { id: req.params.id },
        });
        const purchase = found.success ? found.value[0] : undefined;
        if (!purchase || purchase.type !== "subscription") {
          res.status(400).json({ message: "Cannot find subscription" });
          return;
        }
        const update: Partial<PurchaseRecord> &
          Pick<PurchaseRecord, "id" | "buyerId"> = {
          id: purchase.id,
          buyerId: purchase.buyerId,
        };
        const body = req.body as { productId?: string; canceled?: boolean };
        if (body.productId != null) {
          const current = await stores.products.getById(purchase.productId);
          const next = await stores.products.getById(body.productId);
          const a = current.success ? current.value : null;
          const b = next.success ? next.value : null;
          if (
            !a ||
            !b ||
            !b.active ||
            b.repeatInterval === "never" ||
            b.sellerId !== a.sellerId ||
            b.appId !== a.appId ||
            b.group !== a.group
          ) {
            res
              .status(400)
              .json({ message: "Cannot switch subscription to this product" });
            return;
          }
          update.productId = b.id;
        }
        if (body.canceled != null) update.canceled = body.canceled === true;
        const updated = await stores.purchases.update(update);
        if (!updated.success) {
          res.status(500).json({ message: updated.error.message });
          return;
        }
        res.json({ ...purchase, ...update });
      });

      api.use("/mock", router);
    },
  };
}

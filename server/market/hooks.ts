/**
 * Where products are paid. Core has no payments: nobody can sell, and
 * the products and purchases API answers with none. A deployment with
 * payments sets its own with `setMarket` at startup, before serving.
 */
import type { ServerConfig } from "../types/config.ts";
import type { ApiError } from "../types/api.ts";
import type {
  App,
  Organization,
  ProductRecord,
  UserRecord,
} from "../types/db-records.ts";
import type { Result } from "../types/result.ts";
import { ok, err } from "../types/result.ts";
import { ErrorTypes } from "../errors/api.ts";

/** A user or org that sells: its whole record, as the market reads it */
export type Seller = UserRecord | Organization;

export interface Market {
  /** Why `seller` (an org when `org`) can't create products, or null */
  sellRefusal(seller: Seller, org: boolean): string | null;
  /**
   * What the deprecated `monetization:status` answers for `seller`;
   * `market:canSell` is true with both
   */
  status(seller: Seller): { canMonetize: boolean; paymentsEnabled: boolean };
  /** Active products `seller` may have in one app */
  productLimit(seller: Seller): number;
  /** Sets up a new product's price where it's paid: its ID and currency */
  createPrice(
    config: ServerConfig,
    product: {
      name: string;
      costInCents: number;
      repeatInterval: string;
    },
    seller: { id: string; name: string },
    app: App,
    userId: string,
  ): Promise<Result<{ id: string; currency: string }, ApiError>>;
  /** Stops selling `product` */
  deactivatePrice(
    config: ServerConfig,
    product: ProductRecord,
  ): Promise<Result<void, ApiError>>;
}

const noPayments = "Payments need Bazaar's cloud";

export const noMarket: Market = {
  sellRefusal: () => noPayments,
  status: () => ({ canMonetize: false, paymentsEnabled: false }),
  productLimit: () => 0,
  createPrice: async () =>
    err({ type: ErrorTypes.NoPermission, message: noPayments }),
  deactivatePrice: async () => ok(undefined),
};

let current: Market = noMarket;

/** Called once at startup by a deployment with payments */
export function setMarket(m: Market): void {
  current = m;
}

export function market(): Market {
  return current;
}

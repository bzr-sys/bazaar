import type {
  NewProduct,
  ProductUpdate,
  Purchase,
  PurchaseType,
  SubscribeListener,
} from "../types/index.js";
import { API } from "./raw.js";

/**
 * The class that encapsulates the market API: products, purchases, sales
 * @internal
 */
export class MarketAPI {
  protected api: API;
  private appId: string;

  /** Apps get this from `BazaarApp`. @hidden */
  constructor(api: API, appId: string) {
    this.api = api;
    this.appId = appId;
  }

  /**
   * Opens the seller setup in a popup (`window.open`).
   * Iframe and dialog modals are disabled.
   * @param options - None yet.
   * @param onClose - Called when the popup closes.
   * @returns `false` when the browser blocked the popup: `onClose` won't be
   * called, so tell the user to allow popups or try again from a click.
   */
  openPopup(
    options?: Record<string, never>,
    onClose?: (() => void) | null,
  ): boolean;
  /** @deprecated Use `openPopup({}, onClose)`. */
  openPopup(onClose: (() => void) | null): boolean;
  openPopup(
    options: Record<string, never> | (() => void) | null = {},
    onClose: (() => void) | null = null,
  ) {
    const close = typeof options === "function" ? options : onClose;
    return this.api.openPopup("/m/market", undefined, close ?? undefined);
  }

  /**
   * @deprecated Use {@link openPopup}. This opens a browser popup
   * (`window.open`); iframe and dialog modals are disabled.
   */
  openModal(onClose: (() => void) | null = null) {
    return this.openPopup(onClose);
  }

  /**
   * Purchases
   */
  public purchases = {
    /**
     * Opens a popup to buy products or buy, change, or cancel subscriptions.
     * Iframe and dialog modals are disabled.
     * @returns `false` when the browser blocked the popup: `onClose` won't be
     * called.
     */
    openPopup: (
      options:
        | { productId: string }
        | { purchaseId: string }
        | { sellerId: string; group: string },
      onClose: (() => void) | null = null,
    ): boolean => {
      if ("productId" in options) {
        return this.api.openPopup(
          `/m/purchase?product=${options.productId}`,
          undefined,
          onClose ?? undefined,
        );
      }
      if ("purchaseId" in options) {
        return this.api.openPopup(
          `/m/purchase?purchase=${options.purchaseId}`,
          undefined,
          onClose ?? undefined,
        );
      }
      if ("sellerId" in options && "group" in options) {
        return this.api.openPopup(
          `/m/purchase?app=${this.appId}&seller=${encodeURIComponent(options.sellerId)}&group=${encodeURIComponent(options.group)}`,
          undefined,
          onClose ?? undefined,
        );
      }
      return false;
    },

    /** Opens the popup to buy a product: `openPopup({ productId })`. */
    make: (productId: string, onClose: (() => void) | null = null) => {
      return this.purchases.openPopup({ productId }, onClose);
    },

    /** Opens the popup to change or cancel a purchase: `openPopup({ purchaseId })`. */
    manage: (purchaseId: string, onClose: (() => void) | null = null) => {
      return this.purchases.openPopup({ purchaseId }, onClose);
    },

    /**
     * @deprecated Use {@link openPopup}. This opens a browser popup
     * (`window.open`); iframe and dialog modals are disabled.
     */
    openModal: (
      options:
        | { productId: string }
        | { purchaseId: string }
        | { sellerId: string; group: string },
      onClose: (() => void) | null = null,
    ) => {
      return this.purchases.openPopup(options, onClose);
    },

    /**
     * Lists purchases
     */
    list: async (
      query: {
        type?: PurchaseType;
      } = {},
    ) => {
      const res = await this.api.purchasesList(query);
      return res.data;
    },

    /**
     * Subscribes to the user's purchases in this app, as {@link list} gives
     * them: `onAdd` for a new one, `onChange` when one changes (e.g. it's
     * canceled or ends), `onInitial` for each one now. Docs gated by
     * `$purchases` follow by themselves in open subscriptions.
     * @returns an unsubscribe function
     */
    subscribe: async (
      listener: SubscribeListener<Purchase>,
      query: { type?: PurchaseType } = {},
    ) => {
      return this.api.purchasesSubscribe(query, listener);
    },
  };

  /**
   * Products
   */
  public products = {
    /**
     * Creates a product. Sold by the calling user, or by `sellerId`: an org
     * the user administers that is allowed to sell.
     */
    create: async (
      product: NewProduct,
      options: { sellerId?: string } = {},
    ) => {
      const res = await this.api.productsCreate(product, options.sellerId);
      return res.data;
    },

    /**
     * Updates a product's name or description. Prices cannot change.
     */
    update: async (productId: string, product: ProductUpdate) => {
      const res = await this.api.productsUpdate(productId, product);
      return res.data;
    },

    /**
     * Lists products
     */
    list: async (
      query: {
        sellerId?: string; // defaults to calling user
        group?: string; // arbitrary product group
      } = {},
    ) => {
      const res = await this.api.productsList(query);
      return res.data;
    },

    /**
     * Deletes product
     */
    delete: async (productId: string) => {
      return this.api.productsDelete(productId);
    },
  };

  /**
   * Sales of your products
   */
  public sales = {
    /**
     * Lists purchases of your products, with buyers. `sellerId`: an org you
     * administer, for its sales.
     */
    list: async (query: { group?: string; sellerId?: string } = {}) => {
      const res = await this.api.salesList(query);
      return res.data;
    },
  };

  /**
   * Whether you can sell: create products and get paid for them. If not,
   * {@link openPopup} shows what's missing.
   * `sellerId`: an org you administer, whether it can sell.
   */
  async canSell(query: { sellerId?: string } = {}) {
    const res = await this.api.marketCanSell(query);
    return res.data;
  }
}

/**
 * The market API under its old name, with the old `status()`
 * @deprecated Renamed to {@link MarketAPI}.
 */
export class MonetizationAPI extends MarketAPI {
  /**
   * Whether you may sell (create products)
   * and receive payments (payments set up).
   * `sellerId`: an org you administer, for its status.
   * @deprecated Use `bzr.market.canSell()`.
   */
  async status(query: { sellerId?: string } = {}) {
    const res = await this.api.monetizationStatus(query);
    return res.data;
  }
}

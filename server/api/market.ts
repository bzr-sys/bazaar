/**
 * Products, purchases and sales. Selling and paying go through the market
 * (`market/hooks.ts`): without one, nobody sells and there are none.
 */
import type {
  BazaarSocket,
  ApiCallback,
  ProductRecord,
} from "../types/index.ts";
// Handlers cannot use arrow functions since `this` wouldn’t point to the Socket instance
import type { ServerConfig } from "../types/config.ts";

import Joi from "joi";

import { ErrorTypes, dbErrorToApiError } from "../errors/api.ts";
import { validatePayload } from "../errors/validation.ts";
import { market, type Seller } from "../market/hooks.ts";
import {
  createBazaarHandler,
  subscribeToOwnChanges,
} from "./handler-factory.ts";
import type {
  ProductsCreatePayload,
  ProductsListPayload,
  ProductsDeletePayload,
  ProductsUpdatePayload,
  PurchasesListPayload,
  SalesListPayload,
  MarketSellerPayload,
} from "../types/payloads.ts";
import type { FilterObject } from "@bzr/bazaar-types";
import { ok, err, type Result } from "../types/result.ts";
import { publicUser } from "../utils/shown.ts";

const productsCreateSchema = Joi.object({
  product: Joi.object({
    name: Joi.string().min(3).required(),
    costInCents: Joi.number().integer().min(100).required(),
    repeatInterval: Joi.string()
      .valid("never", "day", "week", "month", "year")
      .required(),
    description: Joi.string(),
    group: Joi.string(),
  }).required(),
  ownerId: Joi.string(),
});

const productsListSchema = Joi.object({
  sellerId: Joi.string(),
  group: Joi.string(),
});

const productsDeleteSchema = Joi.object({
  productId: Joi.string().required(),
  ownerId: Joi.string(),
});

const productsUpdateSchema = Joi.object({
  productId: Joi.string().required(),
  product: Joi.object({
    name: Joi.string().min(3),
    description: Joi.string().allow(""),
  })
    .min(1)
    .required(),
  ownerId: Joi.string(),
});

const purchasesListSchema = Joi.object({
  type: Joi.string(),
});

const salesListSchema = Joi.object({
  group: Joi.string(),
  sellerId: Joi.string().allow(""),
});

const marketSellerSchema = Joi.object({
  sellerId: Joi.string().allow(""),
});

/**
 * @param config Server configuration
 */
export const productsCreate = function (config: ServerConfig) {
  const stores = config.stores;

  /**
   * Create product
   * @param payload
   * @param callback
   */
  return async function (
    this: BazaarSocket,
    payload: unknown,
    callback: ApiCallback,
  ) {
    const socket = this;

    const value = validatePayload<ProductsCreatePayload>(
      productsCreateSchema,
      payload,
      callback,
      "products:create",
    );
    if (!value) return;

    const { product, ownerId } = value;

    const myUserResult = await stores.users.account(socket.userId);
    if (!myUserResult.success) {
      callback({
        error: dbErrorToApiError(myUserResult.error, "Error looking up user"),
      });
      return;
    }
    const myUser = myUserResult.value;
    if (!myUser) {
      callback({
        error: {
          type: ErrorTypes.BadRequest,
          message: "User does not exist",
        },
      });
      return;
    }

    const sellingAsOrg =
      ownerId != null && ownerId !== "" && ownerId !== socket.userId;
    let sellerId = socket.userId;
    let sellerName = myUser.name as string;
    let productLimit = market().productLimit(myUser);

    if (!sellingAsOrg) {
      const refusal = market().sellRefusal(myUser, false);
      if (refusal !== null) {
        callback({
          error: { type: ErrorTypes.NoPermission, message: refusal },
        });
        return;
      }
    } else {
      const orgResult = await stores.orgs.getById(ownerId);
      if (!orgResult.success) {
        callback({
          error: dbErrorToApiError(
            orgResult.error,
            "Error looking up organization",
          ),
        });
        return;
      }
      const org = orgResult.value;
      if (!org) {
        callback({
          error: {
            type: ErrorTypes.BadRequest,
            message: "Organization does not exist",
          },
        });
        return;
      }
      if (!org.admins.includes(socket.userId)) {
        callback({
          error: {
            type: ErrorTypes.NoPermission,
            message: "You do not have managing rights in this organization",
          },
        });
        return;
      }
      const refusal = market().sellRefusal(org, true);
      if (refusal !== null) {
        callback({
          error: { type: ErrorTypes.NoPermission, message: refusal },
        });
        return;
      }
      sellerId = org.id;
      sellerName = org.name;
      productLimit = market().productLimit(org);
    }

    // Check limit
    const productsResult = await stores.products.of(sellerId, {
      filter: { appId: socket.appId, active: true },
    });
    if (!productsResult.success) {
      callback({
        error: dbErrorToApiError(
          productsResult.error,
          "Error listing products",
        ),
      });
      return;
    }
    if (productLimit <= productsResult.value.length) {
      callback({
        error: {
          type: ErrorTypes.LimitReached,
          message:
            config.supportEmail != null
              ? `You reached your product limit. Contact ${config.supportEmail} to increase limit. Please state your desired limit and reason.`
              : "You reached your product limit.",
          limit: {
            name: "products",
            whose: sellerId === socket.userId ? "yours" : "other",
          },
        },
      });
      return;
    }

    const appResult = await stores.apps.getById(socket.appId);
    if (!appResult.success) {
      callback({
        error: dbErrorToApiError(appResult.error, "Error looking up app"),
      });
      return;
    }
    const app = appResult.value;
    if (!app) {
      callback({
        error: {
          type: ErrorTypes.BadRequest,
          message: "App does not exist",
        },
      });
      return;
    }

    const price = await market().createPrice(
      config,
      product,
      { id: sellerId, name: sellerName },
      app,
      myUser.id,
    );
    if (!price.success) {
      callback({ error: price.error });
      return;
    }
    const { id: priceId, currency } = price.value;
    const newProduct = {
      id: priceId,
      sellerId,
      appId: app.id,
      name: product.name,
      costInCents: product.costInCents,
      currency,
      repeatInterval: product.repeatInterval,
      description: product.description,
      group: product.group,
      active: true,
    };
    const insertResult = await stores.products.insert(newProduct);
    if (!insertResult.success) {
      callback({
        error: dbErrorToApiError(insertResult.error, "Error creating product"),
      });
      return;
    }

    callback({
      data: newProduct,
    });
    return;
  };
};

// TODO productsCreateGroup to bundle products? --> seems advanced

/**
 * @param config Server configuration
 */
export const productsList = function (config: ServerConfig) {
  const stores = config.stores;

  /**
   * List products
   * @param payload
   * @param callback
   */
  return async function (
    this: BazaarSocket,
    payload: unknown,
    callback: ApiCallback,
  ) {
    const socket = this;

    const value = validatePayload<ProductsListPayload>(
      productsListSchema,
      payload,
      callback,
      "products:list",
    );
    if (!value) return;

    let { sellerId, group } = value;

    if (sellerId == null || sellerId === "") {
      sellerId = socket.userId;
    }
    const filter: FilterObject = {
      appId: socket.appId,
      active: true,
    };
    if (group != null && group !== "") {
      filter.group = group;
    }

    const getProductsResult = await stores.products.of(sellerId, {
      filter: filter,
    });
    if (!getProductsResult.success) {
      callback({
        error: dbErrorToApiError(
          getProductsResult.error,
          "Error listing products",
        ),
      });
      return;
    }
    const products = getProductsResult.value;

    const getPurchasesResult = await stores.purchases.of(socket.userId, {
      filter: { productId: { $in: products.map((p) => p.id) } },
    });
    if (!getPurchasesResult.success) {
      callback({
        error: dbErrorToApiError(
          getPurchasesResult.error,
          "Error listing purchases",
        ),
      });
      return;
    }
    const purchases = getPurchasesResult.value;

    const productsWithPurchase = [];
    for (const product of products) {
      productsWithPurchase.push({
        ...product,
        purchases: purchases.filter((p) => p.productId === product.id),
      });
    }

    callback({
      data: productsWithPurchase,
    });
    return;
  };
};

/**
 * Who the caller sells as: themselves (no `sellerId`), or an org they administer
 */
async function getSeller(
  config: ServerConfig,
  userId: string,
  sellerId: string | undefined,
): Promise<Result<Seller>> {
  const stores = config.stores;
  if (sellerId == null || sellerId === "" || sellerId === userId) {
    const userResult = await stores.users.account(userId);
    if (!userResult.success) {
      return err(dbErrorToApiError(userResult.error, "Error looking up user"));
    }
    if (!userResult.value) {
      return err({
        type: ErrorTypes.BadRequest,
        message: "User does not exist",
      });
    }
    return ok(userResult.value);
  }
  const orgResult = await stores.orgs.getById(sellerId);
  if (!orgResult.success) {
    return err(
      dbErrorToApiError(orgResult.error, "Error looking up organization"),
    );
  }
  const org = orgResult.value;
  if (!org) {
    return err({
      type: ErrorTypes.BadRequest,
      message: "Organization does not exist",
    });
  }
  if (!org.admins.includes(userId)) {
    return err({
      type: ErrorTypes.NoPermission,
      message: "You do not have managing rights in this organization",
    });
  }
  return ok(org);
}

/**
 * Seller is the user, or an org the user administers
 */
async function canManageProduct(
  config: ServerConfig,
  userId: string,
  product: ProductRecord,
): Promise<Result<boolean>> {
  if (product.sellerId === userId) return ok(true);
  const orgResult = await config.stores.orgs.getById(product.sellerId);
  if (!orgResult.success) {
    return err(
      dbErrorToApiError(orgResult.error, "Error looking up organization"),
    );
  }
  const org = orgResult.value;
  return ok(org != null && org.admins.includes(userId));
}

/**
 * @param config Server configuration
 */
export const productsUpdate = function (config: ServerConfig) {
  const stores = config.stores;

  /**
   * Update a product's name or description. Prices cannot change.
   * @param payload
   * @param callback
   */
  return async function (
    this: BazaarSocket,
    payload: unknown,
    callback: ApiCallback,
  ) {
    const socket = this;

    const value = validatePayload<ProductsUpdatePayload>(
      productsUpdateSchema,
      payload,
      callback,
      "products:update",
    );
    if (!value) return;

    const productResult = await stores.products.getById(value.productId);
    if (!productResult.success) {
      callback({
        error: dbErrorToApiError(
          productResult.error,
          "Error looking up product",
        ),
      });
      return;
    }
    const product = productResult.value;
    if (!product || !product.active || product.appId !== socket.appId) {
      callback({
        error: {
          type: ErrorTypes.BadRequest,
          message: "Product does not exist",
        },
      });
      return;
    }

    const canManage = await canManageProduct(config, socket.userId, product);
    if (!canManage.success) {
      callback({ error: canManage.error });
      return;
    }
    if (!canManage.value) {
      callback({
        error: {
          type: ErrorTypes.NoPermission,
          message: "You can only update your own products.",
        },
      });
      return;
    }

    // Stored with the seller
    const update: Partial<ProductRecord> &
      Pick<ProductRecord, "id" | "sellerId"> = {
      id: product.id,
      sellerId: product.sellerId,
    };
    if (value.product.name != null) update.name = value.product.name;
    if (value.product.description != null) {
      update.description = value.product.description;
    }
    const updateResult = await stores.products.update(update);
    if (!updateResult.success) {
      callback({
        error: dbErrorToApiError(updateResult.error, "Error updating product"),
      });
      return;
    }

    callback({
      data: { ...product, ...update },
    });
  };
};

/**
 * @param config Server configuration
 */
export const productsDelete = function (config: ServerConfig) {
  const stores = config.stores;

  /**
   * Delete product
   * @param payload
   * @param callback
   */
  return async function (
    this: BazaarSocket,
    payload: unknown,
    callback: ApiCallback,
  ) {
    const socket = this;

    const value = validatePayload<ProductsDeletePayload>(
      productsDeleteSchema,
      payload,
      callback,
      "products:delete",
    );
    if (!value) return;

    const { ownerId, productId } = value;

    const productResult = await stores.products.getById(productId);
    if (!productResult.success) {
      callback({
        error: dbErrorToApiError(
          productResult.error,
          "Error looking up product",
        ),
      });
      return;
    }
    const product = productResult.value;
    if (!product) {
      callback({
        error: {
          type: ErrorTypes.BadRequest,
          message: "Product does not exist",
        },
      });
      return;
    }

    if (
      ownerId != null &&
      ownerId !== "" &&
      ownerId !== socket.userId &&
      ownerId !== product.sellerId
    ) {
      callback({
        error: {
          type: ErrorTypes.NoPermission,
          message:
            "Deleting products with other owners is currently not supported",
        },
      });
      return;
    }

    const canManage = await canManageProduct(config, socket.userId, product);
    if (!canManage.success) {
      callback({ error: canManage.error });
      return;
    }
    if (!canManage.value) {
      callback({
        error: {
          type: ErrorTypes.BadRequest,
          message: "You can only delete your own products.",
        },
      });
      return;
    }

    const deactivated = await market().deactivatePrice(config, product);
    if (!deactivated.success) {
      callback({ error: deactivated.error });
      return;
    }
    const updateResult = await stores.products.update({
      id: product.id,
      sellerId: product.sellerId,
      active: false,
    });
    if (!updateResult.success) {
      callback({
        error: dbErrorToApiError(updateResult.error, "Error deleting product"),
      });
      return;
    }

    callback({
      message: "Deleted product successfully.",
    });
    return;
  };
};

/**
 * @param config Server configuration
 */
export const purchasesList = function (config: ServerConfig) {
  const stores = config.stores;

  /**
   * List purchases
   * @param payload
   * @param callback
   */
  return async function (
    this: BazaarSocket,
    payload: unknown,
    callback: ApiCallback,
  ) {
    const socket = this;

    const value = validatePayload<PurchasesListPayload>(
      purchasesListSchema,
      payload,
      callback,
      "purchases:list",
    );
    if (!value) return;

    const { type } = value;
    const options: {
      filter: FilterObject;
    } = {
      filter: { appId: socket.appId },
    };
    if (type != null && type !== "") {
      options.filter.type = type;
    }

    const getPurchasesResult = await stores.purchases.of(
      socket.userId,
      options,
    );
    if (!getPurchasesResult.success) {
      callback({
        error: dbErrorToApiError(
          getPurchasesResult.error,
          "Error listing purchases",
        ),
      });
      return;
    }
    const purchases = getPurchasesResult.value;

    const getProductsResult = await stores.products.getMany(
      purchases.map((p) => p.productId),
    );
    const products = getProductsResult.success
      ? getProductsResult.value.values()
      : null;
    const productMap: Record<string, ProductRecord> = {};
    for (const product of products ?? []) {
      productMap[product.id] = product;
    }
    const purchasesWithProducts = [];
    for (const purchase of purchases) {
      if (productMap[purchase.productId] != null) {
        purchasesWithProducts.push({
          ...purchase,
          product: productMap[purchase.productId],
        });
      }
    }
    callback({
      data: purchasesWithProducts,
    });
    return;
  };
};

/**
 * @param config Server configuration
 */
export const salesList = function (config: ServerConfig) {
  const stores = config.stores;

  /**
   * List purchases of the calling user's products in this app, with buyers
   * @param payload
   * @param callback
   */
  return async function (
    this: BazaarSocket,
    payload: unknown,
    callback: ApiCallback,
  ) {
    const socket = this;

    const value = validatePayload<SalesListPayload>(
      salesListSchema,
      payload,
      callback,
      "sales:list",
    );
    if (!value) return;

    const seller = await getSeller(config, socket.userId, value.sellerId);
    if (!seller.success) {
      callback({ error: seller.error });
      return;
    }

    const filter: FilterObject = { appId: socket.appId };
    if (value.group != null && value.group !== "") {
      filter.group = value.group;
    }
    const productsResult = await stores.products.of(seller.value.id, {
      filter,
    });
    if (!productsResult.success) {
      callback({
        error: dbErrorToApiError(
          productsResult.error,
          "Error listing products",
        ),
      });
      return;
    }
    const productMap: Record<string, ProductRecord> = {};
    for (const product of productsResult.value) {
      productMap[product.id] = product;
    }

    const purchasesResult = await stores.purchases.ofProducts(
      Object.keys(productMap),
    );
    if (!purchasesResult.success) {
      callback({
        error: dbErrorToApiError(
          purchasesResult.error,
          "Error listing purchases",
        ),
      });
      return;
    }
    const purchases = purchasesResult.value;

    const buyersResult = await stores.users.getMany(
      purchases.map((p) => p.buyerId),
    );
    if (!buyersResult.success) {
      callback({
        error: dbErrorToApiError(buyersResult.error, "Error listing buyers"),
      });
      return;
    }
    const buyerMap: Record<
      string,
      { id: string; name: string; handle?: string }
    > = {};
    for (const buyer of buyersResult.value.values()) {
      const { id, handle, name } = publicUser(buyer);
      buyerMap[id] = { id, name: name ?? "", handle };
    }

    callback({
      data: purchases.map((purchase) => ({
        ...purchase,
        product: productMap[purchase.productId],
        buyer: buyerMap[purchase.buyerId] ?? { id: purchase.buyerId, name: "" },
      })),
    });
  };
};

/**
 * @param config Server configuration
 */
export const monetizationStatus = function (config: ServerConfig) {
  /**
   * Whether the calling user, or an org they administer, can create products
   * and receive payments
   * @param payload
   * @param callback
   */
  return async function (
    this: BazaarSocket,
    payload: unknown,
    callback: ApiCallback,
  ) {
    const socket = this;

    const value = validatePayload<MarketSellerPayload>(
      marketSellerSchema,
      payload ?? {},
      callback,
      "monetization:status",
    );
    if (!value) return;

    const seller = await getSeller(config, socket.userId, value.sellerId);
    if (!seller.success) {
      callback({ error: seller.error });
      return;
    }
    callback({ data: market().status(seller.value) });
  };
};

/**
 * @param config Server configuration
 */
export const marketCanSell = function (config: ServerConfig) {
  /**
   * Whether the calling user, or an org they administer, can sell: create
   * products and get paid for them
   * @param payload
   * @param callback
   */
  return async function (
    this: BazaarSocket,
    payload: unknown,
    callback: ApiCallback,
  ) {
    const socket = this;

    const value = validatePayload<MarketSellerPayload>(
      marketSellerSchema,
      payload ?? {},
      callback,
      "market:canSell",
    );
    if (!value) return;

    const seller = await getSeller(config, socket.userId, value.sellerId);
    if (!seller.success) {
      callback({ error: seller.error });
      return;
    }
    const status = market().status(seller.value);
    callback({ data: status.canMonetize && status.paymentsEnabled });
  };
};

/** `{ resync: true }` whenever the caller's purchases changed */
export const purchasesSubscribe = createBazaarHandler<Record<string, never>>(
  { schema: Joi.object({}), event: "purchases:subscribe" },
  async ({ socket, config, callback }) => {
    subscribeToOwnChanges(config, socket, "purchases", callback);
  },
);

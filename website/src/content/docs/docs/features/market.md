---
title: Market
---

:::caution[Beta]
The market API may still change.
:::

Sell products in your app: one-time purchases or subscriptions. Payments, checkout, and subscription management run on Bazaar, so your app needs no payment backend.

The API is `bzr.market`. It used to be `bzr.monetization`, which still works.

To sell, the seller needs a plan that allows selling (Creator for users, Business for orgs) and a payout account. Payout accounts are for sellers based in the US (accounts in the US region) or in the EU, the UK, Switzerland, Norway, Liechtenstein or Gibraltar (accounts in the EU region); the seller picks the country once, when setting it up. Set both up under **Market** in the [dashboard](https://cloud.bzr.dev/market), or open the same page in a popup:

```js
bzr.market.openPopup();
bzr.market.openPopup({}, () => {
  // popup closed: check again
});
```

`openPopup(onClose)` still works but is deprecated.

Every popup here (`openPopup`, `purchases.openPopup`, `make`, `manage`) returns `false` when the browser blocked it; `onClose` is not called then. Open them from a click: browsers block popups opened otherwise.

Check whether the logged-in user can sell (plan and payout account both set up), and if not, open the setup:

```js
if (!(await bzr.market.canSell())) bzr.market.openPopup();
```

For an org you administer, pass `{ sellerId: "example-org-id" }`. `bzr.monetization.status()`, which answered the two parts separately, is deprecated.

## Fees and Tax

Bazaar charges the buyer and collects and pays the VAT or sales tax due in their country, so prices include it. Of the rest, Bazaar keeps 10% + $0.30 (US) or €0.30 (EU), the app's owner gets the app's fee (set in the dashboard, at most 5%), and the seller the remainder. A $10.00 sale to a buyer in Germany (19% VAT) in an app with a 5% fee: $1.60 VAT, $1.14 to Bazaar, $0.42 to the app, $6.84 to the seller.

Each payment's shares are held for 90 days, then transferred to the payout account once what's due to a seller or app owner reaches $25 (US) or €25 (EU). Sellers and app owners see each month's payments, tax, fees and their share under **Market** in the dashboard.

## Products

### Create a Product

```js
import { ProductRepeatInterval } from "@bzr/bazaar";

const product = await bzr.market.products.create({
  name: "All posts",
  description: "Read every post",
  costInCents: 1000,
  repeatInterval: ProductRepeatInterval.MONTH,
  group: "membership",
});
```

- `name`: at least 3 characters.
- `costInCents`: at least `100`, in cents of the product's `currency`: the currency of the seller's region, US dollars in the US region, euros in the EU region. It's what the buyer pays, VAT or sales tax included.
- `repeatInterval`: `NEVER` for a one-time purchase, or `DAY`, `WEEK`, `MONTH`, `YEAR` for a subscription.
- `group`: optional. A subscriber can switch between subscriptions in the same group, e.g. tiers.

To sell as an org you administer, pass its ID:

```js
await bzr.market.products.create(product, { sellerId: "example-org-id" });
```

A seller has at most 5 products per app. More fail with `ErrorTypes.LimitReached`; ask support@bzr.dev to raise it.

### List, Update, and Delete Products

```js
// Your products
const products = await bzr.market.products.list();
// Another seller's products, optionally by group
const tiers = await bzr.market.products.list({
  sellerId: "seller-id",
  group: "membership",
});

// Only name and description can change, not the price
await bzr.market.products.update(product.id, { name: "Fan" });

await bzr.market.products.delete(product.id);
```

Each listed product comes with the logged-in user's purchases of it (`purchases`). Deleting a product stops new sales; existing subscriptions go on until they're canceled.

## Purchases

Open a popup where the user buys a product:

```js
bzr.market.purchases.openPopup({ productId: product.id }, () => {
  // popup closed: refresh purchases
});
```

Let the user pick a product from a seller's group, or change or cancel an existing purchase:

```js
bzr.market.purchases.openPopup({
  sellerId: "seller-id",
  group: "membership",
});
bzr.market.purchases.openPopup({ purchaseId: "example-purchase-id" });
```

`purchases.make(productId, onClose)` and `purchases.manage(purchaseId, onClose)` are short for the `productId` and `purchaseId` forms.

List the logged-in user's purchases in this app:

```js
import { PurchaseType } from "@bzr/bazaar";

const purchases = await bzr.market.purchases.list();
const subscriptions = await bzr.market.purchases.list({
  type: PurchaseType.SUBSCRIPTION,
});
```

A purchase has a `status`, e.g. `active`, `trialing`, `past_due`, `canceled`, or `refunded`. Subscriptions also have `nextInvoice` and `canceled`.

Subscribe to the user's purchases to hear of them as they happen, e.g. when the purchase popup went through, or a subscription was canceled in another tab. The listener is a [subscribe listener](/docs/features/collections/#subscribe-listener) over what `list` answers (optionally `{ type }` as its second argument):

```js
const unsubscribe = await bzr.market.purchases.subscribe({
  onInitial: (purchase) => show(purchase),
  onAdd: (purchase) => show(purchase),
  onChange: (_old, purchase) => show(purchase),
});
```

## Sales

List purchases of your products, with buyers:

```js
const sales = await bzr.market.sales.list({ group: "membership" });
// An org's sales
const orgSales = await bzr.market.sales.list({
  sellerId: "example-org-id",
});
```

## Paid Content

Use the reserved value `"$purchases"` in a permission filter to give buyers access to data. It resolves to the IDs of the products the user has an `active` or `trialing` purchase of in this app:

```js
import { GranteeType, PermissionType } from "@bzr/bazaar";

// Each post lists the product IDs that unlock it, e.g. { tiers: ["product-id"] }
await bzr.permissions.create({
  collectionName: "posts",
  granteeType: GranteeType.ANY,
  types: [PermissionType.READ],
  filter: { tiers: { $containsAny: "$purchases" } },
});
```

Buyers then read the seller's collection through a [context](/docs/advanced/contexts):

```js
const seller = await bzr.createContext({ ownerId: "seller-id" });
const posts = await seller.collection("posts").getAll();
```

Access ends when the purchase is no longer `active` or `trialing`, e.g. once a canceled subscription runs out, or after a refund. Open subscriptions follow purchases: after a purchase, the docs it unlocks arrive through `onAdd`, and once access ends they leave through `onDelete`. No need to reload or subscribe again.

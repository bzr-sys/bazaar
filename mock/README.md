# Bazaar mock server

Use this server to test your Bazaar app locally. Everything the SDK does works here, payments too: anyone can sell, and buying takes no payment.

```bash
npm install --save-dev @bzr/bazaar-mock
npx bazaar-mock
```

With the CLI ([`@bzr/bazaar-cli`](https://www.npmjs.com/package/@bzr/bazaar-cli)) installed, `bzr mock` does the same.

This launches a mock Bazaar server on port 3377, with an app with ID "test" that is expected to run on `http://localhost:8080`. Data is in memory, gone on restart. Log in with any email, no code.

```bash
npx bazaar-mock [options]
  -i app ID. Default 'test'.
  -u app URL. Default 'http://localhost:8080'.
  -r redirect URI. Can be given several times. Default: the app URL.
  -n app name. Default 'Test App'.
  -o the app owner's email. Log in with it to manage the app. Default 'owner@example.com'.
  -p port. Default 3377.
  -c config file: users and orgs with their limits, products, purchases.
  -h show this help
```

## Payments

- Anyone can create products (`market.canSell()` answers `true`).
- The purchase popup (`purchases.openPopup`) shows Buy, Switch and Cancel buttons. Buying stores the purchase at once, as a paid checkout would, so `$purchases` rules, `purchases.list()` and `sales.list()` see it.
- The same rules as Bazaar: you can't buy your own product, nor a second subscription in a group (switch instead).

## Config file

Test limits, orgs and purchases without clicking through anything: `npx bazaar-mock -c bazaar.mock.json`.

```json
{
  "users": {
    "free@example.com": { "storageBytes": 1000000, "email": false },
    "busy@example.com": { "apiCallsPerMonth": 100 },
    "paid@example.com": { "handle": "paid", "name": "Paid Person" },
    "carol@example.com": {},
    "dave@example.com": {}
  },
  "orgs": {
    "acme": {
      "name": "Acme",
      "admins": ["carol@example.com"],
      "members": ["dave@example.com"],
      "storageBytes": 5000000
    }
  },
  "products": [
    {
      "id": "basic",
      "name": "Basic",
      "costInCents": 500,
      "repeatInterval": "month",
      "group": "plan"
    },
    {
      "id": "pro",
      "name": "Pro",
      "costInCents": 1500,
      "repeatInterval": "month",
      "group": "plan"
    }
  ],
  "purchases": [{ "user": "paid@example.com", "product": "pro" }]
}
```

- **`users`**: made at start, keyed by email. `handle` (default: from the email) and `name` are optional. Limits, each optional:
  - `storageBytes`: writes to the user's DBs and files, and to the DBs of apps they own, fail with `NoSpace` past it. The mock counts the bytes written since it started; deleting doesn't give them back.
  - `apiCallsPerMonth`: calls past it are refused ("You reached your monthly API call limit").
  - `email: false`: the email API refuses them.

  Users not in the file, and limits left out, have no limit.

- **`orgs`**: made at start, keyed by handle. `admins` (at least one) and `members` are emails in `users`; `name` defaults to the handle. `storageBytes` limits the org's own DBs and files, as for users. `orgs.list()` shows the org to its admins and members. As on Bazaar, the org's DBs give nobody access until granted, admins neither: an admin grants with `permissions.create` (e.g. `granteeType: "admins"`, or `"org"` with the org's ID for all members).

- **`products`**: sold in the app. `seller` (an email in `users`) defaults to the app owner. `repeatInterval`: `never`, `day`, `week`, `month` or `year`.
- **`purchases`**: bought at start. `canceled: true` for a canceled subscription.

## License

See `LICENSE`.

# bzr: Bazaar mock server and CLI

`bzr` starts a mock Bazaar for local tests, and talks to a real Bazaar from the terminal (see [CLI](#cli)).

Use the mock to test your Bazaar app locally. Everything the SDK does works here, payments too: anyone can sell, and buying takes no payment.

```bash
npm install --save-dev @bzr/bazaar-mock
npx bzr
```

This launches a mock Bazaar server on port 3377, with an app with ID "test" that is expected to run on `http://localhost:8080`. Data is in memory, gone on restart. Log in with any email, no code.

```bash
npx bzr [mock] [options]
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

Test limits, orgs and purchases without clicking through anything: `npx bzr -c bazaar.mock.json`.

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

## CLI

Manage your apps on a real Bazaar server: log in once in the browser, then create an app and add the address you publish it at as a redirect URI.

```bash
npx bzr login --server https://your-bazaar.example   # opens the browser to connect
npx bzr whoami
npx bzr apps create --name "Retreat RSVP" --url https://rsvp.example
npx bzr apps update <id> --add-redirect-uri https://rsvp.example/
npx bzr apps list
npx bzr logout
npx bzr help                                          # every command
```

- `login` opens the dashboard's consent page; allow it, and the CLI gets its own access, limited to reading and managing your apps. It can't see your apps' data or change your account. End it under Account → Connected tools, or with `bzr logout`.
- The server comes from `--server`, else `BAZAAR_URL`, else the one you're logged in to. Tokens are kept per server in `~/.config/bazaar/credentials.json` (only you can read it) and refreshed on their own; after 90 days, log in again. When another server answers the login (its `iss`, e.g. where your account lives), the CLI swaps the code and calls there, still under the server you named.
- Output is JSON when it isn't a terminal, or with `--json`. Exit codes: 0 done, 1 failed, 2 wrong usage, 4 not logged in.

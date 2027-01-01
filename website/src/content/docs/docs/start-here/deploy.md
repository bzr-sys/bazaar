---
title: Deploy
---

Bazaar hosts your app's built files at its own address. Every app gets one when you create it, `{slug}.<sites domain>`, and that address is also its URL and login redirect URI. You deploy with the `bzr` command line.

## Create the app and deploy

```bash
npm i -D @bzr/bazaar-cli
npx bzr login                              # connect the CLI to your account in the browser
npx bzr apps create --name "Todo"          # prints the app's ID and address
npm run build
npx bzr apps deploy <app id> dist          # serves dist/ at the app's address
```

`deploy` uploads the folder and serves it at once. Hidden files (`.git`, `.env`) stay behind. Unknown paths serve `index.html`, as most apps are single-page apps with their own routes; `npx bzr apps update <app id> --no-spa` gives real 404s and your `404.html` instead.

`npx bzr apps update <app id> --slug todo` picks a shorter address. The old one is freed at once, and the app's URL and redirect URIs move along.

## One build for dev and prod

Make two apps, e.g. "Todo (dev)" and "Todo", and deploy the same `dist/` to each. Leave `appId` out of your code and put this in `index.html`, with the mock's app ID for local development:

```html
<meta name="bazaar-app-id" content="test" />
```

```js
const bzr = new BazaarApp({ loginRedirectUri: location.origin });
```

`bzr apps deploy` fills in the ID of the app it deploys to, in every `.html` file, and the SDK reads it. `appId` passed in code wins. `<meta name="bazaar-server">` sets the server the same way; `deploy` leaves it as built. With `@bzr/vite` both tags are written for you.

## Preview before going live

```bash
npx bzr apps deploy <app id> dist --preview
```

uploads without serving it and prints its preview address, `{preview}--{slug}.<sites domain>`. Logins work there as on the app's address. Search engines are asked not to index it. When it looks right, serve it:

```bash
npx bzr apps rollback <app id> <deploy id>
```

## Roll back

`npx bzr apps get <app id>` lists the kept deploys, newest last. `npx bzr apps rollback <app id> <deploy id>` serves an earlier one again; the app's page on your dashboard has a Roll back button too. A few deploys are kept; older ones are deleted. `npx bzr apps unpublish <app id> --yes` deletes every deploy and keeps the address.

## Caching

Files are cached for a minute, so a new deploy shows within a minute. Build output named by its content's hash, such as Vite's `assets/`, never changes: mark its folder and browsers keep it a year.

```bash
npx bzr apps deploy <app id> dist --immutable assets/
```

`@bzr/vite` marks `assets/` for you (in `dist/.bazaar/site.json`). Under a marked folder a missing file is a 404, never `index.html`, and files of the previous kept deploys stay available, so a tab opened before the deploy still loads its code.

## Other hosts

Any static host works: build with your app ID in `VITE_APP_ID` (or the meta tag above), and add the host's address as the app's URL and redirect URI on your dashboard. A single-page app with its own routes needs the host to serve `index.html` for unknown paths.

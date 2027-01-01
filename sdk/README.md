[![NPM Version](https://img.shields.io/npm/v/@bzr/bazaar.svg?style=flat)](https://www.npmjs.com/package/@bzr/bazaar)
[![NPM License](https://img.shields.io/npm/l/@bzr/bazaar.svg?style=flat)](https://github.com/bzr-sys/bazaar/blob/main/sdk/LICENSE)

# The Bazaar JavaScript SDK

A JavaScript SDK client for building SPAs (Single Page Apps) with Bazaar.

## Using via NPM

Install with NPM:

```bash
npm i @bzr/bazaar
```

Import the package:

```js
import { BazaarApp } from "@bzr/bazaar";

const bzr = new BazaarApp({ appId: "your-app-id" });

bzr.auth.onChange(({ status, user }) => {
  // "loggedOut", "loggingIn" or "loggedIn", with the user
});
```

`loginRedirectUri` defaults to the page's origin. It's also an ES module for `require()` in Node 22.12+.

## Load from a CDN

```html
<script src="https://unpkg.com/@bzr/bazaar"></script>
```

The script defines a global `BazaarApp`, and `Bazaar` with everything else the package exports, e.g. `Bazaar.GranteeType` or `Bazaar.isLimitError`.

## Environments

The option `bazaarUri` will default to `https://cloud.bzr.dev` unless `NODE_ENV=development`. In a dev environment, it defaults to `http://localhost:3377`, the location of the mock Bazaar server (`npx @bzr/bazaar-cli mock`, [`@bzr/bazaar-cli`](https://www.npmjs.com/package/@bzr/bazaar-cli)).

## Rendering on a Server

Importing the SDK and creating a `BazaarApp` on a server (SSR in Next.js, Astro, SvelteKit) touches no `window`, `localStorage` or `location`: there `bzr.auth.status` is `loggedOut`, nothing connects, and `login` throws. Log in and read data in the browser.

## Next.js Caveats

### Module Resolution Warnings

`bufferutil` and `utf-8-validate` cause module resolution warnings when building a Next.js app that uses the SDK. The warnings don't cause build errors but are very noisy and confusing. The warnings occur because `socket.io-client` is dependent on `engine.io-client`, which is dependent on `ws`, which has optional `bufferutil` and `utf-8-validate` peer dependencies. Something to do with the Next.js Webpack build triggers the warnings.

I attempted many other solutions, including adding a `browser` field to the SDK `package.json` file to ignore the offending packages and modifying `rollup.config.js` (ignoring the packages with the Rollup `commonjs` plugin, the `replace` plugin, and creating shims with the `plugin-alias` plugin.)

The warnings could resolved at the level of the app consuming the SDK with the following:

```js
// next.config.js
const nextConfig = {
  webpack: (config) => {
    config.resolve.alias = {
      ...config.resolve.alias,
      bufferutil: false,
      "utf-8-validate": false,
    };
    return config;
  },
};
```

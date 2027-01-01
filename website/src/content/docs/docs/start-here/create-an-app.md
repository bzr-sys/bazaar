---
title: Create an App
---

The quickest start: a working app to change.

```bash
npm create @bzr/app my-app
cd my-app
npm install
npm run dev
```

`npm run dev` starts the [mock](/docs/start-here/local-development) Bazaar on your machine (port 3377) and the app at http://localhost:8080. Log in with any email.

## What you get

A notes app in Vue 3 and Vite:

- [Login](/docs/features/auth) with Bazaar.
- A `notes` [collection](/docs/features/collections) in each user's own database, live.
- Sharing: a user picks someone in Bazaar's [contacts popup](/docs/features/social) and grants them read access with a [permission](/docs/features/permissions). Notes shared with you show up below your own.
- [Push notifications](/docs/features/notifications): a "Notify me" button; a share notifies the person it's shared with.
- Installable, with [`@bzr/vite`](https://github.com/bzr-sys/bazaar/tree/main/vite): a manifest, icons made from `icon.svg`, a service worker that starts the app offline and shows pushes, and an "A new version is ready" banner that reloads only when the user clicks Update.

## Deploy

Bazaar serves the app at the app's own address. Once:

```bash
npx bzr login
npm run setup
```

`setup` creates two apps on your account, dev and prod, and writes their IDs to `bazaar.json`. Then:

```bash
npm run deploy           # build, serve at the prod app's address
npm run deploy:dev       # the dev app's
npm run deploy:preview   # prod at a preview address; the live one stays
```

Each deploy builds with its app's ID (`VITE_BAZAAR_APP_ID`), which `@bzr/vite` writes into `<meta name="bazaar-app-id">`. Another Bazaar server than the default: set `VITE_BAZAAR_SERVER` in `.env.production`.

## Your own app

- Rename things in `vite.config.ts` (`name`, colors) and replace `icon.svg`.
- `src/bazaar.ts` sets up the SDK. The components show one feature each.
- An app of your own without the template: add `@bzr/vite` to its Vite config, see its README.

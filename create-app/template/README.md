# Bazaar App

A [Bazaar](https://bzr.dev) app: Vue 3, Vite, and `@bzr/vite`, which makes it installable (manifest, icons from `icon.svg`, a service worker that starts it offline, shows push notifications and asks before updating).

## Develop

```bash
npm install
npm run dev
```

Opens the app at http://localhost:8080 against the mock Bazaar on your machine (http://localhost:3377, app ID `test`, set in `.env.development`). Other ports: `PORT=5180 MOCK_PORT=3380 npm run dev`.

## Deploy

Bazaar hosts the app at its own address. Once, on your Bazaar account:

```bash
npx bzr login
npm run setup      # a dev and a prod app; their IDs go in bazaar.json
```

Then:

```bash
npm run deploy           # build and serve at the prod app's address
npm run deploy:dev       # the same build at the dev app's
npm run deploy:preview   # prod, at a preview address first; serve it with npx bzr apps rollback <id> <deploy id>
```

## What's where

- `src/bazaar.ts`: the SDK. The app ID and server come from `<meta>` tags `@bzr/vite` writes into `index.html`.
- `src/components/LoginScreen.vue`: login with Bazaar.
- `src/components/NotesList.vue`: a `notes` collection in each user's own database, shared read-only with someone they pick, and the notes others shared with them.
- `src/components/PushToggle.vue`: push notifications on this device.
- `src/main.ts`: registers the service worker; a new version shows an Update banner.

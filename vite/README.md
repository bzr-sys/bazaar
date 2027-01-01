# @bzr/vite

Vite plugin for [Bazaar](https://bzr.dev) apps: makes the app installable and fills in its Bazaar settings.

```bash
npm install -D @bzr/vite
```

```ts
// vite.config.ts
import { bazaar } from "@bzr/vite";

export default defineConfig({
  plugins: [bazaar({ name: "Notes", icon: "icon.svg", themeColor: "#1f6f5c" })],
});
```

```ts
// main.ts
import { registerSW } from "virtual:bzr-pwa";

registerSW({ onUpdate: (update) => showBanner(update) }); // update() reloads with the new version
```

For the types, add `"@bzr/vite/client"` to `compilerOptions.types` in `tsconfig.json`.

## What it does

- **Manifest**: `manifest.webmanifest` with the name, colors, `display: standalone`, and `start_url` and `scope` at Vite's `base`.
- **Icons** from one SVG, or a PNG of at least 512×512: 192 and 512, a maskable 512 and the 180 Apple touch icon (both padded on `backgroundColor`), the favicon. Linked from `index.html`.
- **Service worker** `sw.js`:
  - precaches the build (the app shell), so the app starts offline;
  - a page that isn't cached and can't load offline shows `offline.html`;
  - shows [push notifications](https://bzr.dev/docs/features/notifications) and opens their `path` on a click;
  - a new build waits until `update()`: `onUpdate` gets called once one is ready.
  - Files in `public/` aren't precached. In dev there's no worker.
- **Meta tags**: `<meta name="bazaar-app-id">` from `VITE_BAZAAR_APP_ID` (empty when unset: `bzr apps deploy` fills it in) and `<meta name="bazaar-server">` from `VITE_BAZAAR_SERVER`. Read them with the SDK.
- **`.bazaar/site.json`**: tells `bzr apps deploy` that `assets/` holds hashed files, which are served with a long cache. When `public/assets/` exists, it doesn't (those names aren't hashed).

## Options

| Option            | Default            | What                                                              |
| ----------------- | ------------------ | ----------------------------------------------------------------- |
| `name`            | (required)         | The app's name                                                    |
| `shortName`       | `name`             | Under the icon on a home screen                                   |
| `description`     |                    | In the manifest                                                   |
| `icon`            | (required)         | SVG or PNG (≥ 512×512), from the project root                     |
| `themeColor`      | `#ffffff`          | Browser UI color                                                  |
| `backgroundColor` | `themeColor`       | Splash screen, padding of the maskable and Apple icons            |
| `offline`         | built-in page      | Your own offline page, from the project root                      |
| `spa`             | `true`             | Offline, any page gets the cached `index.html` (client routing)   |

License: Apache 2.0.

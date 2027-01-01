import { createHash } from "node:crypto";
import { existsSync } from "node:fs";
import { readFile } from "node:fs/promises";
import { resolve } from "node:path";
import type { HtmlTagDescriptor, Plugin, ResolvedConfig } from "vite";
import { makeIcons } from "./icons.js";
import { offlinePage } from "./offline.js";
import { serviceWorker } from "./sw.js";

export interface BazaarPluginOptions {
  /** The app's name: the manifest's, the offline page's, a push's fallback title */
  name: string;
  /** Under the icon on a home screen. Default `name` */
  shortName?: string;
  description?: string;
  /** One source image, relative to the project root: SVG, or a square PNG of at least 512×512 */
  icon: string;
  /** The browser's and the installed app's bar. Default `#ffffff` */
  themeColor?: string;
  /** The splash screen's and the maskable icons' background. Default `themeColor` */
  backgroundColor?: string;
  /** Your own offline page (HTML), relative to the project root. Default a plain one */
  offline?: string;
  /**
   * Unknown paths are the app's routes: an installed app opens them from the
   * cached `index.html`. Default true; false for a site of several pages
   */
  spa?: boolean;
}

const VIRTUAL = "virtual:bzr-pwa";
const RESOLVED = "\0" + VIRTUAL;

/**
 * Makes a Vite app an installable Bazaar PWA: manifest, icons from one
 * source, a service worker (app shell, offline page, push notifications,
 * update prompt through `virtual:bzr-pwa`), the app ID and server as
 * `<meta>` tags from `VITE_BAZAAR_APP_ID` and `VITE_BAZAAR_SERVER` (which
 * `bzr apps deploy` fills in per app), and `.bazaar/site.json` so the
 * deploy caches hashed assets for a year
 */
export function bazaar(options: BazaarPluginOptions): Plugin[] {
  let config: ResolvedConfig;
  const theme = options.themeColor ?? "#ffffff";
  const background = options.backgroundColor ?? theme;
  let icons: ReturnType<typeof makeIcons> | undefined;
  const iconsOnce = () =>
    (icons ??= makeIcons(resolve(config.root, options.icon), background));

  const manifest = async () =>
    JSON.stringify(
      {
        id: config.base,
        name: options.name,
        short_name: options.shortName ?? options.name,
        ...(options.description != null
          ? { description: options.description }
          : {}),
        start_url: config.base,
        scope: config.base,
        display: "standalone",
        theme_color: theme,
        background_color: background,
        icons: (await iconsOnce()).manifest.map((i) => ({
          ...i,
          src: config.base + i.src,
        })),
      },
      null,
      2,
    );
  const offline = async () =>
    options.offline != null
      ? await readFile(resolve(config.root, options.offline), "utf8")
      : offlinePage(options.name, config.base, theme, background);

  const main: Plugin = {
    name: "bzr-vite",

    configResolved(resolved) {
      config = resolved;
    },

    resolveId(id) {
      return id === VIRTUAL ? RESOLVED : undefined;
    },

    load(id) {
      if (id !== RESOLVED) return undefined;
      // No service worker in dev: the dev server has none to serve
      const dev = config.command === "serve";
      return `const SW = ${JSON.stringify(config.base + "sw.js")};
const SCOPE = ${JSON.stringify(config.base)};
export async function registerSW({ onUpdate } = {}) {
  if (${JSON.stringify(dev)} || !("serviceWorker" in navigator)) return undefined;
  const reg = await navigator.serviceWorker.register(SW, { scope: SCOPE });
  const waiting = (worker) => {
    // The first install has nothing to replace
    if (!navigator.serviceWorker.controller || onUpdate == null) return;
    onUpdate(() => {
      navigator.serviceWorker.addEventListener("controllerchange", () => location.reload(), { once: true });
      worker.postMessage({ type: "SKIP_WAITING" });
    });
  };
  if (reg.waiting) waiting(reg.waiting);
  reg.addEventListener("updatefound", () => {
    const worker = reg.installing;
    worker?.addEventListener("statechange", () => {
      if (worker.state === "installed") waiting(worker);
    });
  });
  // An app left open looks for a new version when it's shown again
  document.addEventListener("visibilitychange", () => {
    if (document.visibilityState === "visible") void reg.update();
  });
  return reg;
}
`;
    },

    async transformIndexHtml(html) {
      const base = config.base;
      const { favicon } = await iconsOnce();
      const tags: HtmlTagDescriptor[] = [
        {
          tag: "link",
          attrs: { rel: "manifest", href: `${base}manifest.webmanifest` },
        },
        { tag: "meta", attrs: { name: "theme-color", content: theme } },
        {
          tag: "link",
          attrs: {
            rel: "icon",
            href: base + favicon,
            type: favicon.endsWith(".svg") ? "image/svg+xml" : "image/png",
          },
        },
        {
          tag: "link",
          attrs: {
            rel: "apple-touch-icon",
            href: `${base}apple-touch-icon.png`,
          },
        },
      ];
      const env = config.env as Record<string, string | undefined>;
      // `bzr apps deploy` fills in the ID of the app it deploys to
      if (!/name=["']bazaar-app-id["']/.test(html)) {
        tags.push({
          tag: "meta",
          attrs: {
            name: "bazaar-app-id",
            content: env.VITE_BAZAAR_APP_ID ?? "",
          },
        });
      }
      const server = env.VITE_BAZAAR_SERVER;
      if (
        server != null &&
        server !== "" &&
        !/name=["']bazaar-server["']/.test(html)
      ) {
        tags.push({
          tag: "meta",
          attrs: { name: "bazaar-server", content: server },
        });
      }
      return tags.map((t) => ({ ...t, injectTo: "head" as const }));
    },

    configureServer(server) {
      // The manifest and icons in dev too, so the page's links work
      server.middlewares.use((req, res, next) => {
        const path = (req.url ?? "").split("?")[0] ?? "";
        if (!path.startsWith(config.base)) return next();
        const name = path.slice(config.base.length);
        void (async () => {
          if (name === "manifest.webmanifest") {
            res.setHeader("Content-Type", "application/manifest+json");
            res.end(await manifest());
            return;
          }
          const icon = (await iconsOnce()).files.find(
            (f) => f.fileName === name,
          );
          if (icon == null) return next();
          res.setHeader(
            "Content-Type",
            name.endsWith(".svg") ? "image/svg+xml" : "image/png",
          );
          res.end(icon.source);
        })().catch(next);
      });
    },
  };

  // After Vite's own: the bundle has index.html by then
  const build: Plugin = {
    name: "bzr-vite:build",
    apply: "build",
    enforce: "post",

    async generateBundle(_output, bundle) {
      // What this plugin adds: not in `bundle` yet
      const emitted = new Map<string, string | Uint8Array>();
      const emit = (fileName: string, source: string | Uint8Array) => {
        emitted.set(fileName, source);
        this.emitFile({ type: "asset", fileName, source });
      };
      for (const icon of (await iconsOnce()).files) {
        emit(icon.fileName, icon.source);
      }
      emit("manifest.webmanifest", await manifest());
      emit("offline.html", await offline());

      // Vite names everything in assetsDir by its content's hash, unless
      // public/ has a folder of that name too
      const assets = config.build.assetsDir.replace(/^\/+|\/+$/g, "");
      const publicAssets =
        config.publicDir !== "" &&
        existsSync(resolve(config.publicDir, assets));
      if (publicAssets) {
        this.warn(
          `public/${assets} isn't hashed: ${assets}/ isn't marked immutable, so browsers cache it only a minute`,
        );
      }
      emit(
        ".bazaar/site.json",
        JSON.stringify(
          assets === "" || publicAssets ? {} : { immutable: [`${assets}/`] },
        ) + "\n",
      );

      // The app shell: every file of the build (public/ files aren't in it)
      const sources = new Map<string, string | Uint8Array>(emitted);
      for (const [name, out] of Object.entries(bundle)) {
        sources.set(name, out.type === "chunk" ? out.code : out.source);
      }
      const precache = [...sources.keys()]
        .filter((f) => !f.startsWith(".bazaar/") && !f.endsWith(".map"))
        .sort();
      const hash = createHash("sha256");
      for (const f of precache) {
        hash.update(f);
        hash.update(sources.get(f)!);
      }
      emit(
        "sw.js",
        serviceWorker({
          base: config.base,
          cache: `bzr-precache-${hash.digest("hex").slice(0, 12)}`,
          precache,
          spa: options.spa !== false,
          name: options.name,
          icon: "icon-192.png",
        }),
      );
    },
  };

  return [main, build];
}

export default bazaar;

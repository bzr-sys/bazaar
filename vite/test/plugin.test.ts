import {
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import sharp from "sharp";
import { build } from "vite";
import { afterEach, describe, expect, it } from "vitest";
import { bazaar, type BazaarPluginOptions } from "../src/index.js";

const ICON = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 64 64"><rect width="64" height="64" rx="12" fill="#2a6"/></svg>`;

const dirs: string[] = [];
afterEach(() => {
  for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true });
  delete process.env.VITE_BAZAAR_APP_ID;
  delete process.env.VITE_BAZAAR_SERVER;
});

/** A small app built with the plugin: its dist folder */
async function built(
  options: Partial<BazaarPluginOptions> = {},
  { base = "/", publicAssets = false, html = "", root = "" } = {},
): Promise<string> {
  if (root === "") {
    root = mkdtempSync(join(tmpdir(), "bzr-vite-"));
    dirs.push(root);
  }
  mkdirSync(join(root, "src"), { recursive: true });
  mkdirSync(join(root, "public"), { recursive: true });
  writeFileSync(join(root, "icon.svg"), ICON);
  writeFileSync(join(root, "public", "robots.txt"), "");
  if (publicAssets) {
    mkdirSync(join(root, "public", "assets"));
    writeFileSync(join(root, "public", "assets", "logo.txt"), "");
  }
  writeFileSync(
    join(root, "index.html"),
    `<!doctype html><html><head><title>T</title>${html}</head><body><script type="module" src="/src/main.js"></script></body></html>`,
  );
  writeFileSync(
    join(root, "src", "main.js"),
    `import { registerSW } from "virtual:bzr-pwa";
registerSW({ onUpdate: (apply) => apply() });
document.body.onclick = () => import("./later.js");`,
  );
  writeFileSync(join(root, "src", "later.js"), `export const later = 1;`);
  await build({
    root,
    base,
    logLevel: "silent",
    configFile: false,
    plugins: [bazaar({ name: "Notes", icon: "icon.svg", ...options })],
  });
  return join(root, "dist");
}

const read = (dist: string, file: string) =>
  readFileSync(join(dist, file), "utf8");

describe("@bzr/vite", () => {
  it("writes the manifest, links it, and the icons from one SVG", async () => {
    const dist = await built({
      themeColor: "#123456",
      backgroundColor: "#fafafa",
      description: "Notes that live in your account",
    });
    const manifest = JSON.parse(read(dist, "manifest.webmanifest")) as Record<
      string,
      unknown
    >;
    expect(manifest).toEqual({
      id: "/",
      name: "Notes",
      short_name: "Notes",
      description: "Notes that live in your account",
      start_url: "/",
      scope: "/",
      display: "standalone",
      theme_color: "#123456",
      background_color: "#fafafa",
      icons: [
        {
          src: "/icon-192.png",
          sizes: "192x192",
          type: "image/png",
          purpose: "any",
        },
        {
          src: "/icon-512.png",
          sizes: "512x512",
          type: "image/png",
          purpose: "any",
        },
        {
          src: "/icon-maskable-512.png",
          sizes: "512x512",
          type: "image/png",
          purpose: "maskable",
        },
      ],
    });
    for (const [file, size] of [
      ["icon-192.png", 192],
      ["icon-512.png", 512],
      ["icon-maskable-512.png", 512],
      ["apple-touch-icon.png", 180],
    ] as const) {
      const meta = await sharp(join(dist, file)).metadata();
      expect([file, meta.format, meta.width, meta.height]).toEqual([
        file,
        "png",
        size,
        size,
      ]);
    }
    // Maskable: the icon in the safe zone on the background
    const corner = await sharp(join(dist, "icon-maskable-512.png"))
      .extract({ left: 0, top: 0, width: 1, height: 1 })
      .raw()
      .toBuffer();
    expect([...corner]).toEqual([0xfa, 0xfa, 0xfa, 255]);
    expect(read(dist, "icon.svg")).toBe(ICON);

    const html = read(dist, "index.html");
    expect(html).toContain(
      '<link rel="manifest" href="/manifest.webmanifest">',
    );
    expect(html).toContain('<meta name="theme-color" content="#123456">');
    expect(html).toContain(
      '<link rel="icon" href="/icon.svg" type="image/svg+xml">',
    );
    expect(html).toContain(
      '<link rel="apple-touch-icon" href="/apple-touch-icon.png">',
    );
    expect(read(dist, "offline.html")).toContain("You're offline");
  });

  it("precaches the build in a worker versioned by its files", async () => {
    const dist = await built();
    const sw = read(dist, "sw.js");
    const precache = JSON.parse(
      /const PRECACHE = (\[.*\]);/.exec(sw)![1]!,
    ) as string[];
    expect(precache).toContain("index.html");
    expect(precache).toContain("offline.html");
    expect(precache).toContain("manifest.webmanifest");
    expect(precache).toContain("icon-192.png");
    // Both chunks: the lazy one too
    expect(precache.filter((f) => /^assets\/.*\.js$/.test(f))).toHaveLength(2);
    // Not: public/ files, the deploy settings, the worker itself
    expect(precache).not.toContain("robots.txt");
    expect(precache.some((f) => f.startsWith(".bazaar"))).toBe(false);
    expect(precache).not.toContain("sw.js");
    expect(sw).toMatch(/const CACHE = "bzr-precache-[0-9a-f]{12}";/);
    expect(sw).toContain('self.addEventListener("push"');
    expect(sw).toContain('event.data.type === "SKIP_WAITING"');
    // Registered from the page at the base
    const js = precache
      .filter((f) => f.endsWith(".js"))
      .map((f) => read(dist, f));
    expect(js.join("\n")).toMatch(/[`"']\/sw\.js[`"']/);

    // Another build of other code: another cache
    // Same files, same cache; another file's content (same names), another
    const cacheOf = (dist: string) =>
      /bzr-precache-\w+/.exec(read(dist, "sw.js"))![0];
    const root = mkdtempSync(join(tmpdir(), "bzr-vite-"));
    dirs.push(root);
    const first = cacheOf(await built({}, { root }));
    expect(cacheOf(await built({}, { root }))).toBe(first);
    expect(cacheOf(await built({ name: "Other" }, { root }))).not.toBe(first);
  });

  it("marks assets/ immutable for bzr apps deploy, unless public/ has an assets folder", async () => {
    expect(read(await built(), ".bazaar/site.json")).toBe(
      '{"immutable":["assets/"]}\n',
    );
    expect(
      read(await built({}, { publicAssets: true }), ".bazaar/site.json"),
    ).toBe("{}\n");
  });

  it("puts the app ID and server from the env in meta tags, keeping the page's own", async () => {
    process.env.VITE_BAZAAR_APP_ID = "dev-app";
    process.env.VITE_BAZAAR_SERVER = "http://localhost:3390";
    const html = read(await built(), "index.html");
    expect(html).toContain('<meta name="bazaar-app-id" content="dev-app">');
    expect(html).toContain(
      '<meta name="bazaar-server" content="http://localhost:3390">',
    );

    const own = read(
      await built({}, { html: '<meta name="bazaar-app-id" content="mine">' }),
      "index.html",
    );
    expect(own.match(/bazaar-app-id/g)).toHaveLength(1);
    expect(own).toContain('content="mine"');

    // No ID at build: empty, for bzr apps deploy to fill in; no server: the SDK's
    delete process.env.VITE_BAZAAR_APP_ID;
    delete process.env.VITE_BAZAAR_SERVER;
    const bare = read(await built(), "index.html");
    expect(bare).toContain('<meta name="bazaar-app-id" content="">');
    expect(bare).not.toContain("bazaar-server");
  });

  it("works under a base path", async () => {
    const dist = await built({}, { base: "/notes/" });
    const manifest = JSON.parse(read(dist, "manifest.webmanifest")) as {
      start_url: string;
      scope: string;
      icons: { src: string }[];
    };
    expect(manifest.start_url).toBe("/notes/");
    expect(manifest.scope).toBe("/notes/");
    expect(manifest.icons[0]!.src).toBe("/notes/icon-192.png");
    expect(read(dist, "sw.js")).toContain('const BASE = "/notes/";');
    expect(read(dist, "index.html")).toContain(
      'href="/notes/manifest.webmanifest"',
    );
  });

  it("refuses a PNG icon smaller than 512", async () => {
    const root = mkdtempSync(join(tmpdir(), "bzr-vite-"));
    dirs.push(root);
    await sharp({
      create: { width: 64, height: 64, channels: 4, background: "#000" },
    })
      .png()
      .toFile(join(root, "small.png"));
    writeFileSync(join(root, "index.html"), "<!doctype html><title>T</title>");
    await expect(
      build({
        root,
        logLevel: "silent",
        configFile: false,
        plugins: [bazaar({ name: "N", icon: "small.png" })],
      }),
    ).rejects.toThrow(
      `@bzr/vite: the icon ${join(root, "small.png")} is 64×64; use an SVG or a PNG of at least 512×512`,
    );
  });
});

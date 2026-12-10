import { defineConfig } from "astro/config";
import starlight from "@astrojs/starlight";
import mdx from "@astrojs/mdx";
import sitemap from "@astrojs/sitemap";
import { unified } from "@astrojs/markdown-remark";
import codeTheme from "./src/code-theme.json" with { type: "json" };

const DEFAULT_CLOUD_URL = "https://cloud.bzr.dev";
const cloudUrl = process.env.PUBLIC_CLOUD_URL ?? DEFAULT_CLOUD_URL;

// Rewrites cloud links in markdown/MDX docs to PUBLIC_CLOUD_URL.
function remarkCloudUrl() {
  const walk = (node) => {
    if (node.type === "link" && node.url.startsWith(DEFAULT_CLOUD_URL)) {
      node.url = cloudUrl + node.url.slice(DEFAULT_CLOUD_URL.length);
    }
    node.children?.forEach(walk);
  };
  return walk;
}

// https://astro.build/config
export default defineConfig({
  site: "https://www.bzr.dev",
  // Favicons and icons come from the brand
  publicDir: "../brand/assets",
  // Pages renamed or folded in the 2026 site redesign
  redirects: {
    "/benefits": "/how-it-works",
    "/features/authentication": "/features/login",
    "/features/realtime-databases": "/features/data",
    "/features/permissions": "/features/sharing",
    "/features/monetization": "/features/selling",
    "/docs/features/monetization": "/docs/features/market",
    "/features/truly-backendless": "/how-it-works",
    "/features/privacy-and-data": "/how-it-works",
    "/features/zero-running-costs": "/pricing",
    "/blog/story-of-bazaar": "/blog",
  },
  // Astro 7's default "jsx" drops spaces between inline elements
  compressHTML: true,
  // Starlight set this site-wide until 0.43; "attribute" changes specificity
  scopedStyleStrategy: "where",
  markdown: {
    processor: unified({ remarkPlugins: [remarkCloudUrl] }),
  },
  integrations: [
    // The forest is an easter egg, found from the homepage only
    sitemap({ filter: (page) => !page.includes("/forest") }),
    starlight({
      title: "Bazaar Docs",
      head: [
        {
          tag: "meta",
          attrs: {
            property: "og:image",
            content: "https://www.bzr.dev/og.png",
          },
        },
        { tag: "meta", attrs: { property: "og:image:width", content: "1200" } },
        { tag: "meta", attrs: { property: "og:image:height", content: "630" } },
        {
          tag: "meta",
          attrs: {
            property: "og:image:alt",
            content: "Bazaar: The backend where users own their data.",
          },
        },
      ],
      expressiveCode: {
        // Same token colors as the marketing site's code snippets
        themes: [codeTheme],
        styleOverrides: {
          borderRadius: "8px",
          borderColor: "#2e2e2e",
          codeFontFamily: "var(--sl-font-mono)",
          uiFontFamily: "var(--sl-font)",
          frames: { shadowColor: "transparent" },
        },
      },
      customCss: [
        "@fontsource-variable/geist",
        "@fontsource-variable/geist-mono",
        "./src/styles/docs.css",
      ],
      components: {
        SiteTitle: "./src/components/starlight/SiteTitle.astro",
        ThemeSelect: "./src/components/starlight/ThemeSelector.astro",
        ThemeProvider: "./src/components/starlight/ThemeProvider.astro",
      },
      sidebar: [
        {
          label: "Start Here",
          items: [{ autogenerate: { directory: "docs/start-here" } }],
        },
        {
          label: "Guides",
          items: [{ autogenerate: { directory: "docs/guides" } }],
        },
        {
          label: "Features",
          items: [{ autogenerate: { directory: "docs/features" } }],
        },
        {
          label: "Advanced Features",
          items: [{ autogenerate: { directory: "docs/advanced" } }],
        },
        { label: "API Reference", link: "/api" },
      ],
    }),
    mdx(),
  ],
});

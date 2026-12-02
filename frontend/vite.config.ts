import { fileURLToPath, URL } from "node:url";

import { defineConfig, type Plugin } from "vite";
import vue from "@vitejs/plugin-vue";
import tailwindcss from "@tailwindcss/vite";

/** Defaults of the instance's settings (ARCHITECTURE → Deployment settings) */
const instanceDefaults: Plugin = {
  name: "instance-defaults",
  // Before Vite reads the env: a value set already wins
  config() {
    // Link previews want an absolute URL; a relative one is all core knows
    process.env.VITE_OG_IMAGE ??= "/og.png";
  },
};

// https://vitejs.dev/config/
export default defineConfig({
  plugins: [tailwindcss(), vue(), instanceDefaults],
  // Favicons and icons come from the brand
  publicDir: fileURLToPath(new URL("../brand/assets", import.meta.url)),
  resolve: {
    alias: {
      "@": fileURLToPath(new URL("./src", import.meta.url)),
    },
  },
  server: {
    proxy: {
      "/api": {
        target: "http://localhost:3377",
      },
    },
  },
});

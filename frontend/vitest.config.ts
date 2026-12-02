import { defineConfig } from "vitest/config";
import vue from "@vitejs/plugin-vue";
import { fileURLToPath, URL } from "node:url";

export default defineConfig({
  plugins: [vue()],
  resolve: {
    alias: {
      "@": fileURLToPath(new URL("./src", import.meta.url)),
    },
  },
  test: {
    environment: "happy-dom",
    passWithNoTests: true,
    // Node 26's own localStorage global shadows the DOM one
    execArgv: ["--no-experimental-webstorage"],
    include: ["src/**/*.test.ts"],
  },
});

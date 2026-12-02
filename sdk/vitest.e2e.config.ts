import { defineConfig } from "vitest/config";

export default defineConfig({
  test: {
    environment: "jsdom",
    // Node 26's own localStorage global shadows the DOM one
    execArgv: ["--no-experimental-webstorage"],
    // The app's origin, as login checks it against loginRedirectUri
    environmentOptions: { jsdom: { url: "http://localhost:8080" } },
    include: ["test/e2e/**/*.test.ts"],
    globalSetup: ["./test/e2e/globalSetup.ts"],
    testTimeout: 15000,
    hookTimeout: 30000,
  },
});

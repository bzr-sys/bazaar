import { existsSync, readFileSync } from "node:fs";
import { parse } from "dotenv";
import { defineConfig } from "vitest/config";

// Keys for the tests against real services (BREVO_KEY), from
// the repo root's gitignored .env.test; the shell's env wins
const envFile = new URL("../.env.test", import.meta.url);
const fileEnv = existsSync(envFile) ? parse(readFileSync(envFile)) : {};
const env = Object.fromEntries(
  Object.entries(fileEnv).filter(([key]) => process.env[key] === undefined),
);

const testDb = process.env.TEST_DB ?? "mock";
const needsSerial = testDb === "postgres" || testDb === "full";

export default defineConfig({
  test: {
    include: ["tests/**/*.test.ts"],
    testTimeout: 10_000,
    hookTimeout: needsSerial ? 30_000 : 10_000,
    globals: true,
    env,
    // Real CollectionDB backends share a single instance, so test files must run serially.
    // Mock and SQLite are independent per-file, so parallelism is safe.
    fileParallelism: !needsSerial,
    coverage: {
      provider: "v8",
      include: [
        "api/**/*.ts",
        "routes/**/*.ts",
        "controllers/**/*.ts",
        "middleware/**/*.ts",
      ],
      exclude: ["**/*.test.ts", "tests/**"],
    },
  },
});

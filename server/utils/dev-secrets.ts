import { createHash } from "node:crypto";

/**
 * SHA-256 of every `FILE_URL_SECRET` published in this repo: `.env.local`'s,
 * which the server tests (`server/tests/helpers/test-keys.ts`), SDK e2e
 * (`sdk/test/e2e/setup/constants.ts`) and mock (`mock/src/run.ts`) use too.
 * Anyone can sign file URLs with them.
 */
const publishedSecrets = new Set([
  "274952c6b41c47fd0ba4f8139d141479471266b4a43def7ab81efc9e4818eaac",
]);

/** Production mode: `NODE_ENV` unset or anything but development and test */
export function isProductionMode(env: NodeJS.ProcessEnv): boolean {
  return env.NODE_ENV !== "development" && env.NODE_ENV !== "test";
}

/**
 * Settings that hold a secret published in the repo. Production mode must
 * refuse to start with any of them. Names only, never values.
 */
export function devSecretSettings(
  env: NodeJS.ProcessEnv,
  secrets: { fileUrlSecret: string },
): string[] {
  const found: string[] = [];
  const hash = createHash("sha256").update(secrets.fileUrlSecret).digest("hex");
  if (publishedSecrets.has(hash)) found.push("FILE_URL_SECRET");
  const postgres =
    env.BAZAAR_DB_TYPE === "postgres" || env.APP_DB_TYPE === "postgres";
  if (postgres && (env.POSTGRES_PASSWORD ?? "bazaar") === "bazaar") {
    found.push("POSTGRES_PASSWORD");
  }
  return found;
}

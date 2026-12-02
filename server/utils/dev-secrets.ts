import { createHash, createPublicKey } from "node:crypto";

/**
 * SHA-256 of the SPKI public key of every JWT key pair published in this
 * repo, its history included: `.env.local`, and the test key in
 * `server/tests/helpers/test-keys.ts`, `sdk/test/e2e/setup/constants.ts` and
 * `mock/src/mock.ts`. Anyone can sign logins with them.
 */
const publishedKeys = new Set([
  "8f6a0d89e247898a595739c44181511813ac37f20fe086b1067f95e4d57157d1",
  "e706698282cac85fb125d103d9c61758798680ffa94c7636a0777e101e4d770d",
]);

function fingerprint(pem: string): string | undefined {
  try {
    const der = createPublicKey(pem).export({ type: "spki", format: "der" });
    return createHash("sha256").update(der).digest("hex");
  } catch {
    return undefined;
  }
}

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
  keys: { jwtPublicKey: string; jwtPrivateKey: string },
): string[] {
  const found: string[] = [];
  const publicKey = fingerprint(keys.jwtPublicKey);
  if (publicKey !== undefined && publishedKeys.has(publicKey)) {
    found.push("JWT_PUBLIC_KEY");
  }
  const privateKey = fingerprint(keys.jwtPrivateKey);
  if (privateKey !== undefined && publishedKeys.has(privateKey)) {
    found.push("JWT_PRIVATE_KEY");
  }
  const postgres =
    env.BAZAAR_DB_TYPE === "postgres" || env.APP_DB_TYPE === "postgres";
  if (postgres && (env.POSTGRES_PASSWORD ?? "bazaar") === "bazaar") {
    found.push("POSTGRES_PASSWORD");
  }
  return found;
}

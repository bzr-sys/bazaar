import { generateKeyPairSync } from "node:crypto";
import { readFileSync } from "node:fs";
import { parse } from "dotenv";

import { devSecretSettings, isProductionMode } from "../utils/dev-secrets.ts";
import { jwtPublicKey, jwtPrivateKey } from "./helpers/test-keys.ts";

/** A PEM value from `.env.local`, as dotenv reads it */
function envLocalKey(name: string): string {
  const file = readFileSync(new URL("../../.env.local", import.meta.url));
  return parse(file)[name]!;
}

const own = generateKeyPairSync("rsa", {
  modulusLength: 2048,
  publicKeyEncoding: { type: "spki", format: "pem" },
  privateKeyEncoding: { type: "pkcs8", format: "pem" },
});
const ownKeys = { jwtPublicKey: own.publicKey, jwtPrivateKey: own.privateKey };

describe("published dev secrets", () => {
  it("counts unset NODE_ENV as production", () => {
    expect(isProductionMode({})).toBe(true);
    expect(isProductionMode({ NODE_ENV: "production" })).toBe(true);
    expect(isProductionMode({ NODE_ENV: "development" })).toBe(false);
    expect(isProductionMode({ NODE_ENV: "test" })).toBe(false);
  });

  it("accepts own keys and secrets", () => {
    expect(
      devSecretSettings(
        {
          BAZAAR_DB_TYPE: "postgres",
          POSTGRES_PASSWORD: "strong",
        },
        ownKeys,
      ),
    ).toEqual([]);
  });

  it("refuses the test key of the server tests, SDK e2e and mock", () => {
    expect(devSecretSettings({}, { jwtPublicKey, jwtPrivateKey })).toEqual([
      "JWT_PUBLIC_KEY",
      "JWT_PRIVATE_KEY",
    ]);
  });

  it("refuses the .env.local key, by either half", () => {
    const pub = envLocalKey("JWT_PUBLIC_KEY");
    const priv = envLocalKey("JWT_PRIVATE_KEY");
    expect(devSecretSettings({}, { ...ownKeys, jwtPublicKey: pub })).toEqual([
      "JWT_PUBLIC_KEY",
    ]);
    expect(devSecretSettings({}, { ...ownKeys, jwtPrivateKey: priv })).toEqual([
      "JWT_PRIVATE_KEY",
    ]);
  });

  it("refuses the Postgres password bazaar, set or by fallback", () => {
    expect(devSecretSettings({ BAZAAR_DB_TYPE: "postgres" }, ownKeys)).toEqual([
      "POSTGRES_PASSWORD",
    ]);
    expect(
      devSecretSettings(
        { APP_DB_TYPE: "postgres", POSTGRES_PASSWORD: "bazaar" },
        ownKeys,
      ),
    ).toEqual(["POSTGRES_PASSWORD"]);
    // SQLite never connects with it
    expect(devSecretSettings({}, ownKeys)).toEqual([]);
  });
});

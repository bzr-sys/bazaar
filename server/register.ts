#!/usr/bin/env node
/**
 * Join this server to a registry: `node register.ts <registry URL> <code>`,
 * run by whoever runs the server, with its env (PUBLIC_URL,
 * SERVER_PRIVATE_KEY, the DB settings). The code is the one-time code the
 * registry gave them. Then lists this server's users there (peer/registry.ts)
 */
import "dotenv/config";
import { dbFactoryFromEnv } from "./db/factory/env.ts";
import { migrateBazaar } from "./db/lifecycle/migrate.ts";
import { createLocalStores } from "./bazaar/local.ts";
import { createBazaarStores } from "./bazaar/stores.ts";
import { serverKey } from "./oauth2/signed.ts";
import { register } from "./peer/registry.ts";

const [registry, code] = process.argv.slice(2);
const publicUrl = process.env.PUBLIC_URL;
const key = serverKey(process.env.SERVER_PRIVATE_KEY);

if (registry == null || code == null) {
  console.error("Usage: node register.ts <registry URL> <code>");
  process.exit(2);
}
if (publicUrl == null || publicUrl === "") {
  console.error("Set PUBLIC_URL: the registry knows this server by it");
  process.exit(1);
}
if (!key.success || (process.env.SERVER_PRIVATE_KEY ?? "") === "") {
  console.error(
    "Set SERVER_PRIVATE_KEY: peers check this server's calls with it",
  );
  process.exit(1);
}
const factory = dbFactoryFromEnv(
  process.env,
  process.env.BAZAAR_DB_TYPE ?? "sqlite",
  "bazaar",
);
if (!factory.success) {
  console.error(factory.error);
  process.exit(1);
}
const db = await factory.value.openTable(
  process.env.BAZAAR_DB_NAME ?? "bazaar",
);
const migrated = await migrateBazaar(db);
if (!migrated.success) {
  console.error(migrated.error);
  process.exit(1);
}
const stores = createBazaarStores(createLocalStores(db), () => {
  throw new Error("No app data here");
});
const joined = await register(
  { stores, publicUrl: () => publicUrl, serverKey: key.value },
  registry,
  code,
);
await factory.value.closeAll();
if (!joined.success) {
  console.error(`Not registered: ${joined.error.message}`);
  process.exit(1);
}
console.log(`Registered at ${joined.value}`);

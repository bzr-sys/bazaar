/**
 * Starts a mock Bazaar: in memory, one app and its owner, anyone logs in
 * with any email. `mock.ts` is the public mock; Bazaar's cloud starts its own
 * with this too.
 */
import parseArgs from "minimist";
import { existsSync } from "node:fs";
import { dirname } from "node:path";
import { fileURLToPath } from "node:url";

import { server } from "@bzr/bazaar-server/server.ts";
import { getMockDbFactory } from "@bzr/bazaar-server/db/factory/mock.ts";
import { AppData } from "@bzr/bazaar-server/appdata/index.ts";
import {
  createBazaarStores,
  type BazaarStores,
} from "@bzr/bazaar-server/bazaar/stores.ts";
import {
  createLocalStores,
  type LocalStores,
} from "@bzr/bazaar-server/bazaar/local.ts";
import { fillClaims } from "@bzr/bazaar-server/bazaar/fill.ts";
import { fillSlugs } from "@bzr/bazaar-server/controllers/sites.ts";
import { migrateBazaar } from "@bzr/bazaar-server/db/lifecycle/migrate.ts";
import { mockWatchdog } from "@bzr/bazaar-server/utils/watchdog.ts";
import { createApiUsage } from "@bzr/bazaar-server/utils/api-usage.ts";
import { envType } from "@bzr/bazaar-server/utils/names.ts";
import { pushFromEnv } from "@bzr/bazaar-server/push/env.ts";
import {
  createWebPushSender,
  generateVapidKeys,
} from "@bzr/bazaar-server/push/webpush.ts";
import { mockEmail } from "@bzr/bazaar-server/email/mock.ts";
import { getFsBlobStore } from "@bzr/bazaar-server/blob/fs.ts";
import type { ServerConfig } from "@bzr/bazaar-server/types/config.ts";
import type { DBFactory } from "@bzr/bazaar-server/db/factory/types.ts";
import type { UserRecord } from "@bzr/bazaar-server/types/db-records.ts";

export interface MockArgs {
  appId: string;
  appName: string;
  appUrl: string;
  redirectUris: string[];
  ownerEmail: string;
  port: number;
  /** -c: config file (public mock) */
  config?: string;
}

/** The app owner's user ID */
export const ownerId = "test";

function parse(help: string[]): MockArgs {
  const args = parseArgs(process.argv.slice(2), {
    boolean: "h",
    string: ["c"],
    default: {
      i: "test",
      n: "Test App",
      o: "owner@example.com",
      r: [],
      u: "http://localhost:8080",
      p: 3377,
      h: false,
    },
  });
  if (args.h === true) {
    for (const line of help) console.log(line);
    process.exit(0);
  }
  const r = (Array.isArray(args.r) ? args.r : [args.r]) as string[];
  return {
    appId: String(args.i),
    appName: String(args.n),
    appUrl: String(args.u),
    redirectUris: r.length === 0 ? [String(args.u)] : r,
    ownerEmail: String(args.o),
    port: Number(args.p),
    config: args.c,
  };
}

// Published tarball: workflow copies the dashboard into dist/frontend.
// Monorepo (src/ or dist/): the Vite build is frontend/dist.
function resolveFrontendDir(): string {
  const here = dirname(fileURLToPath(import.meta.url));
  const published = here + "/frontend";
  if (existsSync(published)) return published;
  for (const up of ["/../../frontend/dist", "/../../../frontend/dist"]) {
    if (existsSync(here + up)) return here + up;
  }
  return here + "/../../frontend/dist";
}

/** The mock's tables, stores and app DBs */
export interface MockDbs {
  local: LocalStores;
  stores: BazaarStores;
  appData: AppData;
}

/** Core's, in memory */
async function coreDbs(factory: DBFactory): Promise<MockDbs> {
  const bazaar = await factory.openTable("bazaar");
  await migrateBazaar(bazaar);
  const local = createLocalStores(bazaar);
  const stores = createBazaarStores(local, () => appData);
  const appData = new AppData(factory, stores);
  return { local, stores, appData };
}

export async function runMock(options: {
  version: string;
  help: string[];
  /** Builds the tables, stores and app DBs (default: core's) */
  dbs?(factory: DBFactory): Promise<MockDbs>;
  /** Fields of the app owner */
  owner?: Partial<UserRecord> & Record<string, unknown>;
  /** The dashboard build to serve (default: core's) */
  frontendDir?: string;
  /** Before it listens: routes, seeded data */
  configure?(
    config: ServerConfig,
    stores: BazaarStores,
    args: MockArgs,
  ): Promise<void> | void;
}): Promise<void> {
  const args = parse(options.help);

  const factory = getMockDbFactory();
  const { local, stores, appData } = await (options.dbs ?? coreDbs)(factory);

  // The app's owner, so logging in with their email manages the app
  const now = new Date().toISOString();
  await local.teams.insert({
    id: ownerId,
    name: "Me",
    ownerType: "user",
    ownerId,
    primary: true,
    createdAt: now,
    admins: [ownerId],
    members: [],
    requests: [],
    invites: [],
  });
  await local.users.insert({
    id: ownerId,
    email: args.ownerEmail,
    handle: "owner",
    name: "App Owner",
    createdAt: now,
    emailVerified: true,
    ...options.owner,
  });
  // Their handle and email claimed
  await fillClaims(local);

  await stores.apps.insert({
    id: args.appId,
    ownerType: "user",
    ownerId,
    name: args.appName,
    url: args.appUrl,
    redirectUris: args.redirectUris,
  });
  // Its slug, and any app's from before slugs
  await fillSlugs(local);

  const config: ServerConfig = {
    env: envType.mock,
    stores,
    appData,
    watchdog: mockWatchdog(),
    apiUsage: createApiUsage(stores, 5000),
    email: mockEmail,
    // Real pushes, to the app's devices: VAPID_* or a key pair per start
    push: mockPush(),
    // Published (refused in production): file URLs of a mock are for development
    fileUrlSecret: "dev-file-url-secret-published-in-this-repo",
    frontendDir: options.frontendDir ?? resolveFrontendDir(),
    version: options.version,
    blobStore: getFsBlobStore(".db/blobs/"),
    // Sites at http://{slug}.localhost:{port}
    sitesDomain: "localhost",
    getDataLocation: async () => undefined,
  };
  await options.configure?.(config, stores, args);

  server(config).listen(args.port, () => {
    const green = (s: string) => `\x1b[32m${s}\x1b[0m`;
    console.log(
      `Running mock Bazaar server at: ${green(`http://localhost:${args.port}`)}`,
    );
    console.log(``);
    console.log(`App ID is ${args.appId}`);
    console.log(`App owner logs in as ${args.ownerEmail}`);
    console.log(`App URL is ${args.appUrl}`);
    console.log(`Redirect URIs are ${args.redirectUris.join(", ")}`);
    console.log(`Use any email to sign up / log in (no code required)`);
    console.log(``);
  });
}

function mockPush() {
  const fromEnv = pushFromEnv(process.env);
  if (fromEnv.success && fromEnv.value) return fromEnv.value;
  return createWebPushSender({
    ...generateVapidKeys(),
    subject: "mailto:bazaar@example.test",
  });
}

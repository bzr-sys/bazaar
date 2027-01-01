/**
 * Test context factory — eliminates repeated DB + ServerConfig setup.
 *
 * Two usage patterns:
 *
 * 1. Manual lifecycle (for beforeAll/afterAll or custom setups):
 *    const { setup, teardown } = createTestContext({ factory });
 *    beforeAll(async () => { ctx = await setup(); });
 *    afterAll(teardown);
 *
 * 2. Convenience (for the common beforeEach/afterEach pattern):
 *    const ctx = useTestContext({ factory: t.factory });
 *    it("works", async () => { const { db } = ctx(); });
 */
import { beforeEach, afterEach, beforeAll, afterAll } from "vitest";
import { AppData } from "../../appdata/index.ts";
import { createBazaarStores, type BazaarStores } from "../../bazaar/stores.ts";
import { createLocalStores } from "../../bazaar/local.ts";
import { migrateBazaar } from "../../db/lifecycle/migrate.ts";
import { unwrap } from "../../types/result.ts";
import type { CollectionDB } from "../../db/collection/types.ts";
import type { TableDB } from "../../db/table/types.ts";
import { mockWatchdog } from "../../utils/watchdog.ts";
import { envType } from "../../utils/names.ts";
import { mockEmail } from "../../email/mock.ts";
import { fileUrlSecret } from "./test-keys.ts";
import { bazaarDb, type BazaarTestDb } from "./bazaar-db.ts";
import type { ServerConfig } from "../../types/config.ts";
import type { DBFactory } from "../../db/factory/types.ts";

/** The DBs a server runs on, opened for a test. */
export interface TestDbs {
  bazaar: TableDB;
  stores: BazaarStores;
  appData: AppData;
  auditDb?: TableDB;
  /** Drop the bazaar, audit and open app DBs, and close everything. */
  reset: () => Promise<void>;
}

export async function openTestDbs(
  factory: DBFactory,
  appFactory: DBFactory = factory,
  opts: {
    bazaarDbName?: string;
    auditDbName?: string;
  } = {},
): Promise<TestDbs> {
  const bazaarDbName = opts.bazaarDbName ?? "bazaar";
  const bazaar = await factory.openTable(bazaarDbName);
  const auditDb =
    opts.auditDbName != null
      ? await factory.openTable(opts.auditDbName)
      : undefined;
  const stores = createBazaarStores(createLocalStores(bazaar), () => appData);
  const appData = new AppData(appFactory, stores);
  return {
    bazaar,
    stores,
    appData,
    auditDb,
    reset: async () => {
      await appData.reset();
      await auditDb?.close();
      await bazaar.close();
      for (const name of [bazaarDbName, opts.auditDbName]) {
        if (name == null) continue;
        try {
          await factory.drop(name);
        } catch {
          // Ignore errors (e.g. system databases that can't be dropped)
        }
      }
      await appFactory.closeAll();
      if (factory !== appFactory) await factory.closeAll();
    },
  };
}

/** Create an app DB for its owner and return its collections. */
export async function createAppDB(
  dbs: Pick<TestDbs, "appData">,
  dbName: string,
  ownerId: string,
): Promise<CollectionDB> {
  return unwrap(await dbs.appData.open(dbName, { createFor: ownerId })).db;
}

export interface TestContext {
  dbs: TestDbs;
  stores: BazaarStores;
  appData: AppData;
  db: BazaarTestDb;
  serverConfig: ServerConfig;
}

export interface TestContextOptions {
  factory: DBFactory;
  appFactory?: DBFactory;
  bazaarDbName?: string;
}

/**
 * Creates setup() and teardown() functions for manual lifecycle control.
 * The serverConfig is a partial cast — tests that need extra fields
 * (blobStore, etc.) can add them after setup.
 */
export function createTestContext(opts: TestContextOptions) {
  let ctx: TestContext;

  async function setup(): Promise<TestContext> {
    const appFactory = opts.appFactory ?? opts.factory;
    const dbs = await openTestDbs(opts.factory, appFactory, {
      bazaarDbName: opts.bazaarDbName,
    });
    const { stores, appData } = dbs;
    const db = bazaarDb(dbs);
    unwrap(await migrateBazaar(dbs.bazaar));

    const serverConfig = {
      env: envType.test,
      stores,
      appData,
      watchdog: mockWatchdog(),
      email: mockEmail,
      fileUrlSecret,
      getDataLocation: async () => undefined,
    } as unknown as ServerConfig;

    ctx = { dbs, stores, appData, db, serverConfig };
    return ctx;
  }

  async function teardown(): Promise<void> {
    if (ctx != null) {
      await ctx.dbs.reset();
    }
  }

  return { setup, teardown };
}

/**
 * Convenience: registers beforeEach/afterEach and returns a getter.
 * Must be called inside a describe() block.
 *
 * Usage:
 *   const ctx = useTestContext({ factory: t.factory });
 *   it("works", async () => {
 *     const { db, serverConfig } = ctx();
 *   });
 */
export function useTestContext(opts: TestContextOptions) {
  let current: TestContext;
  const { setup, teardown } = createTestContext(opts);

  beforeEach(async () => {
    current = await setup();
  });
  afterEach(async () => {
    await teardown();
  });

  return () => current;
}

/**
 * Variant that registers beforeAll/afterAll instead (shared server tests).
 */
export function useTestContextOnce(opts: TestContextOptions) {
  let current: TestContext;
  const { setup, teardown } = createTestContext(opts);

  beforeAll(async () => {
    current = await setup();
  });
  afterAll(async () => {
    await teardown();
  });

  return () => current;
}

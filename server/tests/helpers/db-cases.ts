import "dotenv/config";
import fs from "fs";
import os from "os";
import path from "path";
import { getMockDbFactory } from "../../db/factory/mock.ts";
import { getSqliteDbFactory } from "../../db/factory/sqlite.ts";
import { getPostgresDbFactory } from "../../db/factory/postgres.ts";
import type { DBFactory } from "../../db/factory/types.ts";

export type TestCase = { factory: DBFactory; name: string };

const testDb = process.env.TEST_DB ?? "mock";

function mockCase(): TestCase {
  return { factory: getMockDbFactory(), name: "MockDB" };
}

function sqliteCase(): TestCase {
  return {
    factory: getSqliteDbFactory({ path: "", inMemory: true }),
    name: "SQLiteDB",
  };
}

export const pgOpts = {
  host: process.env.POSTGRES_HOST ?? "localhost",
  port: Number(process.env.POSTGRES_PORT) || 5433,
  database: process.env.POSTGRES_DB ?? "bazaar",
  user: process.env.POSTGRES_USER ?? "bazaar",
  password: process.env.POSTGRES_PASSWORD ?? "bazaar",
};

function postgresAppCase(): TestCase {
  return {
    factory: getPostgresDbFactory({
      ...pgOpts,
    }),
    name: "PostgresDB (app-level)",
  };
}

function postgresSchemaCase(): TestCase {
  return {
    factory: getPostgresDbFactory({
      ...pgOpts,
      namespaceMode: "schema",
    }),
    name: "PostgresDB (schema namespace)",
  };
}

function allCases(): TestCase[] {
  return [mockCase(), sqliteCase(), postgresAppCase()];
}

function casesForMode(): TestCase[] {
  switch (testDb) {
    case "mock":
      return [mockCase()];
    case "sqlite":
      return [sqliteCase()];
    case "postgres":
      return [postgresAppCase()];
    case "full":
      return allCases();
    default:
      return [mockCase()];
  }
}

/**
 * All available CollectionDB backends — for db-interface/db-properties tests.
 * In full/postgres modes, returns all backends.
 * Otherwise returns only backends that don't require Docker (mock + sqlite).
 */
export function getAllDbCases(): TestCase[] {
  if (testDb === "full") return [...allCases(), postgresSchemaCase()];
  const cases: TestCase[] = [mockCase(), sqliteCase()];
  if (testDb === "postgres") {
    cases.push(postgresAppCase(), postgresSchemaCase());
  }
  return cases;
}

/** CollectionDB cases based on TEST_DB env var. */
export function getDbCases(): TestCase[] {
  return casesForMode();
}

/** Per backend of `getDbCases()`, two independent factories */
export function getPairDbCases(): {
  name: string;
  factoryA: DBFactory;
  factoryB: DBFactory;
}[] {
  const b = casesForMode();
  return casesForMode().map((a, i) => ({
    name: a.name,
    factoryA: a.factory,
    factoryB: b[i].factory,
  }));
}

/**
 * Backends for schema-defined table (openTable) tests.
 */
export function getTableDbCases(): TestCase[] {
  if (testDb === "full")
    return [mockCase(), sqliteCase(), postgresAppCase(), postgresSchemaCase()];
  const cases: TestCase[] = [mockCase(), sqliteCase()];
  if (testDb === "postgres") {
    cases.push(postgresAppCase(), postgresSchemaCase());
  }
  return cases;
}

/** True when Docker-dependent backends (Postgres) are expected to be available. */
export const hasDockerBackends = testDb === "full" || testDb === "postgres";

// ── Cross-factory test cases ────────────────────────────────────

export type CrossFactoryCase = {
  name: string;
  factoryA: DBFactory;
  factoryB: DBFactory;
  cleanup?: () => Promise<void>;
};

/**
 * Returns pairs of independent factories pointing at the same underlying CollectionDB,
 * for testing whether subscriptions propagate across factory boundaries.
 */
export function getCrossFactoryCases(): CrossFactoryCase[] {
  const cases: CrossFactoryCase[] = [];

  // SQLite file-based: two factories sharing the same temp directory
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "bzr-test-"));
  cases.push({
    name: "SQLite file-based (cross-factory)",
    factoryA: getSqliteDbFactory({ path: tmpDir + "/" }),
    factoryB: getSqliteDbFactory({ path: tmpDir + "/" }),
    cleanup: async () => fs.rmSync(tmpDir, { recursive: true }),
  });

  if (testDb === "postgres" || testDb === "full") {
    cases.push({
      name: "Postgres app-mode (cross-factory)",
      factoryA: getPostgresDbFactory({
        ...pgOpts,
      }),
      factoryB: getPostgresDbFactory({
        ...pgOpts,
      }),
    });
  }

  return cases;
}

// ── Dual-factory test cases ─────────────────────────────────

export type DualFactoryCase = {
  name: string;
  bazaarFactory: DBFactory;
  appFactory: DBFactory;
};

export function getDualFactoryCases(): DualFactoryCase[] {
  const cases: DualFactoryCase[] = [];

  if (testDb === "postgres" || testDb === "full") {
    cases.push({
      name: "Postgres bazaar + Mock apps",
      bazaarFactory: getPostgresDbFactory({
        ...pgOpts,
      }),
      appFactory: getMockDbFactory(),
    });
    cases.push({
      name: "Postgres bazaar + SQLite apps",
      bazaarFactory: getPostgresDbFactory({
        ...pgOpts,
      }),
      appFactory: getSqliteDbFactory({ path: "", inMemory: true }),
    });
    cases.push({
      name: "Postgres schema bazaar + Postgres prefix apps",
      bazaarFactory: getPostgresDbFactory({
        ...pgOpts,
        namespaceMode: "schema",
      }),
      appFactory: getPostgresDbFactory({
        ...pgOpts,
        namespaceMode: "prefix",
      }),
    });
  }

  return cases;
}

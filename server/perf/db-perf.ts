import "dotenv/config";

import { getDbName } from "../db/names.ts";
import { migrateBazaar } from "../db/lifecycle/migrate.ts";
import { AppData } from "../appdata/index.ts";
import { createBazaarStores } from "../bazaar/stores.ts";
import { createLocalStores } from "../bazaar/local.ts";
import type { CollectionDB } from "../db/collection/types.ts";
import type { DBFactory } from "../db/factory/types.ts";
import type { SubscriptionChange } from "../types/api.ts";
import { OrderByType } from "@bzr/bazaar-types";
import { getMockDbFactory } from "../db/factory/mock.ts";
import { getSqliteDbFactory } from "../db/factory/sqlite.ts";
import { getPostgresDbFactory } from "../db/factory/postgres.ts";
import { unwrap } from "../types/result.ts";

function percentile(sorted: number[], p: number): number {
  const idx = Math.ceil((p / 100) * sorted.length) - 1;
  return sorted[Math.max(0, idx)]!;
}

function assertEq<T>(actual: T, expected: T, label: string): void {
  if (actual !== expected) {
    throw new Error(`${label}: expected ${expected}, got ${actual}`);
  }
}

// ── Results collection ────────────────────────────────────────
const metricOrder: string[] = [];
const results: Record<string, Record<string, number>> = {};

function record(backend: string, key: string, value: number) {
  if (results[backend] == null) results[backend] = {};
  if (!metricOrder.includes(key)) metricOrder.push(key);
  results[backend][key] = value;
  console.log(`      ${key}: ${value.toFixed(2)}ms`);
}

function formatTable(backends: string[]): string {
  const metricHeader = "Metric";
  const metricWidth = Math.max(
    metricHeader.length,
    ...metricOrder.map((m) => m.length),
  );
  const valueCols = backends.map((b) => {
    const values = metricOrder.map((m) => {
      const v = results[b]?.[m];
      return v === undefined ? "-" : `${v.toFixed(2)}ms`;
    });
    const width = Math.max(b.length, ...values.map((v) => v.length));
    return { backend: b, values, width };
  });

  const pad = (s: string, w: number) => s + " ".repeat(w - s.length);
  const padR = (s: string, w: number) => " ".repeat(w - s.length) + s;

  const segments = [metricWidth, ...valueCols.map((c) => c.width)];
  const border = (l: string, j: string, r: string) =>
    l + segments.map((w) => "─".repeat(w + 2)).join(j) + r;

  const top = border("┌", "┬", "┐");
  const mid = border("├", "┼", "┤");
  const bot = border("└", "┴", "┘");

  const headerRow =
    "│ " +
    pad(metricHeader, metricWidth) +
    " │ " +
    valueCols.map((c) => pad(c.backend, c.width)).join(" │ ") +
    " │";

  const bodyRows = metricOrder.map((m, i) => {
    return (
      "│ " +
      pad(m, metricWidth) +
      " │ " +
      valueCols.map((c) => padR(c.values[i]!, c.width)).join(" │ ") +
      " │"
    );
  });

  return [top, headerRow, mid, ...bodyRows, bot].join("\n");
}

const testCases: { factory: DBFactory; name: string }[] = [
  { factory: getMockDbFactory(), name: "MockDB" },
  {
    factory: getSqliteDbFactory({ path: "", inMemory: true }),
    name: "SQLiteDBmemory",
  },
  {
    factory: getSqliteDbFactory({ path: "", inMemory: false }),
    name: "SQLiteDBfile",
  },
  {
    factory: getPostgresDbFactory({
      host: process.env.POSTGRES_HOST ?? "localhost",
      port: Number(process.env.POSTGRES_PORT) || 5433,
      database: process.env.POSTGRES_DB ?? "bazaar",
      user: process.env.POSTGRES_USER ?? "bazaar",
      password: process.env.POSTGRES_PASSWORD ?? "bazaar",
    }),
    name: "PG-app",
  },
];

const N = 1000;
const ownerId = "perf-owner";
const appId = "perf-app";
const col = "perf";

async function runBackend(t: { factory: DBFactory; name: string }) {
  const { name } = t;
  console.log(`\n━━━ ${name} ━━━`);

  let appDb: CollectionDB | undefined;
  const bazaar = await t.factory.openTable("bazaar");
  const appData: AppData = new AppData(
    t.factory,
    createBazaarStores(createLocalStores(bazaar), () => appData),
  );
  try {
    console.log(`  [setup] migrating and seeding ${N} docs…`);
    await migrateBazaar(bazaar);
    appDb = unwrap(
      await appData.open(getDbName(ownerId, appId), { createFor: ownerId }),
    ).db;
    unwrap(await appDb.schema.createCollection(col));
    for (let i = 0; i < N; i++) {
      unwrap(
        await appDb.insertOne(col, {
          id: `${i}`,
          value: i,
          category: `cat-${i % 10}`,
          name: `name-${i}`,
          active: i % 2 === 0,
        }),
      );
    }

    // ── Bulk insert throughput ──────────────────────────────
    console.log(`  → bulk insert throughput`);
    unwrap(await appDb.schema.createCollection("bulk"));
    for (const count of [100, 500]) {
      const start = performance.now();
      for (let i = 0; i < count; i++) {
        unwrap(await appDb.insertOne("bulk", { val: i }));
      }
      const elapsed = performance.now() - start;
      record(name, `Insert ${count} docs (total)`, elapsed);
      record(name, `Insert ${count} docs (per-doc)`, elapsed / count);
    }
    unwrap(await appDb.schema.dropCollection("bulk"));

    // ── getOne latency ──────────────────────────────────────
    console.log(`  → getOne latency`);
    {
      const iterations = 100;
      const latencies: number[] = [];
      for (let i = 0; i < iterations; i++) {
        const id = `${Math.floor(Math.random() * N)}`;
        const start = performance.now();
        unwrap(await appDb.getOne(col, id));
        latencies.push(performance.now() - start);
      }
      latencies.sort((a, b) => a - b);
      record(name, "getOne p50", percentile(latencies, 50));
      record(name, "getOne p95", percentile(latencies, 95));
      record(name, "getOne p99", percentile(latencies, 99));
    }

    // ── getAll full scan ────────────────────────────────────
    console.log(`  → getAll full scan`);
    {
      const iterations = 10;
      const latencies: number[] = [];
      for (let i = 0; i < iterations; i++) {
        const start = performance.now();
        const docs = unwrap(await appDb.getAll(col));
        latencies.push(performance.now() - start);
        assertEq(docs.length, N, "getAll full scan");
      }
      latencies.sort((a, b) => a - b);
      record(
        name,
        `getAll full scan p50 (${N} docs)`,
        percentile(latencies, 50),
      );
    }

    // ── getAll with filter (10% selectivity) ───────────────
    console.log(`  → getAll with selective filter (~10%)`);
    {
      const iterations = 10;
      const latencies: number[] = [];
      for (let i = 0; i < iterations; i++) {
        const start = performance.now();
        const docs = unwrap(
          await appDb.getAll(col, {
            filter: { category: "cat-0" },
          }),
        );
        latencies.push(performance.now() - start);
        assertEq(docs.length, N / 10, "getAll 10% filter");
      }
      latencies.sort((a, b) => a - b);
      record(name, "getAll filter 10% p50", percentile(latencies, 50));
    }

    // ── getAll with filter (50% selectivity) ───────────────
    console.log(`  → getAll with broad filter (~50%)`);
    {
      const iterations = 10;
      const latencies: number[] = [];
      for (let i = 0; i < iterations; i++) {
        const start = performance.now();
        const docs = unwrap(
          await appDb.getAll(col, {
            filter: { active: true },
          }),
        );
        latencies.push(performance.now() - start);
        assertEq(docs.length, N / 2, "getAll 50% filter");
      }
      latencies.sort((a, b) => a - b);
      record(name, "getAll filter 50% p50", percentile(latencies, 50));
    }

    // ── getAll with orderBy ─────────────────────────────────
    console.log(`  → getAll with orderBy`);
    {
      const iterations = 10;
      const latencies: number[] = [];
      for (let i = 0; i < iterations; i++) {
        const start = performance.now();
        unwrap(
          await appDb.getAll(col, { orderBy: { value: OrderByType.ASC } }),
        );
        latencies.push(performance.now() - start);
      }
      latencies.sort((a, b) => a - b);
      record(name, `getAll orderBy p50 (${N} docs)`, percentile(latencies, 50));
    }

    // ── deleteAll performance ───────────────────────────────
    console.log(`  → deleteAll performance`);
    {
      unwrap(await appDb.schema.createCollection("delperf"));
      for (let i = 0; i < 500; i++) {
        unwrap(
          await appDb.insertOne("delperf", {
            id: `dp-${i}`,
            category: i < 250 ? "a" : "b",
          }),
        );
      }
      const start = performance.now();
      unwrap(await appDb.deleteAll("delperf", { filter: { category: "a" } }));
      const elapsed = performance.now() - start;
      const remaining = unwrap(await appDb.getAll("delperf"));
      assertEq(remaining.length, 250, "deleteAll remaining");
      record(name, "deleteAll 250/500 docs", elapsed);
      unwrap(await appDb.schema.dropCollection("delperf"));
    }

    // ── Subscription notification latency ───────────────────
    console.log(`  → subscription notification latency`);
    {
      unwrap(await appDb.insertOne(col, { id: "sub-perf", val: 0 }));
      const cursor = unwrap(await appDb.subscribeOne(col, "sub-perf"));

      const latencies: number[] = [];
      let resolveWait: () => void;

      cursor.each((_err: Error | null, change: SubscriptionChange) => {
        if (change == null) return;
        const now = performance.now();
        const newDoc = change.newDoc;
        if (newDoc?._sentAt != null) {
          const sentAt = newDoc._sentAt as number;
          latencies.push(now - sentAt);
        }
        if (resolveWait != null) resolveWait();
      });

      const iterations = 20;
      for (let i = 0; i < iterations; i++) {
        const waitPromise = new Promise<void>((r) => {
          resolveWait = r;
        });
        const sentAt = performance.now();
        unwrap(
          await appDb.updateOne(col, {
            id: "sub-perf",
            val: i + 1,
            _sentAt: sentAt,
          }),
        );
        await Promise.race([
          waitPromise,
          new Promise((r) => setTimeout(r, 500)),
        ]);
      }

      try {
        await cursor.close();
      } catch {
        /* ignore */
      }

      if (latencies.length > 0) {
        latencies.sort((a, b) => a - b);
        record(name, "subscription p50", percentile(latencies, 50));
        record(name, "subscription p95", percentile(latencies, 95));
      }

      unwrap(await appDb.deleteOne(col, "sub-perf"));
    }
  } finally {
    console.log(`  [teardown] closing ${name}`);
    try {
      await appData.close();
      await bazaar.close();
      await t.factory.closeAll();
    } catch (e) {
      console.error(`  teardown close failed:`, e);
    }
  }
}

async function main() {
  for (const t of testCases) {
    await runBackend(t);
  }
  const backends = testCases.map((t) => t.name);
  process.stdout.write("\n" + formatTable(backends) + "\n\n");
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});

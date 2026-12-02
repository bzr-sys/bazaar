/**
 * Cross-backend filter consistency tests.
 *
 * Defines filter test cases as { filter, docs, expectedIds } and runs them
 * against jsFilter (in-memory) and sqliteFilter (in-memory better-sqlite3)
 * to verify both backends produce identical results.
 */
// @ts-expect-error no declaration file for better-sqlite3
import Database from "better-sqlite3";
import { describe, it, expect } from "vitest";
import { getFilter, matchFilter } from "../db/filter/filter.ts";
import { createSqliteFilter } from "../db/filter/sqlite-filter.ts";

// ── SQLite helper ───────────────────────────────────────────────

const parseSqliteFilter = getFilter(
  createSqliteFilter({
    value: (key) => `JSON_EXTRACT(data, '$.${key}')`,
    json: (key) => `data, '$.${key}'`,
    typed: true,
  }),
);

function sqliteQuery(
  docs: Record<string, unknown>[],
  filter: Record<string, unknown>,
): string[] {
  const db = new Database(":memory:");
  db.exec(`CREATE TABLE t (data TEXT NOT NULL)`);
  const insert = db.prepare(`INSERT INTO t (data) VALUES (?)`);
  for (const doc of docs) {
    insert.run(JSON.stringify(doc));
  }
  const { sql, params } = parseSqliteFilter(filter);
  const rows = db.prepare(`SELECT data FROM t WHERE ${sql}`).all(...params);
  db.close();
  return (rows as { data: string }[])
    .map((r) => JSON.parse(r.data) as { id: string })
    .map((d) => d.id);
}

function jsQuery(
  docs: Record<string, unknown>[],
  filter: Record<string, unknown>,
): string[] {
  return docs
    .filter((doc) => matchFilter(doc, filter))
    .map((doc) => doc.id as string);
}

// ── Test cases ──────────────────────────────────────────────────

interface FilterTestCase {
  name: string;
  filter: Record<string, unknown>;
  docs: Record<string, unknown>[];
  expectedIds: string[];
}

const docs = [
  { id: "1", name: "Alice", age: 30, active: true, tags: ["admin", "user"] },
  { id: "2", name: "Bob", age: 20, active: false, tags: ["user"] },
  { id: "3", name: "Charlie", age: 40, active: true, tags: ["admin"] },
  { id: "4", name: "Alicia", age: 25, active: false, tags: [] },
];

const testCases: FilterTestCase[] = [
  // $eq
  {
    name: "$eq string",
    filter: { name: { $eq: "Alice" } },
    docs,
    expectedIds: ["1"],
  },
  {
    name: "$eq shorthand",
    filter: { name: "Bob" },
    docs,
    expectedIds: ["2"],
  },
  {
    name: "$eq number",
    filter: { age: { $eq: 30 } },
    docs,
    expectedIds: ["1"],
  },
  {
    name: "$eq boolean",
    filter: { active: { $eq: true } },
    docs,
    expectedIds: ["1", "3"],
  },

  // $ne
  {
    name: "$ne string",
    filter: { name: { $ne: "Alice" } },
    docs,
    expectedIds: ["2", "3", "4"],
  },
  {
    name: "$ne boolean",
    filter: { active: { $ne: true } },
    docs,
    expectedIds: ["2", "4"],
  },

  // $gt, $ge, $lt, $le
  {
    name: "$gt number",
    filter: { age: { $gt: 25 } },
    docs,
    expectedIds: ["1", "3"],
  },
  {
    name: "$ge number",
    filter: { age: { $ge: 25 } },
    docs,
    expectedIds: ["1", "3", "4"],
  },
  {
    name: "$lt number",
    filter: { age: { $lt: 25 } },
    docs,
    expectedIds: ["2"],
  },
  {
    name: "$le number",
    filter: { age: { $le: 25 } },
    docs,
    expectedIds: ["2", "4"],
  },

  // $contains
  {
    name: "$contains array element",
    filter: { tags: { $contains: "admin" } },
    docs,
    expectedIds: ["1", "3"],
  },
  {
    name: "$contains no match",
    filter: { tags: { $contains: "superadmin" } },
    docs,
    expectedIds: [],
  },

  // $containsAny
  {
    name: "$containsAny shares one value",
    filter: { tags: { $containsAny: ["admin", "guest"] } },
    docs,
    expectedIds: ["1", "3"],
  },
  {
    name: "$containsAny shares any of several values",
    filter: { tags: { $containsAny: ["user", "admin"] } },
    docs,
    expectedIds: ["1", "2", "3"],
  },
  {
    name: "$containsAny empty array matches nothing",
    filter: { tags: { $containsAny: [] } },
    docs,
    expectedIds: [],
  },

  // $in
  {
    name: "$in multiple values",
    filter: { name: { $in: ["Alice", "Charlie"] } },
    docs,
    expectedIds: ["1", "3"],
  },
  {
    name: "$in single value",
    filter: { name: { $in: ["Bob"] } },
    docs,
    expectedIds: ["2"],
  },

  // $startsWith
  {
    name: "$startsWith",
    filter: { name: { $startsWith: "Al" } },
    docs,
    expectedIds: ["1", "4"],
  },
  {
    name: "$startsWith no match",
    filter: { name: { $startsWith: "Zz" } },
    docs,
    expectedIds: [],
  },

  // $and / $or / $not
  {
    name: "$and explicit",
    filter: { $and: [{ active: true }, { age: { $gt: 35 } }] },
    docs,
    expectedIds: ["3"],
  },
  {
    name: "$or",
    filter: { $or: [{ name: "Alice" }, { name: "Bob" }] },
    docs,
    expectedIds: ["1", "2"],
  },
  {
    name: "$not",
    filter: { $not: { active: true } },
    docs,
    expectedIds: ["2", "4"],
  },
  {
    name: "implicit $and (multiple keys)",
    filter: { active: true, age: { $ge: 30 } },
    docs,
    expectedIds: ["1", "3"],
  },

  // Nested combinators
  {
    name: "nested $and inside $or",
    filter: {
      $or: [
        { $and: [{ active: true }, { age: { $lt: 35 } }] },
        { name: "Bob" },
      ],
    },
    docs,
    expectedIds: ["1", "2"],
  },
];

// ── Run tests ───────────────────────────────────────────────────

describe("Filter consistency: jsFilter vs sqliteFilter", () => {
  for (const tc of testCases) {
    describe(tc.name, () => {
      it("jsFilter matches expected", () => {
        expect(jsQuery(tc.docs, tc.filter).sort()).toEqual(
          [...tc.expectedIds].sort(),
        );
      });

      it("sqliteFilter matches expected", () => {
        expect(sqliteQuery(tc.docs, tc.filter).sort()).toEqual(
          [...tc.expectedIds].sort(),
        );
      });
    });
  }
});

import { describe, it, expect, beforeAll, afterAll } from "vitest";
import pg from "pg";
import { createPostgresTableDb } from "../db/table/postgres.ts";
import { migrateBazaar } from "../db/lifecycle/migrate.ts";
import { collectionNames } from "../db/names.ts";
import { hasDockerBackends, pgOpts } from "./helpers/db-cases.ts";

const schema = "contains_index_test";

describe.skipIf(!hasDockerBackends)("Postgres membership indexes", () => {
  const pool = new pg.Pool(pgOpts);
  const queries: { text: string; values: unknown[] }[] = [];
  // Keeps the SQL the TableDB runs
  const recorded = new Proxy(pool, {
    get(target, prop, receiver) {
      if (prop !== "query") return Reflect.get(target, prop, receiver);
      return (text: string, values: unknown[] = []) => {
        queries.push({ text, values });
        return target.query(text, values);
      };
    },
  });

  beforeAll(async () => {
    await pool.query(`DROP SCHEMA IF EXISTS ${schema} CASCADE`);
    await pool.query(`CREATE SCHEMA ${schema}`);
  });

  afterAll(async () => {
    await pool.query(`DROP SCHEMA IF EXISTS ${schema} CASCADE`);
    await pool.end();
  });

  it("finds a user's teams by index, not by reading every team", async () => {
    const db = createPostgresTableDb(schema, () => recorded);
    expect((await migrateBazaar(db)).success).toBe(true);

    queries.length = 0;
    const found = await db.query(collectionNames.teams, {
      where: {
        $or: [
          { admins: { $contains: "u1" } },
          { members: { $contains: "u1" } },
        ],
      },
    });
    expect(found.success).toBe(true);
    const select = queries.find((q) => q.text.startsWith("SELECT"))!;

    // With seq scans priced out, EXPLAIN shows whether an index serves it
    const client = await pool.connect();
    try {
      await client.query("SET enable_seqscan = off");
      const explained = await client.query(
        `EXPLAIN ${select.text}`,
        select.values,
      );
      const text = explained.rows.map((r) => r["QUERY PLAN"]).join("\n");
      expect(text).toContain("idx_teams_admins");
      expect(text).toContain("idx_teams_members");
    } finally {
      client.release();
    }
  });
});

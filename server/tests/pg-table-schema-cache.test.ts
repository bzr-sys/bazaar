import { describe, it, expect, beforeEach, afterAll } from "vitest";
import pg from "pg";
import { createPostgresTableDb } from "../db/table/postgres.ts";
import type { TableDB } from "../db/table/types.ts";
import { hasDockerBackends, pgOpts } from "./helpers/db-cases.ts";

const schema = "schema_cache_test";

describe.skipIf(!hasDockerBackends)("Postgres TableDB schema cache", () => {
  const pool = new pg.Pool(pgOpts);
  let introspections = 0;
  // Counts queries of information_schema, run on the pool
  const counted = new Proxy(pool, {
    get(target, prop, receiver) {
      if (prop !== "query") return Reflect.get(target, prop, receiver);
      return (...args: Parameters<pg.Pool["query"]>) => {
        if (String(args[0]).includes("information_schema")) introspections++;
        return (target.query as (...a: unknown[]) => unknown)(...args);
      };
    },
  });
  let db: TableDB;

  beforeEach(async () => {
    await pool.query(`DROP SCHEMA IF EXISTS ${schema} CASCADE`);
    await pool.query(`CREATE SCHEMA ${schema}`);
    db = createPostgresTableDb(schema, () => counted);
    await db.schema.createTable("tasks", [
      { name: "title", type: "string", required: true },
      { name: "done", type: "boolean", default: false },
    ]);
  });

  afterAll(async () => {
    await pool.query(`DROP SCHEMA IF EXISTS ${schema} CASCADE`);
    await pool.end();
  });

  it("introspects a table once", async () => {
    const id = (await db.insert("tasks", { title: "a" })).value!;
    introspections = 0;
    await db.getById("tasks", id);
    await db.query("tasks", { where: { done: false } });
    await db.update("tasks", id, { done: true });
    await db.count("tasks");
    await db.delete("tasks", id);
    expect(introspections).toBe(0);
  });

  it("sees its own schema changes", async () => {
    const id = (await db.insert("tasks", { title: "a" })).value!;

    await db.schema.addColumn("tasks", { name: "due", type: "string" });
    await db.update("tasks", id, { due: "today" });
    expect((await db.getById("tasks", id)).value).toMatchObject({
      due: "today",
    });

    await db.schema.renameColumn("tasks", "due", "when");
    expect((await db.getById("tasks", id)).value).toMatchObject({
      when: "today",
    });

    await db.schema.alterColumn("tasks", "when", { default: "never" });
    const id2 = (await db.insert("tasks", { title: "b" })).value!;
    expect((await db.getById("tasks", id2)).value).toMatchObject({
      when: "never",
    });

    await db.schema.removeColumn("tasks", "when");
    const refused = await db.insert("tasks", { title: "c", when: "x" });
    expect(refused.success).toBe(false);
    expect(refused.error?.message).toMatch(/when/);

    await db.schema.dropTable("tasks");
    const gone = await db.getById("tasks", id);
    expect(gone.success).toBe(false);
    expect(gone.error?.type).toBe("COLLECTION_NOT_FOUND");
  });
});

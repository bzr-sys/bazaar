import { describe, it, expect, vi } from "vitest";
import Database from "better-sqlite3";
import { createSqliteCollectionDb } from "../db/collection/sqlite.ts";

describe("SQLite CollectionDB statements", () => {
  it("prepares each statement once", async () => {
    const raw = new Database(":memory:");
    const db = createSqliteCollectionDb("statements", raw);
    await db.schema.createCollection("c");
    await db.insertOne("c", { id: "a", n: 0 });
    const prepare = vi.spyOn(raw, "prepare");
    for (let i = 1; i <= 3; i++) {
      await db.getOne("c", "a");
      await db.updateOne("c", { id: "a", n: i });
      await db.getAll("c", { filter: { n: i } });
    }
    // SELECT by id, UPDATE, the filtered SELECT (insertOne prepared the rest)
    expect(prepare).toHaveBeenCalledTimes(3);
    raw.close();
  });

  it("works on a collection dropped and created again", async () => {
    const raw = new Database(":memory:");
    const db = createSqliteCollectionDb("statements", raw);
    await db.schema.createCollection("c");
    await db.insertOne("c", { id: "a" });
    await db.schema.dropCollection("c");
    expect((await db.getOne("c", "a")).error?.type).toBe(
      "COLLECTION_NOT_FOUND",
    );

    await db.schema.createCollection("c");
    await db.insertOne("c", { id: "b" });
    expect((await db.getAll("c")).value).toEqual([{ id: "b" }]);
    raw.close();
  });
});

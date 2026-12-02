import fs from "fs";
import os from "os";
import path from "path";

import { getSqliteDbFactory } from "../db/factory/sqlite.ts";
import { storageBytes } from "../utils/space.ts";
import { unwrap } from "../types/result.ts";

describe("SQLite factory (file-based)", () => {
  let dir: string;

  beforeEach(() => {
    dir = fs.mkdtempSync(path.join(os.tmpdir(), "bzr-sqlite-factory-"));
  });
  afterEach(() => {
    fs.rmSync(dir, { recursive: true, force: true });
  });

  test("list includes databases that are no longer open", async () => {
    const factory = getSqliteDbFactory({ path: dir + "/" });
    const db = await factory.openCollection("user1_app1");
    unwrap(await db.schema.createCollection("notes"));
    await factory.closeAll();

    const fresh = getSqliteDbFactory({ path: dir + "/" });
    expect(await fresh.list()).toEqual(["user1_app1"]);
  });

  test("getStats reports the file size", async () => {
    const factory = getSqliteDbFactory({ path: dir + "/" });
    const db = await factory.openCollection("user1_app1");
    unwrap(await db.schema.createCollection("notes"));
    unwrap(await db.insertOne("notes", { id: "1", text: "hello" }));

    expect(storageBytes(await db.getStats?.())).toBeGreaterThan(0);
    await factory.closeAll();
  });
});

describe("storageBytes", () => {
  test("reads SQL backend stats", () => {
    expect(storageBytes({ storageBytes: 42 })).toBe(42);
  });

  test("treats missing stats as zero", () => {
    expect(storageBytes(undefined)).toBe(0);
    expect(storageBytes([])).toBe(0);
  });
});

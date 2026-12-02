import { describe, it, expect, beforeAll, beforeEach } from "vitest";
import {
  createTestClient,
  uniqueCollectionName,
  type TestClient,
} from "./setup/test-client";

describe("Tables API", () => {
  let client: TestClient;

  beforeAll(async () => {
    client = await createTestClient();
  }, 15000);

  describe("DDL", () => {
    it("should create a table", async () => {
      const name = uniqueCollectionName("tbl_create");
      await client.bzr.tables.create(name, [
        { name: "title", type: "string", required: true },
      ]);
      const list = await client.bzr.tables.list();
      expect(list).toContain(name);
    });

    it("should list tables", async () => {
      const name = uniqueCollectionName("tbl_list");
      await client.bzr.tables.create(name, [{ name: "title", type: "string" }]);
      const list = await client.bzr.tables.list();
      expect(Array.isArray(list)).toBe(true);
      expect(list).toContain(name);
    });

    it("should drop a table", async () => {
      const name = uniqueCollectionName("tbl_drop");
      await client.bzr.tables.create(name, [{ name: "title", type: "string" }]);

      let list = await client.bzr.tables.list();
      expect(list).toContain(name);

      await client.bzr.tables.drop(name);
      list = await client.bzr.tables.list();
      expect(list).not.toContain(name);
    });

    it("should describe a table", async () => {
      const name = uniqueCollectionName("tbl_desc");
      await client.bzr.tables.create(name, [
        { name: "title", type: "string", required: true },
        { name: "count", type: "number" },
        { name: "active", type: "boolean", default: true },
      ]);

      const columns = await client.bzr.tables.describe(name);
      expect(columns).toEqual(
        expect.arrayContaining([
          expect.objectContaining({
            name: "title",
            type: "string",
            required: true,
          }),
          expect.objectContaining({ name: "count", type: "number" }),
          expect.objectContaining({
            name: "active",
            type: "boolean",
            default: true,
          }),
        ]),
      );
    });
  });

  describe("Schema Migration", () => {
    let tableName: string;

    beforeEach(async () => {
      tableName = uniqueCollectionName("tbl_migrate");
      await client.bzr.tables.create(tableName, [
        { name: "title", type: "string", required: true },
        { name: "count", type: "number" },
      ]);
    });

    it("should add a column", async () => {
      await client.bzr.tables.addColumn(tableName, {
        name: "active",
        type: "boolean",
        default: false,
      });

      const columns = await client.bzr.tables.describe(tableName);
      const activeCol = columns.find((c) => c.name === "active");
      expect(activeCol).toBeDefined();
      expect(activeCol!.type).toBe("boolean");
      expect(activeCol!.default).toBe(false);
    });

    it("should remove a column", async () => {
      await client.bzr.tables.removeColumn(tableName, "count");

      const columns = await client.bzr.tables.describe(tableName);
      const names = columns.map((c) => c.name);
      expect(names).not.toContain("count");
      expect(names).toContain("title");
    });

    it("should rename a column", async () => {
      await client.bzr.tables.renameColumn(tableName, "count", "amount");

      const columns = await client.bzr.tables.describe(tableName);
      const names = columns.map((c) => c.name);
      expect(names).not.toContain("count");
      expect(names).toContain("amount");
    });

    it("should alter a column", async () => {
      await client.bzr.tables.alterColumn(tableName, "count", {
        type: "string",
        default: "0",
      });

      const columns = await client.bzr.tables.describe(tableName);
      const countCol = columns.find((c) => c.name === "count");
      expect(countCol).toBeDefined();
      expect(countCol!.type).toBe("string");
      expect(countCol!.default).toBe("0");
    });
  });
});

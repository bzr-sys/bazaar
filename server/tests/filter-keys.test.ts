import { filterError, getFilter, jsFilter } from "../db/filter/filter.ts";
import { orderByError } from "../db/order.ts";
import { maxFieldKeyLength } from "../db/fields.ts";
import { getAllDbCases } from "./helpers/db-cases.ts";
import { unwrap } from "../types/result.ts";
import type { CollectionDB } from "../db/collection/types.ts";
import type { DBFactory } from "../db/factory/types.ts";

// A key that closes the JSON path and the AND around it if put into SQL as is
const breakout = "v') = ?)) OR ((1=1 OR JSON_EXTRACT(data, '$.v";

for (const t of getAllDbCases()) {
  describe(`Filter keys are field names, never SQL – ${t.name}`, () => {
    const factory: DBFactory = t.factory;
    let db: CollectionDB;

    beforeEach(async () => {
      db = await factory.openCollection("filter_keys");
      unwrap(await db.schema.createCollection("c"));
      unwrap(await db.insertOne("c", { id: "mine", owner: "alice", v: 1 }));
      unwrap(await db.insertOne("c", { id: "theirs", owner: "bob", v: 2 }));
    });

    afterEach(async () => {
      await db.close();
      await factory.drop("filter_keys");
    });

    const ids = async (filter: Record<string, unknown>) =>
      unwrap(await db.getAll("c", { filter })).map((d) => d.id);

    it("a key can't widen an ANDed filter", async () => {
      // Both orders: the scoped DB puts the caller's filter first
      expect(
        await ids({ $and: [{ owner: "alice" }, { [breakout]: 5 }] }),
      ).toEqual([]);
      expect(
        await ids({ $and: [{ [breakout]: 5 }, { owner: "alice" }] }),
      ).toEqual([]);
    });

    it("reads keys with quotes and backslashes as names", async () => {
      unwrap(
        await db.insertOne("c", {
          id: "odd",
          "x'": 1,
          'q"q': 2,
          "b\\s": 3,
        }),
      );
      expect(await ids({ "x'": 1 })).toEqual(["odd"]);
      expect(await ids({ 'q"q': 2 })).toEqual(["odd"]);
      expect(await ids({ "b\\s": 3 })).toEqual(["odd"]);
    });

    it("sorts and deletes by such keys without an error", async () => {
      const sorted = await db.getAll("c", { orderBy: { "x'": "asc" } });
      expect(sorted.success).toBe(true);
      unwrap(await db.deleteAll("c", { filter: { "x'": 1 } }));
      expect(await ids({})).toEqual(expect.arrayContaining(["mine", "theirs"]));
    });
  });
}

describe("Long filter and orderBy keys", () => {
  // Brackets are what makes the path's regex quadratic
  const long = "[1]".repeat(100) + "x";
  const atLimit = "a".repeat(maxFieldKeyLength);

  it("refuses a key over the limit, top level or nested", () => {
    const message = `filter: a key can be at most ${maxFieldKeyLength} characters`;
    expect(filterError({ [long]: 1 })).toBe(message);
    expect(filterError({ $and: [{ [long]: 1 }] })).toBe(
      `filter.$and[0]: a key can be at most ${maxFieldKeyLength} characters`,
    );
    expect(orderByError({ [long]: "asc" })).toBe(
      `orderBy: a key can be at most ${maxFieldKeyLength} characters`,
    );
  });

  it("takes a key at the limit", () => {
    expect(filterError({ [atLimit]: 1 })).toBeNull();
    expect(orderByError({ [atLimit]: "asc" })).toBeNull();
  });

  it("a 1 MB key is refused at once", () => {
    const huge = "[1]".repeat(350_000) + "x";
    const start = Date.now();
    expect(filterError({ [huge]: 1 })).toContain("at most");
    expect(Date.now() - start).toBeLessThan(100);
  });

  it("a compiled filter doesn't parse its keys again on each document", () => {
    // About 1 MB: what a socket message holds
    const ors = Array.from({ length: 3700 }, (_, i) => ({
      [("k" + i + ".a").padEnd(maxFieldKeyLength - 1, ".a")]: i,
    }));
    const predicate = getFilter(jsFilter)({ $or: ors });
    const start = Date.now();
    for (let i = 0; i < 10; i++) predicate({ id: "d" });
    // Parsing every key on each call took about 120 ms per call
    expect(Date.now() - start).toBeLessThan(100);
  });
});

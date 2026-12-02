/**
 * Every backend selects exactly what the reference model (`jsFilter`)
 * selects, for random documents and filters (ARCHITECTURE.md → Filters).
 */
import * as fc from "fast-check";
import type { ColumnDef, FilterObject } from "@bzr/bazaar-types";
import { getAllDbCases, getTableDbCases } from "./helpers/db-cases.ts";
import { getFilter, jsFilter } from "../db/filter/filter.ts";
import { unwrap } from "../types/result.ts";
import type { CollectionDB } from "../db/collection/types.ts";
import type { TableDB } from "../db/table/types.ts";

const model = getFilter(jsFilter);
const NUM_RUNS = 200;

type Filter = FilterObject;

/** Filters built from `leaf`, nested with $and, $or and $not. */
const arbFilter = (leaf: fc.Arbitrary<Filter>) =>
  fc.letrec<{ filter: Filter }>((tie) => ({
    filter: fc.oneof(
      { depthSize: "small", withCrossShrink: true },
      leaf,
      fc
        .array(tie("filter"), { maxLength: 3 })
        .map((filters) => ({ $and: filters })),
      fc
        .array(tie("filter"), { maxLength: 3 })
        .map((filters) => ({ $or: filters })),
      tie("filter").map((filter) => ({ $not: filter })),
    ),
  })).filter;

const op = <T>(ops: string[], arb: fc.Arbitrary<T>) =>
  fc.tuple(fc.constantFrom(...ops), arb);

// ── Collections ────────────────────────────────────────────────

// Few distinct values, so filters often hit
const arbNumber = fc.constantFrom(-1, 0, 1, 2, 0.5);
const arbString = fc.constantFrom("", "a", "ab", "B", "1");
const arbValue = fc.oneof(arbNumber, arbString, fc.boolean());
const arbScalar = fc.oneof(arbValue, fc.constant(null));
const arbJson: fc.Arbitrary<unknown> = fc.oneof(
  arbScalar,
  fc.array(arbValue, { maxLength: 3 }),
  fc.record({ x: arbScalar }, { requiredKeys: [] }),
);

const arbDoc = fc.record(
  { a: arbJson, b: arbJson, t: fc.array(arbValue, { maxLength: 3 }) },
  { requiredKeys: [] },
);

const arbDocLeaf = fc
  .tuple(
    fc.constantFrom("a", "b", "t", "a.x", "t[0]"),
    fc.oneof(
      arbScalar.map((v) => ["", v] as const),
      op(["$eq", "$ne"], arbScalar),
      op(["$gt", "$ge", "$lt", "$le"], fc.oneof(arbNumber, arbString)),
      op(["$in"], fc.array(arbScalar, { maxLength: 3 })),
      op(["$contains"], arbValue),
      op(["$containsAny"], fc.array(arbValue, { maxLength: 2 })),
      op(["$startsWith"], fc.constantFrom("", "a", "A", "1")),
    ),
  )
  // "" is the shorthand { key: value }
  .map(([key, [o, v]]) => ({ [key]: o === "" ? v : { [o]: v } }) as Filter);

for (const t of getAllDbCases()) {
  describe(`Collection filters select what the model selects – ${t.name}`, () => {
    let db: CollectionDB;

    beforeAll(async () => {
      db = await t.factory.openCollection("filter_equivalence");
      unwrap(await db.schema.createCollection("c"));
    });

    afterAll(async () => {
      await db.close();
      await t.factory.drop("filter_equivalence");
    });

    it("getAll", async () => {
      await fc.assert(
        fc.asyncProperty(
          fc.array(arbDoc, { maxLength: 8 }),
          arbFilter(arbDocLeaf),
          async (docs, filter) => {
            unwrap(await db.deleteAll("c", {}));
            const withIds = docs.map((d, i) => ({ ...d, id: `d${i}` }));
            for (const d of withIds) unwrap(await db.insertOne("c", d));

            const expected = withIds.filter(model(filter)).map((d) => d.id);
            const got = unwrap(await db.getAll("c", { filter }));
            expect(got.map((d) => d.id).sort()).toEqual(expected.sort());
          },
        ),
        { numRuns: NUM_RUNS },
      );
    });
  });
}

// ── Tables ─────────────────────────────────────────────────────

const columns: ColumnDef[] = [
  { name: "s", type: "string" },
  { name: "n", type: "number" },
  { name: "f", type: "boolean" },
  { name: "d", type: "datetime" },
  { name: "j", type: "json" },
];

const arbDate = fc.constantFrom(
  "2024-01-01T00:00:00.000Z",
  "2024-06-01T12:00:00.000Z",
);
const orNull = <T>(arb: fc.Arbitrary<T>) => fc.oneof(arb, fc.constant(null));

const arbRow = fc.record({
  s: orNull(arbString),
  n: orNull(arbNumber),
  f: orNull(fc.boolean()),
  d: orNull(arbDate),
  j: orNull(fc.array(arbValue, { maxLength: 3 })),
});

const arbRowLeaf = fc
  .oneof(
    fc.tuple(
      fc.constant("s"),
      fc.oneof(
        op(["$eq", "$ne"], orNull(arbString)),
        op(["$gt", "$ge", "$lt", "$le", "$startsWith"], arbString),
        op(["$in"], fc.array(orNull(arbString), { maxLength: 3 })),
      ),
    ),
    fc.tuple(
      fc.constant("n"),
      fc.oneof(
        op(["$eq", "$ne"], orNull(arbNumber)),
        op(["$gt", "$ge", "$lt", "$le"], arbNumber),
        op(["$in"], fc.array(orNull(arbNumber), { maxLength: 3 })),
      ),
    ),
    fc.tuple(
      fc.constant("f"),
      fc.oneof(
        op(["$eq", "$ne"], orNull(fc.boolean())),
        op(["$in"], fc.array(orNull(fc.boolean()), { maxLength: 2 })),
      ),
    ),
    fc.tuple(
      fc.constant("d"),
      fc.oneof(
        op(["$eq", "$ne"], orNull(arbDate)),
        op(["$gt", "$ge", "$lt", "$le"], arbDate),
      ),
    ),
    fc.tuple(
      fc.constant("j"),
      fc.oneof(
        op(["$eq", "$ne"], fc.constant(null)),
        op(["$contains"], arbValue),
        op(["$containsAny"], fc.array(arbValue, { maxLength: 2 })),
      ),
    ),
  )
  .map(([key, [o, v]]): Filter => ({ [key]: { [o]: v } }));

/** Rows as the model sees them: datetimes as ISO strings. */
const plain = (row: Record<string, unknown>) =>
  JSON.parse(JSON.stringify(row)) as Record<string, unknown>;

for (const t of getTableDbCases()) {
  describe(`Table filters select what the model selects – ${t.name}`, () => {
    let db: TableDB;

    beforeAll(async () => {
      db = await t.factory.openTable("filter_equivalence_t");
      unwrap(await db.schema.createTable("r", columns));
    });

    afterAll(async () => {
      await db.close();
      await t.factory.drop("filter_equivalence_t");
    });

    it("query", async () => {
      await fc.assert(
        fc.asyncProperty(
          fc.array(arbRow, { maxLength: 8 }),
          arbFilter(arbRowLeaf),
          async (rows, filter) => {
            unwrap(await db.deleteWhere("r", {}));
            const withIds = rows.map((r, i) => ({ ...r, id: `r${i}` }));
            for (const r of withIds) unwrap(await db.insert("r", r));

            const expected = withIds
              .filter((r) => model(filter)(plain(r)))
              .map((r) => r.id);
            const got = unwrap(
              await db.query<{ id: string }>("r", { where: filter }),
            );
            expect(got.map((r) => r.id).sort()).toEqual(expected.sort());
          },
        ),
        { numRuns: NUM_RUNS },
      );
    });

    it("refuses filters that don't fit the columns", async () => {
      for (const [where, message] of [
        [{ nope: 1 }, "filter.nope: no column nope"],
        [{ n: "1" }, 'filter.n: "1" isn\'t a number (column n is number)'],
        [{ f: { $gt: 1 } }, "filter.f: $gt doesn't apply to boolean columns"],
        [{ j: { $eq: 1 } }, "filter.j: json columns only compare to null"],
        [{ s: { $gte: "a" } }, "filter.s.$gte: unknown operator"],
      ] as const) {
        const res = await db.query("r", { where });
        expect(res.success ? null : res.error).toEqual({
          type: "INVALID_QUERY",
          message,
        });
      }
    });
  });
}

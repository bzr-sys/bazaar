/**
 * The DB spec (rules.ts), checked: random call sequences (fast-check
 * commands) on every backend at once and on the model, each answer
 * compared; subscriptions' changes compared at the end, and replayed.
 * Column changes and indexes are compared with the mock; migrations from
 * random older schemas with a fresh migration.
 */
import * as fc from "fast-check";
import type { ColumnDef, ColumnType } from "@bzr/bazaar-types";
import { describe, expect, it } from "vitest";
import { bazaarTableSchemas } from "../../bazaar/schemas.ts";
import type { CollectionDB } from "../../db/collection/types.ts";
import type { TableDB } from "../../db/table/types.ts";
import { collectionNames } from "../../db/names.ts";
import { migrateAppDB, migrateBazaar } from "../../db/lifecycle/migrate.ts";
import { unwrap, type Result } from "../../types/result.ts";
import type { DbError } from "../../types/db-error.ts";
import { getTableDbCases, type TestCase } from "../helpers/db-cases.ts";
import { Model, type Answer } from "./model.ts";
import { rules } from "./rules.ts";

const RUNS = Number(process.env.SPEC_RUNS) || 25;
const STEPS = 40;
const UUID = /[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/g;
const backends = getTableDbCases();

/** A value as compared: JSON, generated IDs masked */
const shown = (v: unknown) =>
  JSON.parse(JSON.stringify(v ?? null).replace(UUID, "<id>")) as unknown;

/** Wait for changes to reach subscribers (Postgres notifies asynchronously) */
const settle = () => new Promise((r) => setTimeout(r, 50));

type Change = { oldDoc: unknown; newDoc: unknown };
interface Backend {
  name: string;
  c: CollectionDB;
  t: TableDB;
  changes: Map<string, Change[]>;
}
type Real = Backend[];

function answer(r: Result<unknown, DbError>) {
  return r.success
    ? { value: shown(r.value) }
    : { error: r.error.type, message: r.error.message };
}

/** One call, on the model and every backend */
/** The model, if the calls have one */
type World = { m: Model | null };

class Call implements fc.AsyncCommand<World, Real> {
  constructor(
    readonly label: string,
    readonly model: ((m: Model) => Answer) | null,
    readonly real: (b: Backend) => Promise<Result<unknown, DbError>>,
  ) {}
  check = () => true;
  /** No model `m`: compared with the first backend only */
  async run({ m }: World, real: Real) {
    const want = this.model != null && m != null ? shown(this.model(m)) : null;
    const got: ReturnType<typeof answer>[] = [];
    for (const b of real) got.push(answer(await this.real(b)));
    for (const [i, b] of real.entries()) {
      const g = got[i]!;
      if (want != null) {
        const loose = "error" in g ? { error: g.error } : g;
        expect(loose, `${b.name}: ${this.label}`).toEqual(want);
      }
      // Which of several clashing unique indexes is named isn't set
      const either = (x: typeof g) =>
        "error" in x && x.error === "DUPLICATE_VALUE" ? { error: x.error } : x;
      expect(either(g), `${b.name} as ${real[0]!.name}: ${this.label}`).toEqual(
        either(got[0]!),
      );
    }
  }
  toString = () => this.label;
}

// ── Values ─────────────────────────────────────────────────────

const arbString = fc.constantFrom("", "a", "ab", "B", "1", "é");
const arbNumber = fc.constantFrom(-1, 0, 1, 2, 1.5);
const arbDate = fc.constantFrom(
  "2024-01-01T00:00:00.000Z",
  "2024-06-01",
  "2024-06-01T12:00:00+02:00",
);
const arbScalar = fc.oneof(
  arbString,
  arbNumber,
  fc.boolean(),
  fc.constant(null),
);
const arbJson: fc.Arbitrary<unknown> = fc.oneof(
  arbScalar,
  fc.array(arbScalar, { maxLength: 3 }),
  fc.record({ x: arbScalar }, { requiredKeys: [] }),
);
const arbId = fc.constantFrom("a", "b", "c");
const arbOffset = fc.oneof(
  fc.constant(undefined),
  fc.integer({ min: 0, max: 5 }),
  fc.constantFrom(-1, 1.5),
);

// ── Collections ────────────────────────────────────────────────

const C = "c";
/** Starts missing */
const D = "d";
const arbColl = fc.constantFrom(C, C, C, D);
const fields = ["n", "s", "o.x", "t", "t[0]", "id"];
const arbDoc = fc.record(
  {
    n: arbJson,
    s: arbJson,
    o: arbJson,
    t: fc.array(arbScalar, { maxLength: 3 }),
  },
  { requiredKeys: [] },
);
const arbFilter = fc.oneof(
  fc.constant(undefined),
  fc.tuple(fc.constantFrom(...fields), arbScalar).map(([k, v]) => ({ [k]: v })),
  fc
    .tuple(
      fc.constantFrom(...fields),
      fc.constantFrom("$gt", "$le", "$ne", "$in", "$contains"),
      fc.oneof(arbString, arbNumber, fc.array(arbScalar, { maxLength: 2 })),
    )
    .map(([k, o, v]) => ({ [k]: { [o]: v } })),
  fc.constantFrom(
    { n: { $gte: 1 } },
    { s: [1] },
    { $or: [{ n: 1 }, { s: "a" }] },
  ),
);
const arbOrderBy = fc.oneof(
  fc.constant(undefined),
  fc.dictionary(fc.constantFrom(...fields), fc.constantFrom("asc", "desc"), {
    maxKeys: 2,
  }),
  fc.constant({ n: "up" }),
);
const j = JSON.stringify;

const collectionCalls: fc.Arbitrary<Call>[] = [
  fc.tuple(arbColl, arbId, arbDoc).map(
    ([c, id, doc]) =>
      new Call(
        `insertOne ${c} ${id} ${j(doc)}`,
        (m) => m.insertOne(c, { ...doc, id }),
        (b) => b.c.insertOne(c, { ...doc, id }),
      ),
  ),
  // Often no change at all
  fc.tuple(arbColl, arbId, fc.oneof(arbDoc, fc.constant({}))).map(
    ([c, id, doc]) =>
      new Call(
        `updateOne ${c} ${id} ${j(doc)}`,
        (m) => m.updateOne(c, { ...doc, id }),
        (b) => b.c.updateOne(c, { ...doc, id }),
      ),
  ),
  fc.tuple(arbColl, arbId, arbDoc).map(
    ([c, id, doc]) =>
      new Call(
        `replaceOne ${c} ${id} ${j(doc)}`,
        (m) => m.replaceOne(c, { ...doc, id }),
        (b) => b.c.replaceOne(c, { ...doc, id }),
      ),
  ),
  fc.tuple(arbColl, arbId).map(
    ([c, id]) =>
      new Call(
        `deleteOne ${c} ${id}`,
        (m) => m.deleteOne(c, id),
        (b) => b.c.deleteOne(c, id),
      ),
  ),
  fc.tuple(arbColl, arbFilter).map(
    ([c, filter]) =>
      new Call(
        `deleteAll ${c} ${j(filter)}`,
        (m) => m.deleteAll(c, filter),
        (b) => b.c.deleteAll(c, { filter } as never),
      ),
  ),
  fc.tuple(arbColl, arbId).map(
    ([c, id]) =>
      new Call(
        `getOne ${c} ${id}`,
        (m) => m.getOne(c, id),
        (b) => b.c.getOne(c, id),
      ),
  ),
  fc.tuple(arbColl, fc.array(arbId, { maxLength: 3 })).map(
    ([c, ids]) =>
      new Call(
        `getMany ${c} ${ids}`,
        (m) => m.getMany(c, ids),
        (b) => b.c.getMany(c, ids),
      ),
  ),
  fc
    .tuple(
      arbColl,
      fc.record({
        filter: arbFilter,
        orderBy: arbOrderBy,
        startOffset: arbOffset,
        endOffset: arbOffset,
      }),
    )
    .map(
      ([c, q]) =>
        new Call(
          `getAll ${c} ${j(q)}`,
          (m) => m.getAll(c, q as never),
          (b) => b.c.getAll(c, q as never),
        ),
    ),
  fc.constant(
    new Call(
      `createCollection ${D}`,
      (m) => m.createCollection(D),
      (b) => b.c.schema.createCollection(D),
    ),
  ),
  fc.constant(
    new Call(
      `dropCollection ${D}`,
      (m) => m.dropCollection(D),
      (b) => b.c.schema.dropCollection(D),
    ),
  ),
  fc.constant(
    new Call(
      "listCollections",
      (m) => m.listCollections(),
      (b) => b.c.schema.listCollections(),
    ),
  ),
];

// ── The table ──────────────────────────────────────────────────

const T = "t";
const names = ["s", "n", "f", "d", "j", "x"];
const types: ColumnType[] = ["string", "number", "boolean", "datetime", "json"];
const arbName = fc.constantFrom(...names);
const arbValue = fc.oneof(arbScalar, arbDate, arbJson);
/** Values that fit the start columns, so most writes go through */
const fitting = {
  s: arbString,
  n: arbNumber,
  f: fc.boolean(),
  d: arbDate,
  j: arbJson,
  r: arbString,
};
const arbRow = fc.oneof(
  { weight: 4, arbitrary: fc.record(fitting, { requiredKeys: [] }) },
  fc.dictionary(arbName, arbValue, { maxKeys: 4 }),
);
const arbColumn: fc.Arbitrary<ColumnDef> = fc
  .record(
    {
      name: arbName,
      type: fc.constantFrom(...types),
      required: fc.boolean(),
      default: arbValue,
    },
    { requiredKeys: ["name", "type"] },
  )
  .map((c) => c as ColumnDef);
const arbWhere = fc.oneof(
  fc.constant(undefined),
  ...Object.entries(fitting).map(([k, v]) =>
    fc
      .tuple(fc.constantFrom("", "$ne", "$gt"), v)
      .map(([o, x]) => ({ [k]: o === "" ? x : { [o]: x } })),
  ),
  fc
    .tuple(fc.constantFrom(...names, "id"), arbValue)
    .map(([k, v]) => ({ [k]: v })),
  fc
    .tuple(
      arbName,
      fc.constantFrom(
        "$gt",
        "$ne",
        "$in",
        "$startsWith",
        "$contains",
        "$containsAny",
      ),
      fc.oneof(arbValue, fc.array(arbScalar, { maxLength: 2 })),
    )
    .map(([k, o, v]) => ({ [k]: { [o]: v } })),
);
const startColumns: ColumnDef[] = [
  { name: "s", type: "string" },
  { name: "n", type: "number", default: 0 },
  { name: "f", type: "boolean" },
  { name: "d", type: "datetime" },
  { name: "j", type: "json" },
  { name: "r", type: "string", required: true, default: "r" },
];

const tableCalls: fc.Arbitrary<Call>[] = [
  fc.tuple(arbId, arbRow).map(
    ([id, row]) =>
      new Call(
        `insert ${id} ${j(row)}`,
        (m) => m.insert({ ...row, id }),
        (b) => b.t.insert(T, { ...row, id }),
      ),
  ),
  fc.array(fc.tuple(arbId, arbRow), { maxLength: 3 }).map((rows) => {
    const withIds = rows.map(([id, r]) => ({ ...r, id }));
    return new Call(
      `insertMany ${j(withIds)}`,
      (m) => m.insertMany(withIds),
      (b) => b.t.insertMany(T, withIds),
    );
  }),
  fc.tuple(arbId, arbRow).map(
    ([id, row]) =>
      new Call(
        `update ${id} ${j(row)}`,
        (m) => m.update(id, row),
        (b) => b.t.update(T, id, row),
      ),
  ),
  fc.tuple(arbId, arbRow).map(
    ([id, row]) =>
      new Call(
        `upsert ${id} ${j(row)}`,
        (m) => m.upsert({ ...row, id }),
        (b) => b.t.upsert(T, { ...row, id }),
      ),
  ),
  arbId.map(
    (id) =>
      new Call(
        `delete ${id}`,
        (m) => m.delete(id),
        (b) => b.t.delete(T, id),
      ),
  ),
  arbWhere.map(
    (where) =>
      new Call(
        `deleteWhere ${j(where)}`,
        (m) => m.deleteWhere(where),
        (b) => b.t.deleteWhere(T, { where } as never),
      ),
  ),
  arbId.map(
    (id) =>
      new Call(
        `getById ${id}`,
        (m) => m.getById(id),
        (b) => b.t.getById(T, id),
      ),
  ),
  fc
    .record(
      {
        where: arbWhere,
        orderBy: fc.dictionary(
          fc.constantFrom(...names, "id"),
          fc.constantFrom("asc", "desc"),
          { maxKeys: 2 },
        ),
        select: fc.array(fc.constantFrom(...names, "id"), { maxLength: 2 }),
        limit: arbOffset,
        offset: arbOffset,
      },
      { requiredKeys: [] },
    )
    .map(
      (q) =>
        new Call(
          `query ${j(q)}`,
          (m) => m.query(q as never),
          (b) => b.t.query(T, q as never),
        ),
    ),
  arbWhere.map(
    (where) =>
      new Call(
        `count ${j(where)}`,
        (m) => m.count(where),
        (b) => b.t.count(T, { where } as never),
      ),
  ),
  fc.constant(
    new Call(
      "describeTable",
      (m) => m.describeTable(),
      (b) => b.t.schema.describeTable(T),
    ),
  ),
  arbColumn.map(
    (col) =>
      new Call(
        `addColumn ${j(col)}`,
        (m) => m.addColumn(col),
        (b) => b.t.schema.addColumn(T, col),
      ),
  ),
  arbName.map(
    (n) =>
      new Call(
        `removeColumn ${n}`,
        (m) => m.removeColumn(n),
        (b) => b.t.schema.removeColumn(T, n),
      ),
  ),
  fc.tuple(arbName, arbName).map(
    ([a, z]) =>
      new Call(
        `renameColumn ${a} ${z}`,
        (m) => m.renameColumn(a, z),
        (b) => b.t.schema.renameColumn(T, a, z),
      ),
  ),
  fc.constant(
    new Call(
      "query of a missing table",
      () => ({ error: "COLLECTION_NOT_FOUND" }),
      (b) => b.t.query("missing"),
    ),
  ),
];

/** Column changes and indexes: compared with the mock (rules.alter) */
const alterCalls: fc.Arbitrary<Call>[] = [
  fc
    .tuple(
      arbName,
      fc.record(
        {
          type: fc.constantFrom(...types),
          required: fc.boolean(),
          default: fc.oneof(arbValue, fc.constant(null)),
        },
        { requiredKeys: [] },
      ),
    )
    .map(
      ([n, changes]) =>
        new Call(`alterColumn ${n} ${j(changes)}`, null, (b) =>
          b.t.schema.alterColumn(T, n, changes as Partial<ColumnDef>),
        ),
    ),
  fc
    .tuple(fc.array(arbName, { minLength: 1, maxLength: 2 }), fc.boolean())
    .map(
      ([cols, unique]) =>
        new Call(`createIndex ${cols} ${unique}`, null, (b) =>
          b.t.schema.createIndex(T, cols.join("_") + unique, cols, { unique }),
        ),
    ),
];

/** Collections, then the table; inserts weigh more, so reads meet docs */
const runs: [string, fc.Arbitrary<Call>[]][] = [
  [
    "collections",
    [
      ...collectionCalls,
      ...Array<fc.Arbitrary<Call>>(3).fill(collectionCalls[0]!),
      // deleteAll: writes that change many docs
      ...Array<fc.Arbitrary<Call>>(2).fill(collectionCalls[4]!),
    ],
  ],
  [
    "the table",
    [...tableCalls, ...Array<fc.Arbitrary<Call>>(3).fill(tableCalls[0]!)],
  ],
];

// ── Runs ───────────────────────────────────────────────────────

let run = 0;

/** Every backend with fresh DBs, and their subscriptions on `C` and `T` */
async function open(cases: TestCase[], subs: Subs, m: Model | null) {
  const n = run++;
  const real: Real = [];
  for (const t of cases) {
    const c = await t.factory.openCollection(`db_spec_${n}`);
    const tdb = await t.factory.openTable(`db_spec_t_${n}`);
    unwrap(await c.schema.createCollection(C));
    unwrap(await tdb.schema.createTable(T, startColumns));
    real.push({ name: t.name, c, t: tdb, changes: new Map() });
  }
  const watch = (
    b: Backend,
    name: string,
    r: Result<{ each: (f: (e: unknown, ch: Change) => void) => void }, DbError>,
  ) => {
    if (r.success) b.changes.set(name, []);
    if (r.success) r.value.each((_e, ch) => b.changes.get(name)!.push(ch));
    return r.success
      ? ({ success: true, value: true } as Result<unknown, DbError>)
      : r;
  };
  await new Call(
    `subscribeAll ${j(subs.all)}`,
    m && ((x) => x.subscribeAll("all", C, subs.all)),
    async (b) =>
      watch(
        b,
        "all",
        (await b.c.subscribeAll(C, { filter: subs.all } as never)) as never,
      ),
  ).run({ m }, real);
  await new Call(
    `subscribeOne ${subs.one}`,
    m && ((x) => x.subscribeOne("one", C, subs.one)),
    async (b) =>
      watch(b, "one", (await b.c.subscribeOne(C, subs.one)) as never),
  ).run({ m }, real);
  await new Call(
    `subscribe ${j(subs.table)}`,
    m && ((x) => x.subscribe("table", subs.table)),
    async (b) =>
      watch(
        b,
        "table",
        (await b.t.subscribe(T, { where: subs.table } as never)) as never,
      ),
  ).run({ m }, real);
  return { real, n };
}

async function close(
  cases: TestCase[],
  { real, n }: { real: Real; n: number },
) {
  for (const [i, b] of real.entries()) {
    await b.c.close();
    await b.t.close();
    await cases[i]!.factory.drop(`db_spec_${n}`);
    await cases[i]!.factory.drop(`db_spec_t_${n}`);
  }
}

type Subs = {
  all?: Record<string, unknown>;
  one: string;
  table?: Record<string, unknown>;
};
const arbSubs: fc.Arbitrary<Subs> = fc.record({
  all: arbFilter,
  one: arbId,
  table: arbWhere,
});

/** Each subscription's first answer, with its changes applied (rules.replay) */
function replay(first: Record<string, unknown>[], changes: Change[]) {
  const docs = new Map(first.map((d) => [d.id, d]));
  for (const { oldDoc, newDoc } of changes as {
    oldDoc: { id: string } | null;
    newDoc: { id: string } | null;
  }[]) {
    if (newDoc == null) docs.delete(oldDoc!.id);
    else docs.set(newDoc.id, newDoc);
  }
  return [...docs.values()].sort((a, b) =>
    String(a.id) < String(b.id) ? -1 : 1,
  );
}

describe("DB spec", () => {
  it.each(runs)(
    `%s: ${rules.same}; ${rules.order}; ${rules.subscribe}; ${rules.replay}`,
    async (_what, set) => {
      await fc.assert(
        fc.asyncProperty(
          fc.commands(set, {
            maxCommands: STEPS,
            size: "max",
          }),
          arbSubs,
          async (calls, subs) => {
            const m = new Model([C], startColumns);
            const opened = await open(backends, subs, m);
            try {
              await fc.asyncModelRun(
                () => ({ model: { m }, real: opened.real }),
                calls,
              );
              await settle();
              for (const b of opened.real) {
                for (const [name, want] of m.changes) {
                  expect(
                    shown(b.changes.get(name)),
                    `${b.name}: changes of ${name}`,
                  ).toEqual(shown(want));
                }
              }
              // Subscribed when empty: the first answers are []
              for (const b of opened.real) {
                const now = await b.c.getAll(C, { filter: subs.all } as never);
                if (now.success && b.changes.has("all")) {
                  expect(
                    shown(replay([], b.changes.get("all")!)),
                    `${b.name}: all`,
                  ).toEqual(shown(now.value));
                }
                const one = unwrap(await b.c.getOne(C, subs.one));
                expect(
                  shown(replay([], b.changes.get("one")!)),
                  `${b.name}: one`,
                ).toEqual(shown(one ? [one] : []));
                const rows = await b.t.query(T, { where: subs.table } as never);
                // Column changes send nothing, though rows may then match or not
                if (
                  rows.success &&
                  b.changes.has("table") &&
                  !m.columnsChanged
                ) {
                  const ids = (xs: { id?: unknown }[]) =>
                    xs.map((r) => r.id).sort();
                  expect(
                    ids(replay([], b.changes.get("table")!)),
                    `${b.name}: table`,
                  ).toEqual(ids(rows.value as { id: unknown }[]));
                }
              }
            } finally {
              await close(backends, opened);
            }
          },
        ),
        { numRuns: RUNS },
      );
    },
    600_000,
  );

  it(
    rules.alter,
    async () => {
      await fc.assert(
        fc.asyncProperty(
          fc.commands(
            [
              ...tableCalls,
              ...Array<fc.Arbitrary<Call>>(3).fill(tableCalls[0]!),
              ...alterCalls,
              ...alterCalls,
            ],
            {
              maxCommands: STEPS,
              size: "max",
            },
          ),
          arbSubs,
          async (calls, subs) => {
            const opened = await open(backends, subs, null);
            try {
              await fc.asyncModelRun(
                () => ({ model: { m: null }, real: opened.real }),
                calls,
              );
              await settle();
              for (const b of opened.real) {
                expect(
                  shown(b.changes.get("table")),
                  `${b.name}: changes`,
                ).toEqual(shown(opened.real[0]!.changes.get("table")));
              }
            } finally {
              await close(backends, opened);
            }
          },
        ),
        { numRuns: RUNS },
      );
    },
    600_000,
  );

  /** Sequences random runs found, run every time */
  it("regressions", async () => {
    const regressions: [Model | null, Call[]][] = [
      // An object set on an array field was dropped
      [
        new Model([C], startColumns),
        [
          new Call(
            "insertOne",
            (m) => m.insertOne(C, { id: "a", s: [] }),
            (b) => b.c.insertOne(C, { id: "a", s: [] }),
          ),
          new Call(
            "updateOne",
            (m) => m.updateOne(C, { id: "a", s: { y: 1 } }),
            (b) => b.c.updateOne(C, { id: "a", s: { y: 1 } }),
          ),
          new Call(
            "getOne",
            (m) => m.getOne(C, "a"),
            (b) => b.c.getOne(C, "a"),
          ),
        ],
      ],
      // A required column without a default, rarely made at random
      [
        new Model([C], startColumns),
        [
          new Call(
            "addColumn",
            (m) => m.addColumn({ name: "q", type: "string", required: true }),
            (b) =>
              b.t.schema.addColumn(T, {
                name: "q",
                type: "string",
                required: true,
              }),
          ),
        ],
      ],
      // Postgres: a refused alterColumn named a value in its own row order
      // (an update moves a row)
      [
        null,
        [
          new Call("insert c", null, (b) => b.t.insert(T, { id: "c" })),
          new Call("insert a", null, (b) => b.t.insert(T, { id: "a", j: {} })),
          new Call("update c", null, (b) => b.t.update(T, "c", { j: [] })),
          new Call("alterColumn", null, (b) =>
            b.t.schema.alterColumn(T, "j", { type: "datetime" }),
          ),
        ],
      ],
      // SQLite: an ID and a unique index clashing was DUPLICATE_VALUE
      [
        null,
        [
          new Call("createIndex", null, (b) =>
            b.t.schema.createIndex(T, "f", ["f"], { unique: true }),
          ),
          new Call("insert", null, (b) => b.t.insert(T, { id: "d", f: true })),
          new Call("insert again", null, (b) =>
            b.t.insert(T, { id: "d", f: true }),
          ),
        ],
      ],
    ];
    for (const [m, calls] of regressions) {
      const opened = await open(backends, { one: "a" }, m);
      try {
        for (const c of calls) await c.run({ m }, opened.real);
      } finally {
        await close(backends, opened);
      }
    }
  });

  it(rules.insert, async () => {
    const opened = await open(backends, { one: "a" }, null);
    try {
      for (const b of opened.real) {
        const [x, y] = [
          unwrap(await b.c.insertOne(C, {})),
          unwrap(await b.c.insertOne(C, {})),
        ];
        expect(typeof x === "string" && x !== y, b.name).toBe(true);
        expect(unwrap(await b.c.getMany(C, [x, y]))!.map((d) => d.id)).toEqual([
          x,
          y,
        ]);
        const [r1, r2] = [
          unwrap(await b.t.insert(T, {})),
          unwrap(await b.t.insert(T, {})),
        ];
        expect(typeof r1 === "string" && r1 !== r2, b.name).toBe(true);
        expect(unwrap(await b.t.getById(T, r1))).toMatchObject({
          id: r1,
          n: 0,
          r: "r",
        });
      }
    } finally {
      await close(backends, opened);
    }
  });
});

// ── Migrations ─────────────────────────────────────────────────

const tables = Object.keys(bazaarTableSchemas);
/** Columns as compared: by name, `required` only when set */
const described = (cols: ColumnDef[] | null) =>
  shown([...(cols ?? [])].sort((a, b) => (a.name < b.name ? -1 : 1)));

for (const t of backends) {
  describe(`DB spec: migrations - ${t.name}`, () => {
    it(
      rules.migrate,
      async () => {
        const fresh = await t.factory.openTable("db_spec_fresh");
        unwrap(await migrateBazaar(fresh));
        const want = new Map<string, unknown>();
        for (const name of tables)
          want.set(
            name,
            described(unwrap(await fresh.schema.describeTable(name))),
          );
        await fresh.close();
        await t.factory.drop("db_spec_fresh");

        const older = fc.record({
          dropped: fc.subarray(tables),
          removed: fc.array(fc.tuple(fc.constantFrom(...tables), fc.nat()), {
            maxLength: 6,
          }),
          rows: fc.subarray(tables, { maxLength: 4 }),
        });
        await fc.assert(
          fc.asyncProperty(older, async (o) => {
            const db = await t.factory.openTable("db_spec_old");
            try {
              unwrap(await migrateBazaar(db));
              for (const name of o.dropped)
                unwrap(await db.schema.dropTable(name));
              for (const [name, i] of o.removed) {
                const cols = unwrap(await db.schema.describeTable(name));
                // Only a column that could have come later: optional, or with a default
                const later = (cols ?? []).filter(
                  (c) => c.required !== true || c.default != null,
                );
                if (later.length === 0) continue;
                const col = later[i % later.length]!;
                await db.schema.removeColumn(name, col.name);
              }
              const kept: [string, string][] = [];
              for (const name of o.rows) {
                if (o.dropped.includes(name)) continue;
                const r = await db.insert(name, { id: `old-${name}` });
                if (r.success) kept.push([name, r.value]);
              }

              unwrap(await migrateBazaar(db));
              for (const name of tables) {
                expect(
                  described(unwrap(await db.schema.describeTable(name))),
                  name,
                ).toEqual(want.get(name));
              }
              for (const [name, id] of kept) {
                expect(
                  unwrap(await db.getById(name, id)),
                  `${name} ${id}`,
                ).not.toBeNull();
              }
            } finally {
              await db.close();
              await t.factory.drop("db_spec_old");
            }
          }),
          { numRuns: Math.ceil(RUNS / 2) },
        );
      },
      600_000,
    );

    it(
      rules.migrateApp,
      async () => {
        const system: string[] = [
          collectionNames.groups,
          collectionNames.permissions,
          collectionNames.files,
          collectionNames.tableMigrations,
        ];
        await fc.assert(
          fc.asyncProperty(fc.subarray(system), async (have) => {
            const db = await t.factory.openCollection("db_spec_app");
            try {
              for (const name of have)
                unwrap(await db.schema.createCollection(name));
              unwrap(await migrateAppDB(db, "owner"));
              const after = unwrap(await db.schema.listCollections());
              expect(after.filter((n) => system.includes(n)).sort()).toEqual(
                [...system].sort(),
              );
              const grants = unwrap(
                await db.getAll(collectionNames.permissions),
              );
              expect(grants.length).toBe(
                have.includes(collectionNames.permissions) ? 0 : 7,
              );
              unwrap(await migrateAppDB(db, "owner"));
              expect(unwrap(await db.schema.listCollections())).toEqual(after);
              expect(
                unwrap(await db.getAll(collectionNames.permissions)),
              ).toEqual(grants);
            } finally {
              await db.close();
              await t.factory.drop("db_spec_app");
            }
          }),
          { numRuns: 16 },
        );
      },
      600_000,
    );
  });
}

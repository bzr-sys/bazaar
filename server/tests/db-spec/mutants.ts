/** Bugs the DB spec must catch (spec/mutants.ts) */
import type { Mutant } from "../spec/mutants.ts";

const S = "db/table/schema-shared.ts";

export const mutants: Mutant[] = [
  [
    "insert: required not checked (every backend)",
    S,
    "    if (c.value === null && col.required === true) {\n      return { error: `row.${col.name} is required` };",
    "    if (false) {\n      return { error: `row.${col.name} is required` };",
  ],
  [
    "datetimes kept as given (every backend)",
    S,
    "      return d != null && !isNaN(d.getTime())\n        ? { value: d.toISOString() }",
    "      return d != null && !isNaN(d.getTime())\n        ? { value: v }",
  ],
  [
    "required column added without default (every backend)",
    S,
    "  if (col.required === true && col.default == null) {",
    "  if (false) {",
  ],
  [
    "negative offsets (every backend)",
    "db/order.ts",
    "!(Number.isInteger(v) && (v as number) >= 0)",
    "!(Number.isInteger(v) && (v as number) >= -1)",
  ],
  [
    "unknown operators pass (every backend)",
    "db/filter/filter.ts",
    "if (o == null) return `${at}.${op}: unknown operator`;",
    "if (o == null) continue;",
  ],
  [
    "getMany in stored order (SQLite)",
    "db/collection/sqlite.ts",
    "return ok(docIds.flatMap((id) => (byId.has(id) ? [byId.get(id)!] : [])));",
    "return ok(rows.map((r) => JSON.parse(r.data) as T));",
  ],
  [
    "subscribeOne: a write that changes nothing notifies (SQLite)",
    "db/collection/sqlite.ts",
    "          if (_.isEqual(oldDoc, newDoc)) continue;\n          sub.onChange(null, { oldDoc, newDoc });",
    "          sub.onChange(null, { oldDoc, newDoc });",
  ],
  [
    "insertMany keeps rows before a failure (mock)",
    "db/table/mock.ts",
    "    const all = [...table.rows];",
    "    const all = table.rows;",
  ],
  [
    "upsert merges into the row (mock)",
    "db/table/mock.ts",
    "const newRow = { ...c.value, id: row.id };",
    "const newRow = { ...oldRow, ...row, id: row.id };",
  ],
  [
    "subscription changes out of ID order (mock)",
    "db/collection/mock.ts",
    "for (const key of [...keys].sort(compareStrings)) {",
    "for (const key of [...keys].reverse()) {",
  ],
  [
    "migrate: missing columns not added",
    "db/lifecycle/migrate.ts",
    "    if (!created.value) {",
    "    if (false) {",
  ],
  [
    "migrate app DB: default grants again",
    "db/lifecycle/migrate.ts",
    "  if (permsColResult.value) {",
    "  if (true) {",
  ],
];

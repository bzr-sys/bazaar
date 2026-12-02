/**
 * The DB spec: what collections and tables (CollectionDB, TableDB) promise
 * on every backend. db.test.ts runs random call sequences on every backend
 * at once and on the model (model.ts), and compares each answer.
 */

export const rules = {
  same: "Every backend answers every call as the model does: the value, or the error's type; and all backends with the same message (but which of several clashing unique indexes a `DUPLICATE_VALUE` names)",
  order:
    "A list comes in `orderBy` order, each key in turn (`desc` reverses it), then by id; values of different types sort by `typeOrder`, strings by code point",
  range:
    "`startOffset`/`endOffset`, `offset`/`limit` must be whole numbers ≥ 0; `endOffset` ≤ `startOffset` is nothing",
  many: "`getMany` answers the docs in the order of the IDs asked for, without missing ones",
  missing:
    "A call on a collection or table that doesn't exist is `COLLECTION_NOT_FOUND`",
  insert:
    "Inserting an ID that exists is `DUPLICATE_ID`, also when a unique index clashes too; an insert without ID gets a new one",
  update:
    "`updateOne` merges into the doc (objects merged, everything else replaced); `replaceOne` replaces it; both do nothing to a doc that doesn't exist",
  row: "A table row has its table's columns only, each value of its type (`columnValues`), defaults for missing ones, and no empty required one; else `INVALID_ROW`. `insertMany` inserts all or none; `upsert` replaces a row whole",
  query:
    "A filter names columns, uses operators their type supports (`columnOps`) with operands they take (`operands`); an ordered column isn't json; else `INVALID_QUERY`",
  schema:
    "Added columns need a new name, a default when required, a default of their type; removed and renamed ones must exist; else `INVALID_SCHEMA`",
  subscribe:
    "A subscription's changes are every change to what it watches, one per doc a write changed, in ID order (`insertMany`: in the order given); a write that changes nothing sends none",
  replay:
    "A subscription's first answer with its changes applied is what asking again answers (a table's: while its columns stay; column changes send nothing)",
  alter:
    "Column changes and indexes (`alterColumn`, `createIndex`), which the model leaves out, answer on every backend as on the mock; a refused change names the first value, in ID order, that can't convert",
  migrate:
    "Migrating a bazaar DB of any older schema gives the fresh one's tables and columns and keeps its rows",
  migrateApp:
    "Migrating an app DB creates the system collections it lacks; default grants come with a new `_permissions` only; migrating again changes nothing",
} as const;

/** What the rules assume */
export const preconditions = [
  "A column added to a bazaar table after its creation is optional or has a default",
] as const;

/** Filters select what `jsFilter` selects: tests/filter-equivalence.test.ts */
export const notChecked = [
  "Unique indexes in the model: `DUPLICATE_VALUE` is compared with the mock",
  "Which indexes a migrated bazaar DB has",
] as const;

/** How values of different types sort */
export const typeOrder = [
  "missing or null",
  "number",
  "string",
  "boolean (false first)",
  "array",
  "object",
] as const;

/** The values a column of each type takes, and how it stores them */
export const columnValues = {
  string: "a string",
  number: "a finite number",
  boolean: "true or false",
  datetime:
    "an ISO 8601 date, or date and time with a zone; stored as UTC ISO text",
  json: "any JSON value",
} as const;

/** The operators each column type supports */
export const columnOps = {
  string: ["$eq", "$ne", "$in", "$gt", "$ge", "$lt", "$le", "$startsWith"],
  datetime: ["$eq", "$ne", "$in", "$gt", "$ge", "$lt", "$le"],
  number: ["$eq", "$ne", "$in", "$gt", "$ge", "$lt", "$le"],
  boolean: ["$eq", "$ne", "$in"],
  json: ["$eq", "$ne", "$contains", "$containsAny"],
} as const;

/**
 * The operands each operator takes. Scalar: string, number, boolean or
 * null; value: not null; ordered: string or number. A table compares an
 * operand with its column's type (json columns only with null)
 */
export const operands = {
  $eq: "scalar",
  $ne: "scalar",
  $gt: "ordered",
  $ge: "ordered",
  $lt: "ordered",
  $le: "ordered",
  $contains: "value",
  $startsWith: "string",
  $in: "list of scalars",
  $containsAny: "list of values",
} as const;

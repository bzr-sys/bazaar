/**
 * Shared schema utilities for TableDB implementations.
 *
 * Centralizes column type mapping, DDL generation, row validation,
 * and migration table constants. Each backend provides a TypeMapper
 * for its specific SQL dialect.
 */
import type { ColumnDef, ColumnType } from "@bzr/bazaar-types";

// ── Migration constants ─────────────────────────────────────────

export const MIGRATIONS_TABLE = "_table_migrations";

export const MIGRATIONS_COLUMNS: ColumnDef[] = [
  { name: "tableName", type: "string", required: true },
  { name: "version", type: "number", required: true },
  { name: "action", type: "string", required: true },
  { name: "details", type: "json", required: true },
  { name: "ts", type: "string", required: true },
];

// ── TypeMapper ──────────────────────────────────────────────────

export interface TypeMapper {
  /** Map logical column type → SQL type name. */
  toSqlType: (type: ColumnType) => string;
  /** Map SQL type name → logical column type. */
  fromSqlType: (sqlType: string) => ColumnType;
  /** Convert a JS value to the backend's storage representation. */
  toStorageValue: (value: unknown, type: ColumnType) => unknown;
  /** Parse a backend storage value back to JS. */
  parseValue: (value: unknown, type: ColumnType) => unknown;
  /** Format a default value for SQL DDL. */
  defaultToSql: (value: unknown, type: ColumnType) => string;
}

// ── SQLite TypeMapper ───────────────────────────────────────────

export const sqliteTypeMapper: TypeMapper = {
  toSqlType(type) {
    switch (type) {
      case "string":
        return "TEXT";
      case "number":
        return "REAL";
      case "boolean":
        return "BOOLEAN";
      case "datetime":
        return "DATETIME";
      case "json":
        return "JSON";
      default:
        return "TEXT";
    }
  },
  fromSqlType(sqlType) {
    const t = sqlType.toUpperCase();
    if (t === "REAL" || t === "DOUBLE PRECISION" || t === "FLOAT")
      return "number";
    if (t === "BOOLEAN") return "boolean";
    if (t === "DATETIME" || t === "TIMESTAMPTZ") return "datetime";
    if (t === "JSON" || t === "JSONB") return "json";
    return "string";
  },
  toStorageValue(value, type) {
    if (value === null || value === undefined) return null;
    // better-sqlite3 can't bind a Date
    if (value instanceof Date) return value.toISOString();
    switch (type) {
      case "boolean":
        return value === true ? 1 : 0;
      case "json":
        return JSON.stringify(value);
      default:
        return value;
    }
  },
  parseValue(value, type) {
    if (value === null || value === undefined) return null;
    switch (type) {
      case "boolean":
        return value === 1 || value === true;
      case "json":
        if (typeof value === "string") {
          try {
            return JSON.parse(value);
          } catch {
            return value;
          }
        }
        return value;
      default:
        return value;
    }
  },
  defaultToSql(value, type) {
    if (value === null || value === undefined) return "NULL";
    switch (type) {
      case "boolean":
        return value === true ? "1" : "0";
      case "number":
        return String(value);
      case "json":
        return `'${JSON.stringify(value).replace(/'/g, "''")}'`;
      default:
        return `'${String(value).replace(/'/g, "''")}'`;
    }
  },
};

// ── PostgreSQL TypeMapper ────────────────────────────────────────

export const pgTypeMapper: TypeMapper = {
  toSqlType(type) {
    switch (type) {
      case "string":
        return "TEXT";
      case "number":
        return "DOUBLE PRECISION";
      case "boolean":
        return "BOOLEAN";
      case "datetime":
        return "TIMESTAMPTZ";
      case "json":
        return "JSONB";
      default:
        return "TEXT";
    }
  },
  fromSqlType(dataType) {
    switch (dataType) {
      case "double precision":
      case "numeric":
      case "real":
      case "integer":
      case "bigint":
      case "smallint":
        return "number";
      case "boolean":
        return "boolean";
      case "timestamp with time zone":
      case "timestamp without time zone":
        return "datetime";
      case "jsonb":
      case "json":
        return "json";
      default:
        return "string";
    }
  },
  toStorageValue(value, type) {
    if (value === null || value === undefined) return null;
    // pg sends a Date in local time; store the same ISO form JSON uses
    if (value instanceof Date) return value.toISOString();
    switch (type) {
      case "json":
        // A string is a JSON string value, as on SQLite, not JSON text
        return JSON.stringify(value);
      default:
        return value;
    }
  },
  parseValue(value, type) {
    if (value === null || value === undefined) return null;
    switch (type) {
      case "datetime":
        if (value instanceof Date) return value.toISOString();
        return value;
      default:
        return value;
    }
  },
  defaultToSql(value, type) {
    if (value === null || value === undefined) return "NULL";
    switch (type) {
      case "boolean":
        return value === true ? "TRUE" : "FALSE";
      case "number":
        return String(value);
      case "json":
        return `'${JSON.stringify(value).replace(/'/g, "''")}'::jsonb`;
      default:
        return `'${String(value).replace(/'/g, "''")}'`;
    }
  },
};

// ── Shared DDL ──────────────────────────────────────────────────

/** Quote a SQL identifier. */
const q = (name: string) => `"${name.replace(/"/g, '""')}"`;

/** Generate a column DDL fragment: `"name" TYPE [NOT NULL] [DEFAULT ...]` */
export function columnDdl(col: ColumnDef, mapper: TypeMapper): string {
  const { name, type, required, default: dflt } = normalizeColumn(col);
  let ddl = `${q(name)} ${mapper.toSqlType(type)}`;
  if (required === true) ddl += " NOT NULL";
  if (dflt !== undefined) ddl += ` DEFAULT ${mapper.defaultToSql(dflt, type)}`;
  return ddl;
}

/**
 * A column as describeTable returns it: `required` only when true, the
 * default stored as its column type stores values (a checked column).
 */
export function normalizeColumn(col: ColumnDef): ColumnDef {
  const out: ColumnDef = { name: col.name, type: col.type };
  if (col.required === true) out.required = true;
  if (col.default !== undefined && col.default !== null) {
    const c = columnValue(col.type, col.default);
    out.default = "value" in c ? c.value : col.default;
  }
  return out;
}

// ── Rows and schema changes (shared by every backend) ───────────
// Each backend checks with these first, so all refuse the same writes
// with the same message (ARCHITECTURE.md → Queries).

export type Checked<T> = { value: T } | { error: string };

/** ISO 8601: a date, or a date and time with a zone. */
const ISO_DATETIME =
  /^\d{4}-\d{2}-\d{2}(T\d{2}:\d{2}(:\d{2}(\.\d{1,9})?)?(Z|[+-]\d{2}:\d{2}))?$/;

/** A value as a column of `type` stores it, or why it can't be one. */
export function columnValue(type: ColumnType, v: unknown): Checked<unknown> {
  if (v === null || v === undefined) return { value: null };
  const bad = { error: `${JSON.stringify(v) ?? String(v)} isn't a ${type}` };
  switch (type) {
    case "string":
      // A Date is stored as its ISO text
      if (v instanceof Date && !isNaN(v.getTime())) {
        return { value: v.toISOString() };
      }
      return typeof v === "string" ? { value: v } : bad;
    case "number":
      return typeof v === "number" && Number.isFinite(v) ? { value: v } : bad;
    case "boolean":
      return typeof v === "boolean" ? { value: v } : bad;
    case "datetime": {
      const d =
        v instanceof Date
          ? v
          : typeof v === "string" && ISO_DATETIME.test(v)
            ? new Date(v)
            : null;
      return d != null && !isNaN(d.getTime())
        ? { value: d.toISOString() }
        : bad;
    }
    case "json": {
      const text = JSON.stringify(v);
      return text === undefined ? bad : { value: JSON.parse(text) };
    }
  }
}

/** A row to insert, complete with defaults, or why it doesn't fit. */
export function checkInsert(
  columns: ColumnDef[],
  row: Record<string, unknown>,
): Checked<Record<string, unknown>> {
  for (const key of Object.keys(row)) {
    if (key !== "id" && !columns.some((c) => c.name === key)) {
      return { error: `row.${key}: no column ${key}` };
    }
  }
  if (row.id != null && typeof row.id !== "string") {
    return { error: "row.id must be a string" };
  }
  const out: Record<string, unknown> = { id: row.id ?? undefined };
  for (const col of columns) {
    const given = row[col.name];
    const c = columnValue(col.type, given === undefined ? col.default : given);
    if ("error" in c) return { error: `row.${col.name}: ${c.error}` };
    if (c.value === null && col.required === true) {
      return { error: `row.${col.name} is required` };
    }
    out[col.name] = c.value;
  }
  return { value: out };
}

/** The changes to apply to row `id`, or why they don't fit. */
export function checkUpdate(
  columns: ColumnDef[],
  id: string,
  changes: Record<string, unknown>,
): Checked<Record<string, unknown>> {
  const out: Record<string, unknown> = {};
  for (const [key, v] of Object.entries(changes)) {
    if (key === "id") {
      if (v !== id) return { error: "row.id can't change" };
      continue;
    }
    const col = columns.find((c) => c.name === key);
    if (col == null) return { error: `row.${key}: no column ${key}` };
    if (v === undefined) continue;
    const c = columnValue(col.type, v);
    if ("error" in c) return { error: `row.${key}: ${c.error}` };
    if (c.value === null && col.required === true) {
      return { error: `row.${key} is required` };
    }
    out[key] = c.value;
  }
  return { value: out };
}

/** Why a column definition is invalid, or null. */
function columnDefError(col: ColumnDef): string | null {
  if (col.default === undefined) return null;
  const c = columnValue(col.type, col.default);
  return "error" in c ? `Default of ${col.name}: ${c.error}` : null;
}

export function createTableError(columns: ColumnDef[]): string | null {
  const names = new Set<string>(["id"]);
  for (const col of columns) {
    if (names.has(col.name)) return `Column ${col.name} already exists`;
    names.add(col.name);
    const e = columnDefError(col);
    if (e != null) return e;
  }
  return null;
}

export function addColumnError(
  columns: ColumnDef[],
  col: ColumnDef,
): string | null {
  if (col.name === "id" || columns.some((c) => c.name === col.name)) {
    return `Column ${col.name} already exists`;
  }
  if (col.required === true && col.default == null) {
    return `Column ${col.name} is required, so it needs a default`;
  }
  return columnDefError(col);
}

export function removeColumnError(
  columns: ColumnDef[],
  name: string,
): string | null {
  return columns.some((c) => c.name === name) ? null : `No column ${name}`;
}

export function renameColumnError(
  columns: ColumnDef[],
  oldName: string,
  newName: string,
): string | null {
  if (!columns.some((c) => c.name === oldName)) return `No column ${oldName}`;
  if (newName === "id" || columns.some((c) => c.name === newName)) {
    return `Column ${newName} already exists`;
  }
  return null;
}

/** A value converted for a column's new type, or why it can't be. */
export function convertValue(
  v: unknown,
  from: ColumnType,
  to: ColumnType,
): Checked<unknown> {
  if (v === null || v === undefined || from === to) return { value: v ?? null };
  if (to === "string") {
    // A json string stays the string; other json becomes its JSON text
    return {
      value:
        from === "json" && typeof v !== "string"
          ? JSON.stringify(v)
          : String(v),
    };
  }
  if (to === "json") return { value: v };
  if (to === "number" && typeof v === "string" && v.trim() !== "") {
    const n = Number(v);
    if (Number.isFinite(n)) return { value: n };
  }
  if (to === "boolean" && (v === "true" || v === "false")) {
    return { value: v === "true" };
  }
  // A json column may already hold a value of the new type
  const c = columnValue(to, v);
  if ("value" in c && (from === "json" || to === "datetime")) return c;
  return { error: `${JSON.stringify(v)} can't become a ${to}` };
}

/**
 * The column after `changes`, and its values converted (in row order),
 * or why the change doesn't fit the column or its data.
 */
export function alterColumn(
  columns: ColumnDef[],
  name: string,
  changes: Partial<ColumnDef>,
  values: unknown[],
): Checked<{ column: ColumnDef; values: unknown[] }> {
  const old = columns.find((c) => c.name === name);
  if (old == null) return { error: `No column ${name}` };
  const column: ColumnDef = { ...old };
  if (changes.type !== undefined) column.type = changes.type;
  if (changes.required !== undefined) {
    if (changes.required) column.required = true;
    else delete column.required;
  }
  if (changes.default === null) delete column.default;
  else if (changes.default !== undefined) column.default = changes.default;
  else if (old.default !== undefined) {
    // The default converts like the values
    const d = convertValue(old.default, old.type, column.type);
    if ("error" in d) return { error: `Default of ${name}: ${d.error}` };
    column.default = d.value;
  }
  const e = columnDefError(column);
  if (e != null) return { error: e };

  const converted: unknown[] = [];
  for (const v of values) {
    const c = convertValue(v, old.type, column.type);
    if ("error" in c) return { error: `Column ${name}: ${c.error}` };
    if (c.value === null && column.required === true) {
      return {
        error: `Column ${name} has empty values, so it can't be required`,
      };
    }
    converted.push(c.value);
  }
  return { value: { column: normalizeColumn(column), values: converted } };
}

/**
 * Why an index can't be made: a column it names doesn't exist, or isn't json
 * for a `contains` index.
 */
export function createIndexError(
  columns: ColumnDef[],
  indexColumns: string[],
  contains = false,
): string | null {
  for (const name of indexColumns) {
    const column = columns.find((c) => c.name === name);
    if (name !== "id" && column == null) return `No column ${name}`;
    if (contains && column?.type !== "json") {
      return `Column ${name} is not json`;
    }
  }
  return null;
}

import type { ColumnDef, ColumnType } from "@bzr/bazaar-types";
import type { Result } from "../types/result.ts";
import type { ApiError } from "../types/api.ts";
import { ok, err } from "../types/result.ts";
import { ErrorTypes } from "../errors/api.ts";

const VALID_COLUMN_TYPES: ColumnType[] = [
  "string",
  "number",
  "boolean",
  "datetime",
  "json",
];

/** Validate a column type value against its declared type. */
export function validateColumnType(value: unknown, type: ColumnType): boolean {
  if (value === null || value === undefined) return true; // null is always valid (required check is separate)

  switch (type) {
    case "string":
      return typeof value === "string";
    case "number":
      return typeof value === "number" && Number.isFinite(value);
    case "boolean":
      return typeof value === "boolean";
    case "datetime":
      if (typeof value !== "string") return false;
      return !Number.isNaN(Date.parse(value));
    case "json":
      return true; // any JSON-serializable value
    default:
      return false;
  }
}

/** Validate a column definition (used when creating tables or adding columns). */
export function validateColumnDef(column: ColumnDef): Result<void, ApiError> {
  if (!column.name || typeof column.name !== "string") {
    return err({
      type: ErrorTypes.BadRequest,
      message: `Column name is required and must be a string`,
    });
  }

  if (column.name === "id") {
    return err({
      type: ErrorTypes.BadRequest,
      message: `Column name "id" is reserved`,
    });
  }

  if (!VALID_COLUMN_TYPES.includes(column.type)) {
    return err({
      type: ErrorTypes.BadRequest,
      message: `Invalid column type "${column.type}". Must be one of: ${VALID_COLUMN_TYPES.join(", ")}`,
    });
  }

  if (column.default !== undefined) {
    if (!validateColumnType(column.default, column.type)) {
      return err({
        type: ErrorTypes.BadRequest,
        message: `Default value for column "${column.name}" does not match type "${column.type}"`,
      });
    }
  }

  return ok(undefined);
}

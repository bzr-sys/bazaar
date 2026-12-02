export type DbErrorType =
  | "COLLECTION_NOT_FOUND"
  | "DATABASE_NOT_FOUND"
  | "DUPLICATE_ID"
  | "KEY_GENERATION_FAILED"
  | "EXTERNAL_ERROR"
  | "PERMISSION"
  | "INVALID_QUERY"
  | "INVALID_ROW"
  | "INVALID_SCHEMA"
  | "DUPLICATE_VALUE";

export interface DbError {
  type: DbErrorType;
  message: string;
  cause?: unknown;
}

export function collectionNotFound(name: string): DbError {
  return {
    type: "COLLECTION_NOT_FOUND",
    message: `Collection \`${name}\` does not exist`,
  };
}

export function databaseNotFound(name: string): DbError {
  return {
    type: "DATABASE_NOT_FOUND",
    message: `Database \`${name}\` does not exist`,
  };
}

export function duplicateId(): DbError {
  return {
    type: "DUPLICATE_ID",
    message: "Doc with this ID already exists",
  };
}

export function keyGenFailed(): DbError {
  return {
    type: "KEY_GENERATION_FAILED",
    message: "Unable to generate unique primary key",
  };
}

/** A filter, order, selection or range the data can't answer. */
export function invalidQuery(message: string): DbError {
  return { type: "INVALID_QUERY", message };
}

/** A row that doesn't fit its table's columns. */
export function invalidRow(message: string): DbError {
  return { type: "INVALID_ROW", message };
}

/** A schema change the table or its data doesn't allow. */
export function invalidSchema(message: string): DbError {
  return { type: "INVALID_SCHEMA", message };
}

/** A write that breaks a unique index. */
export function duplicateValue(columns: string[]): DbError {
  return {
    type: "DUPLICATE_VALUE",
    message: `Duplicate value: a row with the same ${columns.join(", ")} already exists`,
  };
}

export function externalError(cause: unknown): DbError {
  const message = cause instanceof Error ? cause.message : String(cause);
  return {
    type: "EXTERNAL_ERROR",
    message,
    cause,
  };
}

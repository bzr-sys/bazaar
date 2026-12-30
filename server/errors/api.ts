import debug from "debug";
import { ErrorTypes, type LimitDetails } from "@bzr/bazaar-types";
const debugApi = debug(debugPrefix + "api");

import { reservedCollectionNamePrefix } from "../db/names.ts";
import { debugPrefix } from "../utils/names.ts";

export { ErrorTypes };

/**
 * Callback argument for a reserved collection name error.
 */
export const reservedCollectionNameError = {
  error: {
    type: ErrorTypes.ReservedCollectionName,
    message: `Collection names starting with "${reservedCollectionNamePrefix}" are reserved`,
  },
};

/**
 * Answer to a call over one of the calling user's request limits.
 */
export const requestLimitError = (refusal: {
  message: string;
  limit: "rate" | "apiCalls" | "downloads" | "subscriptions";
  retryAfterSeconds?: number;
}): ApiError => {
  const limit: LimitDetails = { name: refusal.limit, whose: "yours" };
  if (refusal.retryAfterSeconds != null) {
    limit.retryAfterSeconds = refusal.retryAfterSeconds;
  }
  return { type: ErrorTypes.RequestLimit, message: refusal.message, limit };
};

/** Callback argument for a no space error: whose database or file storage is full */
export const noSpaceError = (
  name: "storage" | "files",
  whose: LimitDetails["whose"],
): { error: ApiError } => ({
  error: {
    type: ErrorTypes.NoSpace,
    message: limits().refusals.storage,
    limit: { name, whose },
  },
});

export const getErrorMessage = (e: unknown): string => {
  if (e instanceof Error) return e.message;
  return String(e);
};

export const getErrorType = (e: unknown): number => {
  const message = getErrorMessage(e);
  debugApi("Determine error type of", message);
  // ReqlOpFailedError thrown if collection doesn't exist
  if (message.match(/Table `.*` does not exist/)) {
    return ErrorTypes.CollectionDoesNotExist;
  }
  if (message.match(/Collection `.*` does not exist/)) {
    return ErrorTypes.CollectionDoesNotExist;
  }
  if (message.match(/Database `.*` does not exist/)) {
    return ErrorTypes.DatabaseDoesNotExist;
  }

  return ErrorTypes.Unspecified;
};

import type { DbError } from "../types/db-error.ts";
import type { ApiError } from "../types/api.ts";
import { limits } from "../limits/hooks.ts";

const dbErrorTypeMap: Record<string, number> = {
  COLLECTION_NOT_FOUND: ErrorTypes.CollectionDoesNotExist,
  DATABASE_NOT_FOUND: ErrorTypes.DatabaseDoesNotExist,
  DUPLICATE_ID: ErrorTypes.AlreadyExists,
  KEY_GENERATION_FAILED: ErrorTypes.Unspecified,
  EXTERNAL_ERROR: ErrorTypes.Unspecified,
  PERMISSION: ErrorTypes.NoPermission,
  INVALID_QUERY: ErrorTypes.BadRequest,
  INVALID_ROW: ErrorTypes.BadRequest,
  INVALID_SCHEMA: ErrorTypes.BadRequest,
  DUPLICATE_VALUE: ErrorTypes.AlreadyExists,
};

export function dbErrorToApiError(e: DbError, prefix?: string): ApiError {
  return {
    type: dbErrorTypeMap[e.type] ?? ErrorTypes.Unspecified,
    message:
      prefix != null && prefix !== "" ? `${prefix}: ${e.message}` : e.message,
  };
}

/**
 * Shared building blocks for permission-filter enforcement.
 *
 * Used by scoped-db.ts (CollectionDB/TableDB wrappers) and
 * scoped-stores.ts (AppDbStores wrapper) to avoid duplicating
 * the filter merge and doc-check logic.
 */
import _ from "lodash";
import type { Result } from "../types/result.ts";
import type { DbError } from "../types/db-error.ts";
import { ok, err } from "../types/result.ts";
import { matchFilter, mergeFilters } from "../db/filter/filter.ts";
import { mergeDoc } from "../db/collection/merge.ts";
import type {
  CollectionGetAllOptions,
  CollectionQueryOptions,
  FilterObject,
} from "@bzr/bazaar-types";
import type { TableQuery, TableWhereOptions } from "../db/table/types.ts";

type PF = Record<string, unknown>;

export const noPermission = (message: string) =>
  err<DbError>({ type: "PERMISSION", message });

// ── Filter merging ──────────────────────────────────────────────────

export function mergeGetAllOpts(
  opts: CollectionGetAllOptions | undefined,
  pf: PF,
): CollectionGetAllOptions | undefined {
  const filter = (mergeFilters([opts?.filter, pf]) ?? undefined) as
    | FilterObject
    | undefined;
  if (!filter && !opts) return undefined;
  return { ...opts, filter };
}

export function mergeQueryOpts(
  opts: CollectionQueryOptions | undefined,
  pf: PF,
): CollectionQueryOptions | undefined {
  const filter = (mergeFilters([opts?.filter, pf]) ?? undefined) as
    | FilterObject
    | undefined;
  if (!filter && !opts) return undefined;
  return { ...opts, filter };
}

export function mergeTableQuery(
  opts: TableQuery | undefined,
  pf: PF,
): TableQuery | undefined {
  const where = (mergeFilters([opts?.where, pf]) ?? undefined) as
    | FilterObject
    | undefined;
  if (!where && !opts) return undefined;
  return { ...opts, where };
}

export function mergeWhereOpts(
  opts: TableWhereOptions | undefined,
  pf: PF,
): TableWhereOptions | undefined {
  const where = (mergeFilters([opts?.where, pf]) ?? undefined) as
    | FilterObject
    | undefined;
  if (!where && !opts) return undefined;
  return { ...opts, where };
}

// ── Doc checks ──────────────────────────────────────────────────────

/** Check a fetched single doc against the permission filter. */
export function checkFetchedDoc<T>(
  result: Result<T | null, DbError>,
  pf: PF,
  msg: string,
): Result<T | null, DbError> {
  if (!result.success) return result;
  if (result.value != null) {
    if (!matchFilter(result.value as Record<string, unknown>, pf)) {
      return noPermission(msg);
    }
  }
  return result;
}

/** Verify an existing doc matches the filter before a mutation. Gives the doc. */
export function checkExistingDoc<T>(
  fetchResult: Result<T | null, DbError>,
  pf: PF,
  msg: string,
): Result<T, DbError> {
  if (!fetchResult.success) return err(fetchResult.error);
  if (
    fetchResult.value == null ||
    !matchFilter(fetchResult.value as Record<string, unknown>, pf)
  ) {
    return noPermission(msg);
  }
  return ok(fetchResult.value);
}

/** Check that a doc as a write would leave it matches the permission filter. */
export function checkNewDoc(
  doc: Record<string, unknown>,
  pf: PF,
  msg: string,
): Result<never, DbError> | null {
  if (!matchFilter(doc, pf)) return noPermission(msg);
  return null;
}

/**
 * Whether the only difference is `userId` taken out of lists, none left empty.
 * Taking yourself out of a doc shared with a list is leaving it.
 */
function isLeaving(before: unknown, after: unknown, userId: string): boolean {
  if (Array.isArray(before) && Array.isArray(after)) {
    if (_.isEqual(before, after)) return true;
    return after.length > 0 && _.isEqual(_.without(before, userId), after);
  }
  if (_.isPlainObject(before) && _.isPlainObject(after)) {
    const a = before as Record<string, unknown>;
    const b = after as Record<string, unknown>;
    return _.union(Object.keys(a), Object.keys(b)).every((k) =>
      isLeaving(a[k], b[k], userId),
    );
  }
  return _.isEqual(before, after);
}

/**
 * Check a doc that matched the filter as a write would leave it: it must still
 * match, unless the caller is only leaving it.
 */
export function checkChangedDoc(
  before: Record<string, unknown>,
  after: Record<string, unknown>,
  pf: PF,
  userId: string,
  msg: string,
): Result<never, DbError> | null {
  if (matchFilter(after, pf) || isLeaving(before, after, userId)) return null;
  return noPermission(msg);
}

/** `checkChangedDoc` for a doc as `updateOne` would merge it. */
export function checkMergedDoc(
  existing: Record<string, unknown>,
  changes: Record<string, unknown>,
  pf: PF,
  userId: string,
  msg: string,
): Result<never, DbError> | null {
  const merged = mergeDoc(_.cloneDeep(existing), changes);
  return checkChangedDoc(existing, merged, pf, userId, msg);
}

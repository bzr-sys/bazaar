/**
 * Central operator registry for the filter system.
 *
 * BINARY_OPS maps the `$op` filter syntax to FilterType method names.
 * Used by `getFilter()` to dispatch, eliminating the verbose switch.
 *
 * COMPARISON_SYMBOLS maps comparison operators to their SQL symbols.
 * Used by SQL filter implementations to generate gt/ge/lt/le from a loop.
 */
import type { FilterType } from "./filter.ts";

/** All binary operators: maps "$op" → FilterType method name. */
export const BINARY_OPS: Record<string, keyof FilterType<unknown>> = {
  $eq: "eq",
  $ne: "ne",
  $gt: "gt",
  $ge: "ge",
  $lt: "lt",
  $le: "le",
  $contains: "contains",
  $in: "in",
  $startsWith: "startsWith",
};

/** SQL comparison operator symbols for the 4 simple comparisons. */
export const COMPARISON_SYMBOLS: Record<string, string> = {
  gt: ">",
  ge: ">=",
  lt: "<",
  le: "<=",
};

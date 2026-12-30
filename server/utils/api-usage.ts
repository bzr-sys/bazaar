import type { BazaarStores } from "../bazaar/stores.ts";
import type { UserRecord } from "../types/db-records.ts";
import type { DbError } from "../types/db-error.ts";
import { type Result } from "../types/result.ts";
import { limits } from "../limits/hooks.ts";
import { watchdogLogger } from "../logger.ts";
import { rateLimitExceededTotal } from "../metrics.ts";
import { createUsageCounter } from "./usage-counter.ts";
import type { Refusal } from "./watchdog.ts";

/** The monthly API call limit in `rate_limit_exceeded_total` and logs */
export const monthlyApiCallLimit = "api:monthly";

/** Socket events that use an app DB: the payload's ownerId, or the caller's own DB */
const appDbEvent =
  /^v1:(collections?|tables?|permissions|groups|files|links):|^v1:createContext$/;

/**
 * The app DB owner an API call used, or null when it used none (contacts,
 * notifications, email, market, ...) or failed. Failed calls aren't
 * attributed, so a made-up ownerId never becomes a row.
 */
export function apiCallOwner(
  event: string,
  userId: string,
  payload: unknown,
  failed: boolean,
): string | null {
  if (failed || !appDbEvent.test(event)) return null;
  const ownerId = (payload as { ownerId?: unknown } | null)?.ownerId;
  return typeof ownerId === "string" && ownerId !== "" ? ownerId : userId;
}

/** `YYYY-MM` in UTC */
export function usageMonth(date = new Date()): string {
  return date.toISOString().slice(0, 7);
}

/** Seconds until the next month starts, UTC */
export function secondsToNextMonth(now: Date): number {
  const next = Date.UTC(now.getUTCFullYear(), now.getUTCMonth() + 1, 1);
  return Math.ceil((next - now.getTime()) / 1000);
}

/** Each month's total, this month back to the oldest row, months without calls at 0 */
export function monthTotals(
  rows: { month: string; count: number }[],
  now = new Date(),
): { month: string; total: number }[] {
  const totals = new Map<string, number>();
  for (const { month, count } of rows) {
    totals.set(month, (totals.get(month) ?? 0) + count);
  }
  const oldest = [...totals.keys()].sort()[0];
  const months = [];
  const cursor = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), 1));
  do {
    const month = usageMonth(cursor);
    months.push({ month, total: totals.get(month) ?? 0 });
    cursor.setUTCMonth(cursor.getUTCMonth() - 1);
  } while (oldest !== undefined && usageMonth(cursor) >= oldest);
  return months;
}

/** A user's monthly API calls */
export function apiCallLimit(
  stores: BazaarStores,
  user: Pick<UserRecord, "id">,
): Promise<Result<number, DbError>> {
  return limits().apiCallLimit(stores, user);
}

export interface ApiUsage {
  record(userId: string, appId: string, ownerId: string | null): void;
  /**
   * A refusal when the user reached their monthly API calls, whatever the
   * rate limit mode, like storage. Answers from memory: allowed while the
   * user's usage loads, or when it can't be read.
   */
  checkMonth(userId: string): Refusal | null;
  /** Adds the counts recorded since the last flush to the DB */
  flush(): Promise<void>;
}

/**
 * Counts API calls in memory and adds them to `api_usage` every `intervalMs`.
 * Each user's month and limit are read again every `intervalMs`, for calls
 * counted elsewhere and changed limits.
 */
export function createApiUsage(
  stores: BazaarStores,
  intervalMs = 60_000,
): ApiUsage {
  const counter = createUsageCounter<{
    userId: string;
    month: string;
    appId: string;
    ownerId: string | null;
  }>(
    "API usage",
    // Counted in the user's home
    (id, fields, count) =>
      stores.apiUsage.add({
        id,
        ...fields,
        ownerId: fields.ownerId ?? undefined,
        count,
        lastAt: new Date(),
      }),
    intervalMs,
  );
  // This month's calls and limit per user, as read at `at` plus calls since
  let month = "";
  let usage = new Map<
    string,
    { used: number; limit: number; at: number; logged: boolean }
  >();
  const loading = new Set<string>();

  async function load(userId: string) {
    loading.add(userId);
    const readMonth = month;
    const [rows, user] = await Promise.all([
      stores.apiUsage.of(userId, { filter: { month: readMonth } }),
      stores.users.account(userId),
    ]);
    const limit =
      user.success && user.value
        ? await apiCallLimit(stores, user.value)
        : null;
    loading.delete(userId);
    if (readMonth !== month) return;
    const entry = usage.get(userId);
    if (!rows.success || limit?.success !== true) {
      watchdogLogger.error({ userId }, "Monthly API calls not read");
      // Try again next interval
      usage.set(userId, {
        used: entry?.used ?? 0,
        limit: entry?.limit ?? Infinity,
        at: Date.now(),
        logged: entry?.logged ?? false,
      });
      return;
    }
    usage.set(userId, {
      used:
        rows.value.reduce((sum, row) => sum + row.count, 0) +
        counter.pending((f) => f.userId === userId && f.month === readMonth),
      limit: limit.value,
      at: Date.now(),
      logged: entry?.logged ?? false,
    });
  }

  return {
    record(userId, appId, ownerId) {
      const now = usageMonth();
      const id = `${userId}_${now}_${appId}_${ownerId ?? ""}`;
      counter.add(id, { userId, month: now, appId, ownerId }, 1);
      const entry = usage.get(userId);
      if (now === month && entry) entry.used++;
    },
    checkMonth(userId) {
      const now = new Date();
      if (usageMonth(now) !== month) {
        month = usageMonth(now);
        usage = new Map();
      }
      const entry = usage.get(userId);
      if (
        !loading.has(userId) &&
        (!entry || now.getTime() - entry.at >= intervalMs)
      ) {
        void load(userId);
      }
      if (!entry || entry.used < entry.limit) return null;

      rateLimitExceededTotal.inc({
        limit: monthlyApiCallLimit,
        mode: "enforce",
      });
      const label = entry.limit.toLocaleString("en-US");
      if (!entry.logged) {
        entry.logged = true;
        watchdogLogger.warn(
          {
            apiName: monthlyApiCallLimit,
            userId,
            limit: label,
            used: entry.used,
          },
          "Rate limit exceeded",
        );
      }
      return {
        message: limits().refusals.apiCalls(label),
        retryAfterSeconds: secondsToNextMonth(now),
        limit: "apiCalls",
      };
    },
    flush: () => counter.flush(),
  };
}

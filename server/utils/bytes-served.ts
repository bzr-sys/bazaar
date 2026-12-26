import type { BazaarStores } from "../bazaar/stores.ts";
import { watchdogLogger } from "../logger.ts";
import { bytesServedTotal, rateLimitExceededTotal } from "../metrics.ts";
import { limits } from "../limits/hooks.ts";
import { apiCallLimit, secondsToNextMonth, usageMonth } from "./api-usage.ts";
import { createUsageCounter } from "./usage-counter.ts";
import type { Refusal } from "./watchdog.ts";

/** The monthly download limit in `rate_limit_exceeded_total` and logs */
export const monthlyDownloadLimit = "downloads:monthly";

export interface BytesServed {
  /** Counts bytes a user downloaded from an owner's app DB */
  record(userId: string, ownerId: string, appId: string, bytes: number): void;
  /**
   * A refusal when `bytes` more pass the user's monthly download limit,
   * whatever the rate limit mode, like storage. Allowed when the usage or
   * limit can't be read.
   */
  checkMonth(userId: string, bytes: number): Promise<Refusal | null>;
  /** Bytes the user downloaded in `month` that aren't in the DB yet */
  pending(userId: string, month: string): number;
  /** Adds the bytes recorded since the last flush to the DB */
  flush(): Promise<void>;
}

const gb = 1024 ** 3;

/** The monthly download limit for an API call limit */
export function downloadLimit(apiCalls: number): number {
  return limits().downloadLimit(apiCalls);
}

/**
 * Counts bytes served in memory and adds them to `bytes_served` every
 * `intervalMs`. A user's monthly limit comes from their API calls
 * (`Limits.downloadLimit`).
 */
export function createBytesServed(
  stores: BazaarStores,
  intervalMs = 60_000,
): BytesServed {
  const counter = createUsageCounter<{
    userId: string;
    ownerId: string;
    month: string;
    appId: string;
  }>(
    "Bytes served",
    // Counted in the user's home
    (id, fields, bytes) => stores.bytesServed.add({ id, ...fields, bytes }),
    intervalMs,
  );
  // Users over the limit this month, logged once each
  let logged = { month: "", users: new Set<string>() };

  /** The user's monthly limit, or null when it can't be read */
  async function limitOf(userId: string): Promise<number | null> {
    const user = await stores.users.account(userId);
    if (!user.success || !user.value) return null;
    const calls = await apiCallLimit(stores, user.value);
    if (!calls.success) return null;
    return downloadLimit(calls.value);
  }

  const pending = (userId: string, month: string) =>
    counter.pending((f) => f.userId === userId && f.month === month);

  return {
    record(userId, ownerId, appId, bytes) {
      bytesServedTotal.inc(bytes);
      const month = usageMonth();
      counter.add(
        `${userId}_${month}_${appId}_${ownerId}`,
        { userId, ownerId, month, appId },
        bytes,
      );
    },
    async checkMonth(userId, bytes) {
      const now = new Date();
      const month = usageMonth(now);
      const rows = await stores.bytesServed.of(userId, { filter: { month } });
      if (!rows.success) {
        watchdogLogger.error(
          { err: rows.error, userId },
          "Monthly download check failed",
        );
        return null;
      }
      const used =
        rows.value.reduce((sum, row) => sum + row.bytes, 0) +
        pending(userId, month);
      // Every limit is at least the floor: no need to read it
      if (used + bytes <= limits().downloadFloor) return null;
      const limit = await limitOf(userId);
      if (limit === null) {
        watchdogLogger.error({ userId }, "Monthly download limit not read");
        return null;
      }
      if (used + bytes <= limit) return null;

      const label = `${Math.round((limit / gb) * 10) / 10} GB`;
      rateLimitExceededTotal.inc({
        limit: monthlyDownloadLimit,
        mode: "enforce",
      });
      if (logged.month !== month) logged = { month, users: new Set() };
      if (!logged.users.has(userId)) {
        logged.users.add(userId);
        watchdogLogger.warn(
          { apiName: monthlyDownloadLimit, userId, limit: label, used },
          "Rate limit exceeded",
        );
      }
      return {
        message: limits().refusals.downloads(label),
        retryAfterSeconds: secondsToNextMonth(now),
        limit: "downloads",
      };
    },
    pending,
    flush: () => counter.flush(),
  };
}

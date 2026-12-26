import { watchdogLogger } from "../logger.ts";
import { rateLimitExceededTotal } from "../metrics.ts";
import {
  rateLimits,
  socketEventLimit,
  type RateLimit,
} from "../limits/constants.ts";

export interface Refusal {
  message: string;
  retryAfterSeconds: number;
  /** The calling user's limit that refused */
  limit: "rate" | "apiCalls" | "downloads";
}

export interface Watchdog {
  /** Counts `amount` for a user and app. A refusal when over a limit, else null */
  inc(
    apiName: string,
    userId: string,
    appId: string,
    amount?: number,
  ): Refusal | null;
  /** Gives back what `inc` counted for something that wasn't served */
  dec(apiName: string, userId: string, appId: string, amount: number): void;
}

/** `enforce` refuses over a limit, `log` only logs that it would have */
export type WatchdogMode = "enforce" | "log";

interface Window {
  start: number;
  windowMs: number;
  count: number;
  logged: boolean;
}

/**
 * Counts in memory per name, user and app, in fixed windows that start with
 * the first call: this process's count.
 * Reports totals and each name's highest window to the log every hour.
 */
export function rateLimitWatchdog(mode: WatchdogMode): Watchdog {
  const windows = new Map<string, Window>();
  const stats: Record<string, number> = {};
  let peaks: Record<string, number> = {};

  setInterval(
    () => {
      watchdogLogger.info({ mode, stats, peaks }, "Watchdog stats");
      peaks = {};
    },
    1000 * 60 * 60,
  ).unref();

  setInterval(() => {
    const now = Date.now();
    for (const [key, window] of windows) {
      if (now - window.start >= window.windowMs) windows.delete(key);
    }
  }, 1000 * 60).unref();

  const limitsOf = (apiName: string) => rateLimits[apiName] ?? socketEventLimit;
  const keyOf = (
    apiName: string,
    userId: string,
    appId: string,
    limit: RateLimit,
  ) => `${apiName}\0${userId}\0${appId}\0${limit.windowMs}`;

  /** The limit's window, a new one when the last has ended */
  function current(key: string, limit: RateLimit, now: number): Window {
    const window = windows.get(key);
    if (window && now - window.start < limit.windowMs) return window;
    const fresh = {
      start: now,
      windowMs: limit.windowMs,
      count: 0,
      logged: false,
    };
    windows.set(key, fresh);
    return fresh;
  }

  return {
    inc(apiName, userId, appId, amount = 1) {
      const now = Date.now();
      const counted = limitsOf(apiName).map((limit) => ({
        limit,
        window: current(keyOf(apiName, userId, appId, limit), limit, now),
      }));

      const over = counted.find(
        ({ limit, window }) => window.count + amount > limit.max,
      );
      if (over) {
        rateLimitExceededTotal.inc({ limit: apiName, mode });
        if (!over.window.logged) {
          over.window.logged = true;
          watchdogLogger.warn(
            { mode, apiName, userId, appId, limit: over.limit.label },
            "Rate limit exceeded",
          );
        }
        if (mode === "enforce") {
          const retryAfterSeconds = Math.ceil(
            (over.window.start + over.limit.windowMs - now) / 1000,
          );
          return {
            message: `You reached your request limit for ${apiName} (${over.limit.label}). Try again in ${retryAfterSeconds} seconds.`,
            retryAfterSeconds,
            limit: "rate",
          };
        }
      }

      stats[apiName] = (stats[apiName] ?? 0) + amount;
      for (const { window } of counted) window.count += amount;
      const highest = Math.max(...counted.map(({ window }) => window.count));
      peaks[apiName] = Math.max(peaks[apiName] ?? 0, highest);
      return null;
    },
    dec(apiName, userId, appId, amount) {
      stats[apiName] = Math.max((stats[apiName] ?? 0) - amount, 0);
      for (const limit of limitsOf(apiName)) {
        const window = windows.get(keyOf(apiName, userId, appId, limit));
        if (window) window.count = Math.max(window.count - amount, 0);
      }
    },
  };
}

/**
 * Returns a watchdog that does nothing
 */
export function mockWatchdog(): Watchdog {
  return {
    inc: () => null,
    dec: () => {},
  };
}

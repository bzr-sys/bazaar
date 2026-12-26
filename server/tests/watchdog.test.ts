import { vi } from "vitest";
import { register } from "../metrics.ts";
import {
  rateLimitNames,
  rateLimits,
  socketEventLimit,
} from "../limits/constants.ts";
import { rateLimitWatchdog } from "../utils/watchdog.ts";

const event = "v1:collection:getAll";
const max = socketEventLimit[0]!.max;
const gb = 1024 ** 3;

describe("rate limit watchdog", () => {
  beforeEach(() => {
    vi.useFakeTimers();
  });
  afterEach(() => {
    vi.useRealTimers();
  });

  describe("enforce", () => {
    it("refuses the call after the limit, saying which and when to retry", () => {
      const watchdog = rateLimitWatchdog("enforce");
      for (let i = 0; i < max; i++) {
        expect(watchdog.inc(event, "u1", "a1")).toBeNull();
      }
      vi.advanceTimersByTime(10_000);
      expect(watchdog.inc(event, "u1", "a1")).toEqual({
        message: `You reached your request limit for ${event} (1200 per minute). Try again in 50 seconds.`,
        retryAfterSeconds: 50,
        limit: "rate",
      });
    });

    it("counts each event, user and app apart", () => {
      const watchdog = rateLimitWatchdog("enforce");
      for (let i = 0; i < max; i++) watchdog.inc(event, "u1", "a1");
      expect(watchdog.inc(event, "u1", "a1")).not.toBeNull();
      expect(watchdog.inc("v1:contacts:list", "u1", "a1")).toBeNull();
      expect(watchdog.inc(event, "u2", "a1")).toBeNull();
      expect(watchdog.inc(event, "u1", "a2")).toBeNull();
    });

    it("allows calls again in the next window, and refused calls don't extend it", () => {
      const watchdog = rateLimitWatchdog("enforce");
      for (let i = 0; i < max; i++) watchdog.inc(event, "u1", "a1");
      vi.advanceTimersByTime(59_000);
      expect(watchdog.inc(event, "u1", "a1")).not.toBeNull();
      vi.advanceTimersByTime(1_000);
      expect(watchdog.inc(event, "u1", "a1")).toBeNull();
    });

    it("has a much lower limit for email, per hour and per day", () => {
      const watchdog = rateLimitWatchdog("enforce");
      const [perHour, perDay] = rateLimits[rateLimitNames.email]!;
      expect(perHour!.max).toBeLessThan(max / 10);

      expect(
        watchdog.inc(rateLimitNames.email, "u1", "a1", perHour!.max),
      ).toBeNull();
      expect(watchdog.inc(rateLimitNames.email, "u1", "a1")?.message).toContain(
        "100 recipients per hour",
      );

      // Each hour's allowance until the day's is used
      for (let sent = perHour!.max; sent < perDay!.max; sent += perHour!.max) {
        vi.advanceTimersByTime(60 * 60_000);
        expect(
          watchdog.inc(rateLimitNames.email, "u1", "a1", perHour!.max),
        ).toBeNull();
      }
      vi.advanceTimersByTime(60 * 60_000);
      expect(watchdog.inc(rateLimitNames.email, "u1", "a1")?.message).toContain(
        "300 recipients per day",
      );
    });

    it("counts amounts, and refuses an amount that would pass the limit", () => {
      const watchdog = rateLimitWatchdog("enforce");
      const name = rateLimitNames.downloadBytes;
      expect(watchdog.inc(name, "u1", "a1", 4 * gb)).toBeNull();
      expect(watchdog.inc(name, "u1", "a1", 2 * gb)?.message).toContain(
        "5 GB per hour",
      );
      // The refused 2 GB didn't count
      expect(watchdog.inc(name, "u1", "a1", gb)).toBeNull();
    });

    it("gives back what wasn't served", () => {
      const watchdog = rateLimitWatchdog("enforce");
      const name = rateLimitNames.downloadBytes;
      watchdog.inc(name, "u1", "a1", 5 * gb);
      expect(watchdog.inc(name, "u1", "a1", gb)).not.toBeNull();
      watchdog.dec(name, "u1", "a1", gb);
      expect(watchdog.inc(name, "u1", "a1", gb)).toBeNull();
    });
  });

  describe("log", () => {
    it("refuses nothing, and counts what it would have refused", async () => {
      const metric = () =>
        register
          .getSingleMetric("rate_limit_exceeded_total")!
          .get()
          .then(
            (m) =>
              m.values.find(
                (v) => v.labels.limit === event && v.labels.mode === "log",
              )?.value ?? 0,
          );
      const before = await metric();

      const watchdog = rateLimitWatchdog("log");
      for (let i = 0; i < max + 5; i++) {
        expect(watchdog.inc(event, "u1", "a1")).toBeNull();
      }
      expect(await metric()).toBe(before + 5);
    });
  });
});

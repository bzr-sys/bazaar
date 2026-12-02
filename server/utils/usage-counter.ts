import type { DbError } from "../types/db-error.ts";
import type { Result } from "../types/result.ts";
import { apiLogger } from "../logger.ts";

export interface UsageCounter<F> {
  add(id: string, fields: F, amount: number): void;
  /** What's counted and not written yet, of the entries `match` picks */
  pending(match: (fields: F) => boolean): number;
  /** Adds the amounts counted since the last flush to the DB */
  flush(): Promise<void>;
}

/** Counts in memory and writes the amounts every `intervalMs` */
export function createUsageCounter<F>(
  name: string,
  write: (
    id: string,
    fields: F,
    amount: number,
  ) => Promise<Result<unknown, DbError>>,
  intervalMs: number,
): UsageCounter<F> {
  let pending = new Map<string, { fields: F; amount: number }>();
  let flushing = Promise.resolve();

  async function writeAll() {
    const batch = pending;
    pending = new Map();
    for (const [id, entry] of batch) {
      const result = await write(id, entry.fields, entry.amount);
      if (!result.success) {
        apiLogger.error({ err: result.error, id }, `${name} write failed`);
        // Keep the amount for the next flush
        const next = pending.get(id);
        if (next) next.amount += entry.amount;
        else pending.set(id, entry);
      }
    }
  }

  const counter: UsageCounter<F> = {
    add(id, fields, amount) {
      const entry = pending.get(id);
      if (entry) entry.amount += amount;
      else pending.set(id, { fields, amount });
    },
    pending(match) {
      let total = 0;
      for (const entry of pending.values()) {
        if (match(entry.fields)) total += entry.amount;
      }
      return total;
    },
    flush() {
      // One write at a time, so read-then-update never races itself
      flushing = flushing
        .then(writeAll)
        .catch((err) => apiLogger.error({ err }, `${name} flush failed`));
      return flushing;
    },
  };
  setInterval(() => void counter.flush(), intervalMs).unref();
  return counter;
}

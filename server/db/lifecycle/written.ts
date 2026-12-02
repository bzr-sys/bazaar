/**
 * Bytes written to each storage pool since its usage was last read: usage
 * only updates hourly. Of one server process. Per stores,
 * as each test has its own.
 */
const writtenByStores = new WeakMap<
  object,
  Map<string, { bytes: number; measuredAt: number }>
>();

export function writtenTo(
  stores: object,
  pool: string,
): { bytes: number; measuredAt: number } {
  const written = writtenByStores.get(stores) ?? new Map();
  writtenByStores.set(stores, written);
  const entry = written.get(pool) ?? { bytes: 0, measuredAt: 0 };
  written.set(pool, entry);
  return entry;
}

/** The space check has just read every pool */
export function forgetWritten(stores: object): void {
  writtenByStores.delete(stores);
}

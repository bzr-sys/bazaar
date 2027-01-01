import type { BazaarApp, BazaarContext } from "../index.js";

type Held = { context: Promise<BazaarContext>; users: number };

const pools = new WeakMap<BazaarApp, Map<string, Held>>();

/**
 * A context on `ownerId`'s database, shared by everyone holding it and
 * closed when the last one lets go.
 * @returns The context and the function that lets go of it
 */
export function holdContext(
  bzr: BazaarApp,
  ownerId: string,
): { context: Promise<BazaarContext>; release: () => void } {
  let pool = pools.get(bzr);
  if (pool === undefined) {
    pool = new Map();
    pools.set(bzr, pool);
  }
  let held = pool.get(ownerId);
  if (held === undefined) {
    const context = bzr.createContext({ ownerId });
    held = { context, users: 0 };
    const h = held;
    // A failed one isn't kept: the next one tries again
    context.catch(() => {
      if (pool.get(ownerId) === h) pool.delete(ownerId);
    });
    pool.set(ownerId, held);
  }
  held.users++;
  const h = held;
  let released = false;
  return {
    context: held.context,
    release: () => {
      if (released) return;
      released = true;
      if (--h.users > 0) return;
      if (pool.get(ownerId) === h) pool.delete(ownerId);
      h.context.then(
        (c) => c.close(),
        () => {},
      );
    },
  };
}

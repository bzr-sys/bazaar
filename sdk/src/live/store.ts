/**
 * A value that changes over time, as frameworks want it: read it with `get`,
 * hear of changes with `subscribe`. What it watches on the server runs only
 * while it has subscribers.
 */
export interface Store<S> {
  /** The current state: the same object until it changes */
  get(): S;
  /** @returns A function that stops listening */
  subscribe(onChange: () => void): () => void;
}

/**
 * A store that runs `start` from its first subscriber until its last one
 * leaves. It stops a tick later, so a framework that subscribes again at once
 * (React's StrictMode, a re-render) doesn't subscribe anew on the server.
 */
export function lazyStore<S>(
  initial: S,
  start: (set: (state: S) => void) => () => void,
): Store<S> {
  let state = initial;
  const listeners = new Set<() => void>();
  let stop: (() => void) | undefined;
  const set = (next: S) => {
    state = next;
    for (const l of [...listeners]) l();
  };
  return {
    get: () => state,
    subscribe(onChange) {
      const l = () => onChange();
      listeners.add(l);
      if (stop === undefined) stop = start(set);
      return () => {
        if (!listeners.delete(l)) return;
        setTimeout(() => {
          if (listeners.size > 0 || stop === undefined) return;
          stop();
          stop = undefined;
          state = initial;
        });
      };
    },
  };
}

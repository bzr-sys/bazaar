/**
 * Shared test fixtures: constants and utilities.
 */

export const GB = 1024 * 1024 * 1024;

/**
 * Wraps a done-callback-style test body as a Promise for vitest.
 * Used by Socket.IO API tests that receive a done callback.
 */
export const asyncTest = (fn: (done: (err?: unknown) => void) => void) => () =>
  new Promise<void>((resolve, reject) =>
    fn((err) => (err != null ? reject(err) : resolve())),
  );

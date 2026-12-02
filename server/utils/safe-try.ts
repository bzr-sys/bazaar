/**
 * Go-style error handling for async operations.
 * Returns a tuple of [error, result] instead of throwing.
 */
export async function safeTry<T, E = Error>(
  promise: Promise<T>,
): Promise<[null, T] | [E, null]> {
  try {
    const result = await promise;
    return [null, result];
  } catch (error) {
    return [error as E, null];
  }
}

/**
 * Go-style error handling for synchronous operations.
 * Returns a tuple of [error, result] instead of throwing.
 */
export function safeTrySync<T, E = Error>(fn: () => T): [null, T] | [E, null] {
  try {
    const result = fn();
    return [null, result];
  } catch (error) {
    return [error as E, null];
  }
}

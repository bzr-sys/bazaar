import type { ApiError } from "./api.ts";

export type Result<T, E = ApiError> =
  | { success: true; value: T; error?: undefined }
  | { success: false; error: E; value?: undefined };

export function ok<T>(value: T): Result<T, never> {
  return { success: true, value };
}

export function err<E = ApiError>(error: E): Result<never, E> {
  return { success: false, error };
}

export function unwrap<T>(result: Result<T, { message: string }>): T {
  if (!result.success) throw new Error(result.error.message);
  return result.value;
}

/**
 * Abstraction for binary blob storage.
 * Implementations: filesystem (dev/mock) and S3 (prod).
 */
export interface BlobStore {
  /** Store a blob at the given key. */
  put(
    key: string,
    data: Buffer,
    contentType: string,
    meta?: Record<string, unknown>,
  ): Promise<void>;

  /** Store a blob only if the key is free, atomically. False if it's taken. */
  putIfAbsent(key: string, data: Buffer, contentType: string): Promise<boolean>;

  /** Retrieve a blob by key. Returns null if not found. */
  get(key: string): Promise<{ data: Buffer; contentType: string } | null>;

  /** Delete a blob by key. No-op if not found. */
  delete(key: string): Promise<void>;

  /** Check if a blob exists at the given key. */
  exists(key: string): Promise<boolean>;
}

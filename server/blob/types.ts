import type { Readable } from "node:stream";

/** A stored blob, as listed */
export interface BlobEntry {
  key: string;
  size: number;
  lastModified: Date;
}

/** Bytes `start` to `end`, both inclusive; no `end` means to the last byte */
export interface BlobRange {
  start: number;
  end?: number;
}

/** A blob's bytes as a stream, whole or a range */
export interface BlobStream {
  body: Readable;
  contentType: string;
  /** Size of the whole blob */
  size: number;
  /** First byte sent */
  start: number;
  /** Last byte sent, inclusive. Below `start` when nothing is sent. */
  end: number;
  /** Quoted, of the whole blob; changes when it's replaced */
  etag: string;
}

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

  /**
   * Stream a blob, or a range of it. Null if not found. A range starting past
   * the end sends nothing: `start` > `end`, compare `start` with `size`.
   */
  getStream(key: string, range?: BlobRange): Promise<BlobStream | null>;

  /** Store a file from disk, streamed. */
  putFile(key: string, file: string, contentType: string): Promise<void>;

  /** Copy a blob and its meta to another key, in the store. False if not found. */
  copy(from: string, to: string): Promise<boolean>;

  /** Delete a blob by key. No-op if not found. */
  delete(key: string): Promise<void>;

  /** Delete every blob whose key starts with `prefix`; how many. Empty prefix refused. */
  deletePrefix(prefix: string): Promise<number>;

  /** Every blob whose key starts with `prefix`. */
  list(prefix: string): Promise<BlobEntry[]>;

  /** Check if a blob exists at the given key. */
  exists(key: string): Promise<boolean>;
}

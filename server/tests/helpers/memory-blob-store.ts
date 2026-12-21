import { createHash } from "node:crypto";
import { Readable } from "node:stream";
import type { BlobStore } from "../../blob/types.ts";

/** A BlobStore in memory; `blobs` holds what's put */
export function memoryBlobStore(
  blobs = new Map<string, { data: Buffer; contentType: string }>(),
): BlobStore & { blobs: typeof blobs } {
  const list = (prefix: string) =>
    [...blobs]
      .filter(([key]) => key.startsWith(prefix))
      .map(([key, b]) => ({
        key,
        size: b.data.length,
        lastModified: new Date(),
      }));
  return {
    blobs,
    put: async (key, data, contentType) => {
      blobs.set(key, { data, contentType });
    },
    putIfAbsent: async (key, data, contentType) => {
      if (blobs.has(key)) return false;
      blobs.set(key, { data, contentType });
      return true;
    },
    get: async (key) => blobs.get(key) ?? null,
    getStream: async (key, range) => {
      const blob = blobs.get(key);
      if (blob == null) return null;
      const size = blob.data.length;
      const start = range?.start ?? 0;
      const end = Math.min(range?.end ?? size - 1, size - 1);
      return {
        body: Readable.from(
          start > end ? [] : [blob.data.subarray(start, end + 1)],
        ),
        contentType: blob.contentType,
        size,
        start,
        end,
        etag: `"${createHash("sha1").update(blob.data).digest("hex")}"`,
      };
    },
    delete: async (key) => {
      blobs.delete(key);
    },
    deletePrefix: async (prefix) => {
      const keys = list(prefix);
      for (const { key } of keys) blobs.delete(key);
      return keys.length;
    },
    list: async (prefix) => list(prefix),
    exists: async (key) => blobs.has(key),
  };
}

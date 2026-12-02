import fs from "node:fs";
import path from "node:path";
import type { BlobStore } from "./types.ts";

/**
 * Filesystem-backed BlobStore for dev/mock use.
 * Stores blobs at {basePath}/{key} with a {key}.meta JSON sidecar
 * containing the full FileRecord for disaster recovery.
 */
export function getFsBlobStore(basePath: string): BlobStore {
  fs.mkdirSync(basePath, { recursive: true });

  const resolve = (key: string) => path.join(basePath, key);
  const metaPath = (key: string) => resolve(key) + ".meta";

  return {
    async put(
      key: string,
      data: Buffer,
      contentType: string,
      meta?: Record<string, unknown>,
    ): Promise<void> {
      const filePath = resolve(key);
      fs.mkdirSync(path.dirname(filePath), { recursive: true });
      fs.writeFileSync(filePath, data);
      const metaObj = { contentType, ...(meta ?? {}) };
      fs.writeFileSync(metaPath(key), JSON.stringify(metaObj));
    },

    async putIfAbsent(
      key: string,
      data: Buffer,
      contentType: string,
    ): Promise<boolean> {
      const filePath = resolve(key);
      fs.mkdirSync(path.dirname(filePath), { recursive: true });
      try {
        fs.writeFileSync(filePath, data, { flag: "wx" });
      } catch (e: unknown) {
        if ((e as NodeJS.ErrnoException).code === "EEXIST") return false;
        throw e;
      }
      fs.writeFileSync(metaPath(key), JSON.stringify({ contentType }));
      return true;
    },

    async get(
      key: string,
    ): Promise<{ data: Buffer; contentType: string } | null> {
      const filePath = resolve(key);
      if (!fs.existsSync(filePath)) return null;
      const data = fs.readFileSync(filePath);
      let contentType = "application/octet-stream";
      const mp = metaPath(key);
      if (fs.existsSync(mp)) {
        try {
          const meta = JSON.parse(fs.readFileSync(mp, "utf-8"));
          if (typeof meta.contentType === "string" && meta.contentType !== "")
            contentType = meta.contentType;
        } catch {
          // ignore corrupt meta
        }
      }
      return { data, contentType };
    },

    async delete(key: string): Promise<void> {
      const filePath = resolve(key);
      if (fs.existsSync(filePath)) fs.unlinkSync(filePath);
      const mp = metaPath(key);
      if (fs.existsSync(mp)) fs.unlinkSync(mp);
    },

    async exists(key: string): Promise<boolean> {
      return fs.existsSync(resolve(key));
    },
  };
}

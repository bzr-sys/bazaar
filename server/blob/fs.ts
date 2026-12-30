import fs from "node:fs";
import path from "node:path";
import { Readable } from "node:stream";
import type { BlobEntry, BlobStore } from "./types.ts";

/**
 * Filesystem-backed BlobStore for dev/mock use.
 * Stores blobs at {basePath}/{key} with a {key}.meta JSON sidecar
 * containing the full FileRecord for disaster recovery.
 */
export function getFsBlobStore(basePath: string): BlobStore {
  fs.mkdirSync(basePath, { recursive: true });

  const resolve = (key: string) => path.join(basePath, key);
  const metaPath = (key: string) => resolve(key) + ".meta";

  const contentTypeOf = (key: string): string => {
    const mp = metaPath(key);
    if (fs.existsSync(mp)) {
      try {
        const meta = JSON.parse(fs.readFileSync(mp, "utf-8"));
        if (typeof meta.contentType === "string" && meta.contentType !== "")
          return meta.contentType;
      } catch {
        // ignore corrupt meta
      }
    }
    return "application/octet-stream";
  };

  const list = (prefix: string): BlobEntry[] => {
    // Walk only the deepest directory the prefix names
    const slash = prefix.lastIndexOf("/");
    const start = resolve(prefix.slice(0, slash + 1));
    const entries: BlobEntry[] = [];
    const walk = (dir: string) => {
      if (!fs.existsSync(dir)) return;
      for (const d of fs.readdirSync(dir, { withFileTypes: true })) {
        const full = path.join(dir, d.name);
        if (d.isDirectory()) {
          walk(full);
          continue;
        }
        const key = path.relative(basePath, full).split(path.sep).join("/");
        if (!key.startsWith(prefix)) continue;
        // A sidecar: `{key}.meta` next to its blob
        if (key.endsWith(".meta") && fs.existsSync(full.slice(0, -5))) continue;
        const stat = fs.statSync(full);
        entries.push({ key, size: stat.size, lastModified: stat.mtime });
      }
    };
    walk(start);
    return entries;
  };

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

    async putFile(key: string, file: string, contentType: string) {
      const filePath = resolve(key);
      fs.mkdirSync(path.dirname(filePath), { recursive: true });
      fs.copyFileSync(file, filePath);
      fs.writeFileSync(metaPath(key), JSON.stringify({ contentType }));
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
      return { data, contentType: contentTypeOf(key) };
    },

    async getStream(key, range) {
      let fd: number;
      try {
        // Opened now: the bytes sent are of the file stated, a delete later
        // doesn't fail the stream
        fd = fs.openSync(resolve(key), "r");
      } catch (e: unknown) {
        if ((e as NodeJS.ErrnoException).code === "ENOENT") return null;
        throw e;
      }
      const { size, mtimeMs } = fs.fstatSync(fd);
      const etag = `"${size.toString(36)}-${Math.floor(mtimeMs * 1000).toString(36)}"`;
      const start = range?.start ?? 0;
      const end = Math.min(range?.end ?? size - 1, size - 1);
      if (start > end) fs.closeSync(fd);
      const body =
        start > end
          ? Readable.from([])
          : fs.createReadStream("", { fd, start, end });
      return { body, contentType: contentTypeOf(key), size, start, end, etag };
    },

    async copy(from: string, to: string): Promise<boolean> {
      if (!fs.existsSync(resolve(from))) return false;
      fs.mkdirSync(path.dirname(resolve(to)), { recursive: true });
      // A new file: modified now, as S3's copy
      fs.copyFileSync(resolve(from), resolve(to));
      if (fs.existsSync(metaPath(from)))
        fs.copyFileSync(metaPath(from), metaPath(to));
      return true;
    },

    async delete(key: string): Promise<void> {
      const filePath = resolve(key);
      if (fs.existsSync(filePath)) fs.unlinkSync(filePath);
      const mp = metaPath(key);
      if (fs.existsSync(mp)) fs.unlinkSync(mp);
    },

    async deletePrefix(prefix: string): Promise<number> {
      if (prefix === "") throw new Error("deletePrefix: empty prefix");
      const keys = list(prefix);
      for (const { key } of keys) {
        fs.unlinkSync(resolve(key));
        if (fs.existsSync(metaPath(key))) fs.unlinkSync(metaPath(key));
      }
      return keys.length;
    },

    async list(prefix: string): Promise<BlobEntry[]> {
      return list(prefix);
    },

    async exists(key: string): Promise<boolean> {
      return fs.existsSync(resolve(key));
    },
  };
}

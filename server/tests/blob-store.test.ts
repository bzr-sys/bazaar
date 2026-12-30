import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { text } from "node:stream/consumers";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { getFsBlobStore } from "../blob/fs.ts";
import { getS3BlobStore } from "../blob/s3.ts";
import type { BlobStore } from "../blob/types.ts";

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "blob-store-"));
afterAll(() => fs.rmSync(tmp, { recursive: true, force: true }));

const cases: { name: string; store: () => BlobStore }[] = [
  { name: "fs", store: () => getFsBlobStore(path.join(tmp, "fs")) },
];
// S3 only against a test bucket given in the environment, e.g. a local MinIO
if (process.env.TEST_S3_BUCKET != null) {
  cases.push({
    name: "s3",
    store: () =>
      getS3BlobStore({
        bucket: process.env.TEST_S3_BUCKET as string,
        endpoint: process.env.TEST_S3_ENDPOINT,
        accessKeyId: process.env.TEST_S3_ACCESS_KEY_ID,
        secretAccessKey: process.env.TEST_S3_SECRET_ACCESS_KEY,
      }),
  });
}

for (const c of cases) {
  describe(`BlobStore – ${c.name}`, () => {
    let store: BlobStore;
    // Own prefix per run, so a shared bucket starts empty
    const p = `t${Date.now()}/`;

    beforeAll(async () => {
      store = c.store();
      await store.put(`${p}db1/a`, Buffer.from("0123456789"), "text/plain", {
        id: "a",
      });
      await store.put(`${p}db1/sub/b`, Buffer.from("bb"), "image/png");
      await store.put(`${p}db10/c`, Buffer.from("c"), "text/plain");
      await store.put(`${p}db2/empty`, Buffer.alloc(0), "text/plain");
    });

    afterAll(async () => {
      await store.deletePrefix(p);
    });

    it("lists keys under a prefix, sizes, no sidecars", async () => {
      const all = await store.list(p);
      expect(all.map((e) => e.key).sort()).toEqual([
        `${p}db1/a`,
        `${p}db1/sub/b`,
        `${p}db10/c`,
        `${p}db2/empty`,
      ]);
      const a = all.find((e) => e.key === `${p}db1/a`);
      expect(a?.size).toBe(10);
      expect(Date.now() - (a?.lastModified.getTime() ?? 0)).toBeLessThan(
        60_000,
      );
      // "db1/" does not take "db10/"
      expect((await store.list(`${p}db1/`)).map((e) => e.key).sort()).toEqual([
        `${p}db1/a`,
        `${p}db1/sub/b`,
      ]);
      // A prefix that isn't a whole segment
      expect((await store.list(`${p}db1`)).length).toBe(3);
      expect(await store.list(`${p}none/`)).toEqual([]);
    });

    it("streams a whole blob", async () => {
      const s = await store.getStream(`${p}db1/a`);
      expect(s).not.toBeNull();
      expect(s?.contentType).toBe("text/plain");
      expect(s?.size).toBe(10);
      expect([s?.start, s?.end]).toEqual([0, 9]);
      expect(await text(s!.body)).toBe("0123456789");
    });

    it("streams a range", async () => {
      const s = await store.getStream(`${p}db1/a`, { start: 2, end: 4 });
      expect([s?.size, s?.start, s?.end]).toEqual([10, 2, 4]);
      expect(await text(s!.body)).toBe("234");
    });

    it("streams an open range and clamps the end", async () => {
      const open = await store.getStream(`${p}db1/a`, { start: 7 });
      expect([open?.start, open?.end]).toEqual([7, 9]);
      expect(await text(open!.body)).toBe("789");
      const long = await store.getStream(`${p}db1/a`, { start: 8, end: 99 });
      expect([long?.start, long?.end]).toEqual([8, 9]);
      expect(await text(long!.body)).toBe("89");
    });

    it("a range past the end sends nothing and says the size", async () => {
      const s = await store.getStream(`${p}db1/a`, { start: 10 });
      expect(s?.size).toBe(10);
      expect(s!.start).toBeGreaterThan(s!.end);
      expect(await text(s!.body)).toBe("");
    });

    it("streams an empty blob", async () => {
      const s = await store.getStream(`${p}db2/empty`);
      expect(s?.size).toBe(0);
      expect(await text(s!.body)).toBe("");
    });

    it("the etag is of the whole blob and changes on replace", async () => {
      const whole = await store.getStream(`${p}db1/a`);
      const part = await store.getStream(`${p}db1/a`, { start: 2, end: 4 });
      whole!.body.destroy();
      part!.body.destroy();
      expect(whole!.etag).toMatch(/^".+"$/);
      expect(part!.etag).toBe(whole!.etag);
      await store.put(`${p}db10/c`, Buffer.from("c1"), "text/plain");
      const before = await store.getStream(`${p}db10/c`);
      before!.body.destroy();
      await new Promise((r) => setTimeout(r, 5));
      await store.put(`${p}db10/c`, Buffer.from("c2"), "text/plain");
      const after = await store.getStream(`${p}db10/c`);
      after!.body.destroy();
      expect(after!.etag).not.toBe(before!.etag);
    });

    it("missing key streams null", async () => {
      expect(await store.getStream(`${p}nope`)).toBeNull();
      expect(await store.getStream(`${p}nope`, { start: 5 })).toBeNull();
    });

    it("copies a blob with its type, as new; a missing one not", async () => {
      expect(await store.copy(`${p}db1/a`, `${p}trash/db1/a`)).toBe(true);
      expect(await store.get(`${p}trash/db1/a`)).toEqual({
        data: Buffer.from("0123456789"),
        contentType: "text/plain",
      });
      expect(await store.exists(`${p}db1/a`)).toBe(true);
      const [copy] = await store.list(`${p}trash/db1/a`);
      expect(Date.now() - (copy?.lastModified.getTime() ?? 0)).toBeLessThan(
        60_000,
      );
      expect(await store.copy(`${p}nope`, `${p}trash/nope`)).toBe(false);
      expect(await store.exists(`${p}trash/nope`)).toBe(false);
    });

    it("puts a file from disk", async () => {
      const file = path.join(tmp, "upload.db");
      fs.writeFileSync(file, "sqlite bytes");
      await store.putFile(`${p}trash/x.db`, file, "application/vnd.sqlite3");
      expect(await store.get(`${p}trash/x.db`)).toEqual({
        data: Buffer.from("sqlite bytes"),
        contentType: "application/vnd.sqlite3",
      });
    });

    it("deletes a prefix, nothing else", async () => {
      expect(await store.deletePrefix(`${p}db1/`)).toBe(2);
      expect(await store.exists(`${p}db1/a`)).toBe(false);
      expect(await store.exists(`${p}db1/sub/b`)).toBe(false);
      expect(await store.exists(`${p}db10/c`)).toBe(true);
      expect(await store.list(`${p}db1/`)).toEqual([]);
      expect(await store.deletePrefix(`${p}db1/`)).toBe(0);
    });

    it("refuses an empty prefix", async () => {
      await expect(store.deletePrefix("")).rejects.toThrow(
        "deletePrefix: empty prefix",
      );
      expect(await store.exists(`${p}db10/c`)).toBe(true);
    });
  });
}

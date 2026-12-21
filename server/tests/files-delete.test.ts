import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { getFsBlobStore } from "../blob/fs.ts";
import { sweepFiles } from "../blob/sweep.ts";
import type { BlobStore } from "../blob/types.ts";
import { deleteDatabase } from "../controllers/databases.ts";
import { replaceFile } from "../controllers/files.ts";
import { collectionNames, getDbName } from "../db/names.ts";
import type { Request, Response } from "../types/index.ts";
import { unwrap } from "../types/result.ts";
import { createAppDB, useTestContext } from "./helpers/context.ts";
import { getDbCases } from "./helpers/db-cases.ts";

const ownerId = "fc8ebcd5-5751-4bd0-9266-2ae5bfdb0587";
const appId = "app1";
const dbName = getDbName(ownerId, appId);
const DAY = 24 * 60 * 60 * 1000;

/** Answers of a REST handler called directly */
function fakeRes() {
  const sent: { status?: number; body?: unknown } = {};
  const res = {
    headersSent: false,
    status(code: number) {
      sent.status = code;
      return res;
    },
    json(body: unknown) {
      sent.body = body;
    },
    send(body: unknown) {
      sent.body = body;
    },
  };
  return { sent, res: res as unknown as Response };
}

/** A blob put `ageMs` ago (fs: its mtime) */
function age(root: string, key: string, ageMs: number) {
  const t = new Date(Date.now() - ageMs);
  fs.utimesSync(path.join(root, key), t, t);
}

for (const t of getDbCases()) {
  describe(`Deleting files – ${t.name}`, () => {
    const ctx = useTestContext({ factory: t.factory });
    let root: string;
    let store: BlobStore;

    beforeEach(async () => {
      root = fs.mkdtempSync(path.join(os.tmpdir(), "files-delete-"));
      store = getFsBlobStore(root);
      (ctx().serverConfig as unknown as Record<string, unknown>).blobStore =
        store;
      unwrap(
        await ctx().db.insertOne(collectionNames.users, {
          id: ownerId,
          name: "Owner",
          handle: "owner",
          email: "owner@test.com",
        }),
      );
      unwrap(
        await ctx().db.insertOne(collectionNames.teams, {
          id: ownerId,
          name: "Me",
          ownerType: "user",
          ownerId,
          primary: true,
          admins: [ownerId],
          members: [],
          requests: [],
          invites: [],
        }),
      );
      const db = await createAppDB(ctx().dbs, dbName, ownerId);
      for (const id of ["f1", "f2"]) {
        unwrap(
          await db.insertOne(collectionNames.files, {
            id,
            filename: `${id}.txt`,
            contentType: "text/plain",
            size: 2,
            path: "docs/",
            createdAt: new Date().toISOString(),
            createdBy: ownerId,
            metadata: { tag: id },
          }),
        );
        await store.put(`${dbName}/${id}`, Buffer.from(id), "text/plain", {
          id,
        });
      }
    });
    afterEach(() => fs.rmSync(root, { recursive: true, force: true }));

    describe("deleting a DB", () => {
      it("deletes its files, no one else's", async () => {
        // A DB whose name starts the same
        const neighbour = `${dbName}x/f9`;
        await store.put(neighbour, Buffer.from("x"), "text/plain");
        const { sent, res } = fakeRes();
        await deleteDatabase(ctx().serverConfig)(
          {
            user: ownerId,
            params: { databaseName: dbName },
          } as unknown as Request,
          res,
        );
        expect(sent).toEqual({ status: 200, body: { name: dbName } });
        expect(await ctx().appData.exists(dbName)).toBe(false);
        expect(await store.list(`${dbName}/`)).toEqual([]);
        expect(await store.exists(neighbour)).toBe(true);
      });

      it("is deleted when its files can't be", async () => {
        vi.spyOn(store, "deletePrefix").mockRejectedValueOnce(
          new Error("storage down"),
        );
        const { sent, res } = fakeRes();
        await deleteDatabase(ctx().serverConfig)(
          {
            user: ownerId,
            params: { databaseName: dbName },
          } as unknown as Request,
          res,
        );
        expect(sent).toEqual({ status: 200, body: { name: dbName } });
        expect(await ctx().appData.exists(dbName)).toBe(false);
      });
    });

    describe("replacing a file", () => {
      it("keeps the record with the blob", async () => {
        const put = vi.spyOn(store, "put");
        const { sent, res } = fakeRes();
        const data = Buffer.from("new content");
        await replaceFile(ctx().serverConfig)(
          {
            user: ownerId,
            appId,
            params: { fileId: "f1" },
            query: {},
            body: {},
            file: { buffer: data, mimetype: "text/csv", size: data.length },
          } as unknown as Request,
          res,
        );
        expect(sent.status).toBe(200);
        expect(put).toHaveBeenCalledWith(
          `${dbName}/f1`,
          data,
          "text/csv",
          expect.objectContaining({
            id: "f1",
            filename: "f1.txt",
            contentType: "text/csv",
            size: data.length,
            path: "docs/",
            createdBy: ownerId,
          }),
        );
        // Not the app's metadata: the same as on upload
        expect(put.mock.calls[0]![3]).not.toHaveProperty("metadata");
        const meta = JSON.parse(
          fs.readFileSync(path.join(root, `${dbName}/f1.meta`), "utf-8"),
        ) as Record<string, unknown>;
        expect(meta).toMatchObject({ id: "f1", filename: "f1.txt" });
      });
    });

    describe("the sweep", () => {
      const gone = getDbName(ownerId, "gone-app");

      beforeEach(async () => {
        await store.put(`${dbName}/stray`, Buffer.from("s"), "text/plain");
        await store.put(`${gone}/g1`, Buffer.from("g"), "text/plain");
        await store.put(`${gone}/g2`, Buffer.from("g"), "text/plain");
        // Other kinds of keys in a shared bucket
        await store.put("icons/app1/abc", Buffer.from("i"), "image/png");
        await store.put("audit-logs/x.jsonl", Buffer.from("a"), "text/plain");
        for (const { key } of await store.list("")) age(root, key, 2 * DAY);
      });

      it("deletes old blobs of a DB that's gone, and those no row names", async () => {
        const deleted = await sweepFiles(ctx().appData, store)();
        expect(deleted.sort()).toEqual(
          [`${dbName}/stray`, `${gone}/g1`, `${gone}/g2`].sort(),
        );
        expect((await store.list("")).map((e) => e.key).sort()).toEqual(
          [
            `${dbName}/f1`,
            `${dbName}/f2`,
            "audit-logs/x.jsonl",
            "icons/app1/abc",
          ].sort(),
        );
      });

      it("keeps blobs younger than a day", async () => {
        age(root, `${dbName}/stray`, DAY - 60_000);
        age(root, `${gone}/g2`, DAY - 60_000);
        const deleted = await sweepFiles(ctx().appData, store)();
        expect(deleted).toEqual([`${gone}/g1`]);
        expect(await store.exists(`${dbName}/stray`)).toBe(true);
        expect(await store.exists(`${gone}/g2`)).toBe(true);
      });

      it("leaves a DB it can't open: locked by a move", async () => {
        await ctx().appData.lock([dbName]);
        try {
          const deleted = await sweepFiles(ctx().appData, store)();
          expect(deleted.sort()).toEqual([`${gone}/g1`, `${gone}/g2`].sort());
          expect(await store.exists(`${dbName}/stray`)).toBe(true);
        } finally {
          ctx().appData.unlock([dbName]);
        }
      });

      it("on a dry run, deletes nothing", async () => {
        const before = await store.list("");
        const deleted = await sweepFiles(ctx().appData, store, {
          dryRun: true,
        })();
        expect(deleted).toHaveLength(3);
        expect(await store.list("")).toHaveLength(before.length);
      });
    });
  });
}

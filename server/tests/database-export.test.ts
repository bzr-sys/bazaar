import fs from "fs";
import os from "os";
import path from "path";
import request from "supertest";
// @ts-expect-error no declaration file for better-sqlite3
import Database from "better-sqlite3";

import { loginToken } from "./helpers/login.ts";
import { server } from "../server.ts";
import { collectionNames, getDbName } from "../db/names.ts";
import { getMockDbFactory } from "../db/factory/mock.ts";
import { getSqliteDbFactory } from "../db/factory/sqlite.ts";
import type { DBFactory } from "../db/factory/types.ts";
import { unwrap } from "../types/result.ts";
import { getDbCases } from "./helpers/db-cases.ts";
import { useTestContextOnce, createAppDB } from "./helpers/context.ts";
import type { ServerConfig } from "../types/config.ts";
import type http from "http";
import { bazaarDb } from "./helpers/bazaar-db.ts";
import { memoryBlobStore } from "./helpers/memory-blob-store.ts";
import yauzl from "yauzl";
import { seedOrganization, seedOrgTeam, seedUser } from "./helpers/seed.ts";

const userId = "export-user";
const appId = "export-app";
const dbName = getDbName(userId, appId);

function exportContext(factory: DBFactory, appFactory: DBFactory) {
  const ctx = useTestContextOnce({ factory, appFactory });
  let httpServer: http.Server;

  beforeAll(async () => {
    unwrap(
      await bazaarDb(ctx().dbs).insertOne(collectionNames.users, {
        id: userId,
        email: "export@bazaar.test",
        handle: "exportuser",
        name: "Export User",
      }),
    );
    const config = ctx().serverConfig;
    (config as Record<string, unknown>).frontendDir = "./";
    (config as Record<string, unknown>).blobStore = memoryBlobStore();
    httpServer = server(config as unknown as ServerConfig);
  });
  afterAll(() => {
    httpServer.close();
  });

  /** GET under /api/v1, the body as a Buffer */
  async function get(urlPath: string, as = userId) {
    return request(httpServer)
      .get(`/api/v1/${urlPath}`)
      .set(
        "Authorization",
        `Bearer ${await loginToken(ctx().serverConfig.stores, as)}`,
      )
      .buffer(true)
      .parse((res, cb) => {
        const chunks: Buffer[] = [];
        res.on("data", (c: Buffer) => chunks.push(c));
        res.on("end", () => cb(null, Buffer.concat(chunks)));
      });
  }

  return { ctx, get, download: (name: string) => get(`databases/${name}`) };
}

/** A zip's entries by name */
async function unzip(zip: Buffer): Promise<Map<string, Buffer>> {
  const file = await new Promise<yauzl.ZipFile>((resolve, reject) =>
    yauzl.fromBuffer(zip, { lazyEntries: true }, (e, z) =>
      e ? reject(e) : resolve(z),
    ),
  );
  const entries = new Map<string, Buffer>();
  return new Promise((resolve, reject) => {
    file.on("entry", (entry: yauzl.Entry) => {
      file.openReadStream(entry, (e, stream) => {
        if (e) return reject(e);
        const chunks: Buffer[] = [];
        stream.on("data", (c: Buffer) => chunks.push(c));
        stream.on("end", () => {
          entries.set(entry.fileName, Buffer.concat(chunks));
          file.readEntry();
        });
      });
    });
    file.on("end", () => resolve(entries));
    file.on("error", reject);
    file.readEntry();
  });
}

/** The SQLite file of an export, written to `file` */
async function exportedDb(body: Buffer, name: string, file: string) {
  const db = (await unzip(body)).get(`${name}.db`);
  if (db == null) throw new Error(`No ${name}.db in the export`);
  fs.writeFileSync(file, db);
}

function message(body: Buffer): string {
  return (JSON.parse(body.toString()) as { message: string }).message;
}

for (const { factory, name } of getDbCases()) {
  describe(name, () => {
    describe("database export on SQLite app DBs", () => {
      const dir = fs.mkdtempSync(path.join(os.tmpdir(), "bzr-export-"));
      const { ctx, download } = exportContext(
        factory,
        getSqliteDbFactory({ path: dir + "/" }),
      );

      beforeAll(async () => {
        const db = await createAppDB(ctx().dbs, dbName, userId);
        unwrap(await db.schema.createCollection("notes"));
        unwrap(await db.insertOne("notes", { id: "n1", title: "Hello" }));
        const appDb = unwrap(await ctx().appData.open(dbName));
        const tables = await appDb.tableDb();
        unwrap(
          await tables.schema.createTable("tasks", [
            { name: "title", type: "string", required: true },
          ]),
        );
        unwrap(await tables.insert("tasks", { id: "t1", title: "Do" }));
      });

      afterAll(() => {
        fs.rmSync(dir, { recursive: true, force: true });
      });

      it("sends a zip with the DB as one SQLite file that plain SQLite reads and writes", async () => {
        const res = await download(dbName);

        expect(res.status).toBe(200);
        expect(res.headers["content-type"]).toBe("application/zip");
        expect(res.headers["content-disposition"]).toBe(
          `attachment; filename=${dbName}.zip`,
        );
        const file = path.join(dir, "downloaded.db");
        await exportedDb(res.body as Buffer, dbName, file);
        const copy = new Database(file);
        try {
          expect(copy.pragma("journal_mode", { simple: true })).toBe("delete");
          const note = copy
            .prepare(`SELECT data FROM "c$notes" WHERE id = 'n1'`)
            .get() as { data: string };
          expect(JSON.parse(note.data)).toMatchObject({ title: "Hello" });
          // Schema tables too
          expect(
            copy.prepare(`SELECT title FROM "t$tasks" WHERE id = 't1'`).get(),
          ).toEqual({ title: "Do" });
          // Reserved collections too
          expect(
            copy
              .prepare(
                "SELECT name FROM sqlite_master WHERE type='table' AND name='_permissions'",
              )
              .get(),
          ).toBeDefined();
          // No triggers calling a function only Bazaar has: writes work
          expect(
            copy
              .prepare("SELECT name FROM sqlite_master WHERE type='trigger'")
              .all(),
          ).toEqual([]);
          copy
            .prepare(`INSERT INTO "c$notes" (id, data) VALUES ('n2', '{}')`)
            .run();
        } finally {
          copy.close();
        }
      });

      it("adds the DB's files under files/, by path and name", async () => {
        const appDb = unwrap(await ctx().appData.open(dbName));
        const store = ctx().serverConfig.blobStore;
        const files: [string, string, string, string | null][] = [
          // id, path, filename, bytes (null: no blob)
          ["a", "", "top.txt", "top"],
          ["b", "photos/2026/", "cat.jpg", "cat"],
          ["c", "photos/2026/", "cat.jpg", "another cat"],
          ["d", "photos/2026/", "CAT.jpg", "a third"],
          ["e", "../../etc/", "..", "sneaky"],
          ["f", "", "gone.txt", null],
        ];
        for (const [id, dir, filename, bytes] of files) {
          unwrap(
            await appDb.stores.files.insert({
              id,
              filename,
              contentType: "text/plain",
              size: bytes?.length ?? 0,
              path: dir,
              createdAt: new Date().toISOString(),
              createdBy: userId,
            }),
          );
          if (bytes != null)
            await store.put(
              `${dbName}/${id}`,
              Buffer.from(bytes),
              "text/plain",
            );
        }
        // Another DB's file isn't in it
        await store.put(`${dbName}x/z`, Buffer.from("not mine"), "text/plain");

        const res = await download(dbName);

        expect(res.status).toBe(200);
        const entries = await unzip(res.body as Buffer);
        const text = Object.fromEntries(
          [...entries]
            .filter(([name]) => name.startsWith("files/"))
            .map(([name, data]) => [name, data.toString()]),
        );
        expect(text).toEqual({
          "files/top.txt": "top",
          "files/photos/2026/cat.jpg": "cat",
          "files/photos/2026/cat (2).jpg": "another cat",
          "files/photos/2026/CAT (3).jpg": "a third",
          "files/etc/e": "sneaky",
        });
        expect(entries.has(`${dbName}.db`)).toBe(true);
      });

      it("leaves the live DB's triggers in place", async () => {
        await download(dbName);
        const live = new Database(path.join(dir, `${dbName}.db`), {
          readonly: true,
        });
        try {
          expect(
            live
              .prepare("SELECT name FROM sqlite_master WHERE type='trigger'")
              .all().length,
          ).toBeGreaterThan(0);
        } finally {
          live.close();
        }
      });

      it("refuses another owner's DB", async () => {
        const res = await download(getDbName("someone-else", appId));

        expect(res.status).toBe(400);
        expect(message(res.body as Buffer)).toBe(
          "You do not own this database",
        );
      });

      it("refuses a DB that doesn't exist", async () => {
        const missing = getDbName(userId, "no-such-app");
        const res = await download(missing);

        expect(res.status).toBe(404);
        expect(message(res.body as Buffer)).toBe(
          `Database \`${missing}\` does not exist`,
        );
      });
    });

    describe("database export on a backend without files", () => {
      const { ctx, download } = exportContext(factory, getMockDbFactory());

      beforeAll(async () => {
        await createAppDB(ctx().dbs, dbName, userId);
      });

      it("refuses", async () => {
        const res = await download(dbName);

        expect(res.status).toBe(500);
        expect(message(res.body as Buffer)).toBe(
          "This server can't export databases",
        );
      });
    });

    describe("org database export", () => {
      const dir = fs.mkdtempSync(path.join(os.tmpdir(), "bzr-export-org-"));
      const { ctx, get } = exportContext(
        factory,
        getSqliteDbFactory({ path: dir + "/" }),
      );
      const orgId = "export-org";
      const subTeam = "export-org-sub";
      const appTeam = "export-org-app";
      const otherTeam = "export-other-org";
      const memberId = "export-member";
      const orgDb = getDbName(orgId, appId);
      const subDb = getDbName(subTeam, appId);

      beforeAll(async () => {
        const db = bazaarDb(ctx().dbs);
        await seedUser(db, memberId);
        await seedOrganization(db, orgId, [userId]);
        await seedOrgTeam(db, orgId, orgId, { members: [memberId] });
        await seedOrgTeam(db, subTeam, orgId, {
          name: "Sub",
          primary: false,
        });
        await seedOrgTeam(db, appTeam, orgId, { primary: false, kind: "app" });
        await seedOrganization(db, "export-other", [userId]);
        await seedOrgTeam(db, otherTeam, "export-other");
        for (const owner of [orgId, subTeam, otherTeam, userId]) {
          await createAppDB(ctx().dbs, getDbName(owner, appId), owner);
        }
        await createAppDB(ctx().dbs, getDbName(appTeam, appTeam), appTeam);
        const sub = unwrap(await ctx().appData.open(subDb)).db;
        unwrap(await sub.schema.createCollection("notes"));
        unwrap(await sub.insertOne("notes", { id: "s1", title: "Team note" }));
      });

      afterAll(() => {
        fs.rmSync(dir, { recursive: true, force: true });
      });

      it("lists the DBs of the org's own teams to its admins", async () => {
        const res = await get(`organizations/${orgId}/databases`);

        expect(res.status).toBe(200);
        const dbs = JSON.parse((res.body as Buffer).toString()) as {
          name: string;
          teamId: string;
          teamName: string;
        }[];
        expect(dbs.map((d) => d.name).sort()).toEqual([orgDb, subDb].sort());
        expect(dbs.find((d) => d.name === subDb)).toMatchObject({
          teamId: subTeam,
          teamName: "Sub",
        });
      });

      it("sends an org team's DB to its admins", async () => {
        const res = await get(`organizations/${orgId}/databases/${subDb}`);

        expect(res.status).toBe(200);
        expect(res.headers["content-disposition"]).toBe(
          `attachment; filename=${subDb}.zip`,
        );
        const file = path.join(dir, "downloaded.db");
        await exportedDb(res.body as Buffer, subDb, file);
        const copy = new Database(file, { readonly: true });
        try {
          const note = copy
            .prepare(`SELECT data FROM "c$notes" WHERE id = 's1'`)
            .get() as { data: string };
          expect(JSON.parse(note.data)).toMatchObject({ title: "Team note" });
        } finally {
          copy.close();
        }
      });

      it.each([
        ["its app's team", getDbName(appTeam, appTeam)],
        ["another org", getDbName(otherTeam, appId)],
        ["an admin's own", getDbName(userId, appId)],
      ])("refuses %s DB", async (_what, name) => {
        const res = await get(`organizations/${orgId}/databases/${name}`);

        expect(res.status).toBe(400);
        expect(message(res.body as Buffer)).toBe(
          "This database isn't the organization's",
        );
      });

      it.each([
        ["listing", `organizations/${orgId}/databases`],
        ["export", `organizations/${orgId}/databases/${orgDb}`],
      ])("refuses %s to members who aren't admins", async (_what, url) => {
        const res = await get(url, memberId);

        expect(res.status).toBe(403);
        expect(message(res.body as Buffer)).toBe(
          "Not an admin of this organization",
        );
      });
    });
  });
}

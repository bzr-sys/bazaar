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
import {
  downloadLinkInvalidMessage,
  signDownloadLink,
} from "../utils/download-link.ts";
import { noTokenMessage } from "../middleware/auth.ts";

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

  /** GET of a full path, no login, the body as a Buffer */
  function getPlain(fullPath: string) {
    return request(httpServer)
      .get(fullPath)
      .buffer(true)
      .parse((res, cb) => {
        const chunks: Buffer[] = [];
        res.on("data", (c: Buffer) => chunks.push(c));
        res.on("end", () => cb(null, Buffer.concat(chunks)));
      });
  }

  /** A download link for `apiPath` (under /api/v1) */
  async function link(apiPath: string, as = userId) {
    return request(httpServer)
      .post("/api/v1/download-links")
      .set(
        "Authorization",
        `Bearer ${await loginToken(ctx().serverConfig.stores, as)}`,
      )
      .send({ path: apiPath });
  }

  return {
    ctx,
    get,
    getPlain,
    link,
    download: (name: string) => get(`databases/${name}`),
    downloadFiles: (name: string) => get(`databases/${name}/files`),
  };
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

function message(body: Buffer): string {
  return (JSON.parse(body.toString()) as { message: string }).message;
}

for (const { factory, name } of getDbCases()) {
  describe(name, () => {
    describe("database export on SQLite app DBs", () => {
      const dir = fs.mkdtempSync(path.join(os.tmpdir(), "bzr-export-"));
      const { ctx, get, download, downloadFiles, link, getPlain } =
        exportContext(factory, getSqliteDbFactory({ path: dir + "/" }));
      const getList = async () =>
        JSON.parse(((await get("databases")).body as Buffer).toString()) as {
          name: string;
          bytes: number;
          fileBytes: number;
        }[];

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

      it("sends the DB as one SQLite file that plain SQLite reads and writes", async () => {
        const res = await download(dbName);

        expect(res.status).toBe(200);
        expect(res.headers["content-type"]).toBe("application/vnd.sqlite3");
        expect(res.headers["content-disposition"]).toBe(
          `attachment; filename=${dbName}.db`,
        );
        const file = path.join(dir, "downloaded.db");
        fs.writeFileSync(file, res.body as Buffer);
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

      it("sends the DB's files as a zip, by path and name", async () => {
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

        const res = await downloadFiles(dbName);

        expect(res.status).toBe(200);
        expect(res.headers["content-type"]).toBe("application/zip");
        expect(res.headers["content-disposition"]).toBe(
          `attachment; filename=${dbName}-files.zip`,
        );
        const entries = await unzip(res.body as Buffer);
        const text = Object.fromEntries(
          [...entries].map(([name, data]) => [name, data.toString()]),
        );
        // No DB in it
        expect(text).toEqual({
          "top.txt": "top",
          "photos/2026/cat.jpg": "cat",
          "photos/2026/cat (2).jpg": "another cat",
          "photos/2026/CAT (3).jpg": "a third",
          "etc/e": "sneaky",
        });
      });

      it("lists the DB's bytes and its files'", async () => {
        const res = await getList();
        const db = res.find((d) => d.name === dbName);
        // top, cat, another cat, a third, sneaky; gone.txt has 0
        expect(db?.fileBytes).toBe(3 + 3 + 11 + 7 + 6);
        expect(db?.bytes).toBeGreaterThan(0);
      });

      describe("by download link", () => {
        it("sends to a link, without login, what the login gets", async () => {
          const made = await link(`/databases/${dbName}`);
          expect(made.status).toBe(200);
          const { url } = made.body as { url: string };
          expect(url).toMatch(
            new RegExp(`^/api/v1/databases/${dbName}\\?link=[\\w.-]+$`),
          );
          const res = await getPlain(url);
          expect(res.status).toBe(200);
          expect(res.headers["content-disposition"]).toBe(
            `attachment; filename=${dbName}.db`,
          );

          const files = await link(`/databases/${dbName}/files`);
          const zip = await getPlain((files.body as { url: string }).url);
          expect(zip.status).toBe(200);
          expect((await unzip(zip.body as Buffer)).has("top.txt")).toBe(true);
        });

        it("refuses a link for another path", async () => {
          const made = await link(`/databases/${dbName}/files`);
          const { url } = made.body as { url: string };
          const res = await getPlain(url.replace("/files?", "?"));
          expect(res.status).toBe(401);
          expect(message(res.body as Buffer)).toBe(downloadLinkInvalidMessage);
        });

        it("refuses a link after a minute", async () => {
          const made = await link(`/databases/${dbName}`);
          const { url } = made.body as { url: string };
          vi.useFakeTimers({ toFake: ["Date"] });
          try {
            vi.setSystemTime(Date.now() + 61_000);
            const res = await getPlain(url);
            expect(res.status).toBe(401);
            expect(message(res.body as Buffer)).toBe(
              downloadLinkInvalidMessage,
            );
          } finally {
            vi.useRealTimers();
          }
        });

        it("refuses a link signed with another secret", async () => {
          const forged = signDownloadLink(
            userId,
            `/api/v1/databases/${dbName}`,
            "x".repeat(32),
          );
          const res = await getPlain(
            `/api/v1/databases/${dbName}?link=${forged}`,
          );
          expect(res.status).toBe(401);
          expect(message(res.body as Buffer)).toBe(downloadLinkInvalidMessage);
        });

        it("checks permissions again: another owner's DB", async () => {
          const other = getDbName("someone-else", appId);
          const made = await link(`/databases/${other}`);
          const res = await getPlain((made.body as { url: string }).url);
          expect(res.status).toBe(400);
          expect(message(res.body as Buffer)).toBe(
            "You do not own this database",
          );
        });

        it("makes links only for exports", async () => {
          const res = await link("/users/me");
          expect(res.status).toBe(400);
          expect((res.body as { message: string }).message).toBe(
            "No download at this path",
          );
        });

        it("other routes don't take links", async () => {
          const made = await link(`/databases/${dbName}`);
          const token = (made.body as { url: string }).url.split("=")[1];
          const res = await getPlain(`/api/v1/databases?link=${token}`);
          expect(res.status).toBe(401);
          expect(message(res.body as Buffer)).toBe(noTokenMessage);
        });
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

    describe("database export on a backend that can't copy DBs", () => {
      const { ctx, download, downloadFiles, link } = exportContext(
        factory,
        getMockDbFactory(),
      );

      beforeAll(async () => {
        await createAppDB(ctx().dbs, dbName, userId);
        const appDb = unwrap(await ctx().appData.open(dbName));
        unwrap(
          await appDb.stores.files.insert({
            id: "m1",
            filename: "m.txt",
            contentType: "text/plain",
            size: 1,
            path: "",
            createdAt: new Date().toISOString(),
            createdBy: userId,
          }),
        );
        await ctx().serverConfig.blobStore.put(
          `${dbName}/m1`,
          Buffer.from("m"),
          "text/plain",
        );
      });

      it("sends the files", async () => {
        const res = await downloadFiles(dbName);
        expect(res.status).toBe(200);
        const entries = await unzip(res.body as Buffer);
        expect(entries.get("m.txt")?.toString()).toBe("m");
      });

      it("makes no link for the DB, one for the files", async () => {
        const db = await link(`/databases/${dbName}`);
        expect(db.status).toBe(500);
        expect((db.body as { message: string }).message).toBe(
          "This server can't export databases",
        );
        expect((await link(`/databases/${dbName}/files`)).status).toBe(200);
      });

      it("refuses the DB", async () => {
        const res = await download(dbName);

        expect(res.status).toBe(500);
        expect(message(res.body as Buffer)).toBe(
          "This server can't export databases",
        );
      });
    });

    describe("org database export", () => {
      const dir = fs.mkdtempSync(path.join(os.tmpdir(), "bzr-export-org-"));
      const { ctx, get, link, getPlain } = exportContext(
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
          `attachment; filename=${subDb}.db`,
        );
        const file = path.join(dir, "downloaded.db");
        fs.writeFileSync(file, res.body as Buffer);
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

      it("sends an org team's DB's files to its admins, by link too", async () => {
        const store = ctx().serverConfig.blobStore;
        const sub = unwrap(await ctx().appData.open(subDb));
        unwrap(
          await sub.stores.files.insert({
            id: "sf",
            filename: "notes.txt",
            contentType: "text/plain",
            size: 4,
            path: "docs/",
            createdAt: new Date().toISOString(),
            createdBy: userId,
          }),
        );
        await store.put(`${subDb}/sf`, Buffer.from("notes"), "text/plain");

        const res = await get(
          `organizations/${orgId}/databases/${subDb}/files`,
        );
        expect(res.status).toBe(200);
        expect(
          (await unzip(res.body as Buffer)).get("docs/notes.txt")?.toString(),
        ).toBe("notes");

        const made = await link(
          `/organizations/${orgId}/databases/${subDb}/files`,
        );
        const byLink = await getPlain((made.body as { url: string }).url);
        expect(byLink.status).toBe(200);
        // A member who isn't an admin: refused at the download
        const theirs = await link(
          `/organizations/${orgId}/databases/${subDb}`,
          memberId,
        );
        const refused = await getPlain((theirs.body as { url: string }).url);
        expect(refused.status).toBe(403);
        expect(message(refused.body as Buffer)).toBe(
          "Not an admin of this organization",
        );
      });

      it.each([
        ["its app's team", getDbName(appTeam, appTeam)],
        ["another org", getDbName(otherTeam, appId)],
        ["an admin's own", getDbName(userId, appId)],
      ])("refuses %s DB", async (_what, name) => {
        for (const url of [
          `organizations/${orgId}/databases/${name}`,
          `organizations/${orgId}/databases/${name}/files`,
        ]) {
          const res = await get(url);
          expect(res.status).toBe(400);
          expect(message(res.body as Buffer)).toBe(
            "This database isn't the organization's",
          );
        }
      });

      it.each([
        ["listing", `organizations/${orgId}/databases`],
        ["export", `organizations/${orgId}/databases/${orgDb}`],
        ["files export", `organizations/${orgId}/databases/${orgDb}/files`],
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

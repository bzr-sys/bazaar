import { createHash } from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import request from "supertest";
import type http from "http";

import { loginToken } from "./helpers/login.ts";
import { server } from "../server.ts";
import { localStores } from "../bazaar/stores.ts";
import { unwrap } from "../types/result.ts";
import { getFsBlobStore } from "../blob/fs.ts";
import { fillClaims } from "../bazaar/fill.ts";
import { getDbCases } from "./helpers/db-cases.ts";
import { useTestContext } from "./helpers/context.ts";
import { seedUserWithTeam } from "./helpers/seed.ts";
import { noLimits, setLimits } from "../limits/hooks.ts";
import { KEPT_SITE_DEPLOYS } from "../controllers/sites.ts";
import { measureOwner } from "../utils/space.ts";

const DOMAIN = "sites.test";
const sha = (data: Buffer) => createHash("sha256").update(data).digest("hex");

for (const { factory, name } of getDbCases()) {
  describe(`${name}: static sites`, () => {
    const ctx = useTestContext({ factory });
    let app: http.Server;
    let blobDir: string;
    let appId: string;

    const owner = "a1b2c3d4-0000-4000-8000-000000000001";
    const other = "a1b2c3d4-0000-4000-8000-000000000002";

    const auth = async (userId: string) =>
      `Bearer ${await loginToken(ctx().serverConfig.stores, userId)}`;
    const api = async (
      method: "put" | "post" | "delete",
      url: string,
      body?: object,
      userId = owner,
    ) =>
      request(app)
        [method](`/api/v1${url}`)
        .set("Authorization", await auth(userId))
        .send(body);
    const site = (host: string, urlPath = "/") =>
      request(app).get(urlPath).set("Host", host);

    /** Claim, start a deploy, upload every file, activate. The deploy's ID */
    async function deploy(files: Record<string, string>): Promise<string> {
      const list = Object.entries(files).map(([p, text]) => {
        const data = Buffer.from(text);
        return { path: p, size: data.length, sha256: sha(data) };
      });
      const created = await api("post", `/apps/${appId}/site/deploys`, {
        files: list,
      });
      expect(created.status).toBe(201);
      const id = (created.body as { id: string }).id;
      for (const [p, text] of Object.entries(files)) {
        const put = await request(app)
          .put(`/api/v1/apps/${appId}/site/deploys/${id}/files/${p}`)
          .set("Authorization", await auth(owner))
          .set("Content-Type", "application/octet-stream")
          .send(Buffer.from(text));
        expect(put.status).toBe(204);
      }
      const activated = await api(
        "post",
        `/apps/${appId}/site/deploys/${id}/activate`,
      );
      expect(activated.status).toBe(200);
      expect((activated.body as { url: string }).url).toMatch(
        new RegExp(
          `^http://[a-z0-9-]+\\.${DOMAIN.replace(".", "\\.")}(:\\d+)?$`,
        ),
      );
      return id;
    }

    beforeEach(async () => {
      const { db, dbs, serverConfig } = ctx();
      blobDir = fs.mkdtempSync(path.join(os.tmpdir(), "sites-"));
      const sc = serverConfig as unknown as Record<string, unknown>;
      sc.blobStore = getFsBlobStore(blobDir);
      sc.publicBlobStore = getFsBlobStore(path.join(blobDir, "public"));
      sc.frontendDir = "./";
      sc.sitesDomain = DOMAIN;
      app = server(serverConfig);
      await seedUserWithTeam(db, owner, { handle: "owner" });
      await seedUserWithTeam(db, other, { handle: "other" });
      unwrap(await fillClaims(localStores(dbs.stores)));
      const created = await api("post", "/apps", {
        name: "Puzzles",
        url: "https://puzzles.example.com",
      });
      expect(created.status).toBe(201);
      appId = (created.body as { id: string }).id;
    });

    afterEach(() => {
      app.close();
      setLimits(noLimits);
      fs.rmSync(blobDir, { recursive: true, force: true });
    });

    it("serves the active deploy at its slug", async () => {
      expect(
        (await api("put", `/apps/${appId}/site`, { slug: "puzzles" })).status,
      ).toBe(200);
      await deploy({
        "index.html": "<h1>Puzzles</h1>",
        "about/index.html": "about",
        "app.js": "console.log(1)",
      });

      const home = await site(`puzzles.${DOMAIN}`);
      expect(home.status).toBe(200);
      expect(home.text).toBe("<h1>Puzzles</h1>");
      expect(home.headers["content-type"]).toBe("text/html; charset=utf-8");
      expect(home.headers["x-content-type-options"]).toBe("nosniff");
      expect(home.headers["access-control-allow-origin"]).toBeUndefined();
      // A CDN may keep it a minute
      expect(home.headers["cache-control"]).toBe("public, max-age=60");
      expect(home.headers["content-length"]).toBe("16");
      const head = await request(app)
        .head("/")
        .set("Host", `puzzles.${DOMAIN}`);
      expect(head.status).toBe(200);
      expect(head.headers["content-length"]).toBe("16");
      expect(head.headers.etag).toBe(home.headers.etag);

      expect((await site(`puzzles.${DOMAIN}`, "/about")).text).toBe("about");
      expect((await site(`puzzles.${DOMAIN}`, "/about/")).text).toBe("about");
      const js = await site(`puzzles.${DOMAIN}`, "/app.js");
      expect(js.headers["content-type"]).toBe("text/javascript; charset=utf-8");
      const again = await site(`puzzles.${DOMAIN}`, "/app.js").set(
        "If-None-Match",
        js.headers.etag!,
      );
      expect(again.status).toBe(304);

      const missing = await site(`puzzles.${DOMAIN}`, "/nope");
      expect(missing.status).toBe(404);
      expect(missing.text).toBe("Site not found");
      expect((await site(`unknown.${DOMAIN}`)).status).toBe(404);
      expect(
        (await request(app).post("/").set("Host", `puzzles.${DOMAIN}`)).status,
      ).toBe(405);
      // The API isn't reachable on a site's host
      expect((await site(`puzzles.${DOMAIN}`, "/api/v1/apps")).text).toBe(
        "Site not found",
      );
    });

    it("falls back to index.html for single-page apps, else 404.html", async () => {
      await api("put", `/apps/${appId}/site`, { slug: "puzzles" });
      await deploy({ "index.html": "home", "404.html": "lost" });
      const lost = await site(`puzzles.${DOMAIN}`, "/a/b");
      expect(lost.status).toBe(404);
      expect(lost.text).toBe("lost");

      await api("put", `/apps/${appId}/site`, { slug: "puzzles", spa: true });
      const spa = await site(`puzzles.${DOMAIN}`, "/a/b");
      expect(spa.status).toBe(200);
      expect(spa.text).toBe("home");
    });

    it("activates an older deploy to roll back, and keeps a few", async () => {
      await api("put", `/apps/${appId}/site`, { slug: "puzzles" });
      const first = await deploy({ "index.html": "v1" });
      await deploy({ "index.html": "v2" });
      expect((await site(`puzzles.${DOMAIN}`)).text).toBe("v2");

      const back = await api(
        "post",
        `/apps/${appId}/site/deploys/${first}/activate`,
      );
      expect(back.status).toBe(200);
      expect((await site(`puzzles.${DOMAIN}`)).text).toBe("v1");

      for (let i = 3; i < KEPT_SITE_DEPLOYS + 4; i++) {
        await deploy({ "index.html": `v${i}` });
      }
      const app_ = unwrap(await ctx().serverConfig.stores.apps.getById(appId));
      // The served deploy and the newest others
      expect(app_?.site?.deploys).toHaveLength(KEPT_SITE_DEPLOYS + 1);
      const gone = await api(
        "post",
        `/apps/${appId}/site/deploys/${first}/activate`,
      );
      expect(gone.status).toBe(404);
    });

    it("activates only once every file is uploaded, with the listed bytes", async () => {
      await api("put", `/apps/${appId}/site`, { slug: "puzzles" });
      const data = Buffer.from("hi");
      const created = await api("post", `/apps/${appId}/site/deploys`, {
        files: [{ path: "index.html", size: 2, sha256: sha(data) }],
      });
      const id = (created.body as { id: string }).id;
      const early = await api(
        "post",
        `/apps/${appId}/site/deploys/${id}/activate`,
      );
      expect(early.status).toBe(400);
      expect((early.body as { missing: string[] }).missing).toEqual([
        "index.html",
      ]);

      const wrong = await request(app)
        .put(`/api/v1/apps/${appId}/site/deploys/${id}/files/index.html`)
        .set("Authorization", await auth(owner))
        .set("Content-Type", "application/octet-stream")
        .send(Buffer.from("ho"));
      expect(wrong.status).toBe(400);
      expect((wrong.body as { message: string }).message).toBe(
        "The file's size or SHA-256 isn't what the deploy lists",
      );
      const unlisted = await request(app)
        .put(`/api/v1/apps/${appId}/site/deploys/${id}/files/other.html`)
        .set("Authorization", await auth(owner))
        .set("Content-Type", "application/octet-stream")
        .send(data);
      expect(unlisted.status).toBe(404);
      expect((await site(`puzzles.${DOMAIN}`)).status).toBe(404);
    });

    it("refuses bad slugs, taken slugs and paths", async () => {
      const bad = await api("put", `/apps/${appId}/site`, { slug: "Bad_Name" });
      expect(bad.status).toBe(400);
      const created = await api("post", "/apps", {
        name: "Other",
        url: "https://other.example.com",
      });
      const otherApp = (created.body as { id: string }).id;
      await api("put", `/apps/${otherApp}/site`, { slug: "puzzles" });
      const taken = await api("put", `/apps/${appId}/site`, {
        slug: "puzzles",
      });
      expect(taken.status).toBe(409);
      expect((taken.body as { message: string }).message).toBe(
        "This slug is taken",
      );

      const noSite = await api("post", `/apps/${appId}/site/deploys`, {
        files: [{ path: "a", size: 0, sha256: sha(Buffer.alloc(0)) }],
      });
      expect((noSite.body as { message: string }).message).toBe(
        "Claim a slug first",
      );
      await api("put", `/apps/${appId}/site`, { slug: "mine" });
      for (const p of ["../x", "/x", "a//b", "a/./b"]) {
        const res = await api("post", `/apps/${appId}/site/deploys`, {
          files: [{ path: p, size: 0, sha256: sha(Buffer.alloc(0)) }],
        });
        expect(res.status).toBe(400);
        expect((res.body as { message: string }).message).toBe(
          `Invalid path: ${p}`,
        );
      }
    });

    it("changes slug: the old one frees up and stops serving", async () => {
      await api("put", `/apps/${appId}/site`, { slug: "puzzles" });
      await deploy({ "index.html": "hi" });
      await api("put", `/apps/${appId}/site`, { slug: "riddles" });
      expect((await site(`puzzles.${DOMAIN}`)).status).toBe(404);
      expect((await site(`riddles.${DOMAIN}`)).text).toBe("hi");
      const created = await api("post", "/apps", {
        name: "Other",
        url: "https://other.example.com",
      });
      const otherApp = (created.body as { id: string }).id;
      expect(
        (await api("put", `/apps/${otherApp}/site`, { slug: "puzzles" }))
          .status,
      ).toBe(200);
    });

    it("lets only the app's managers change the site", async () => {
      const res = await api(
        "put",
        `/apps/${appId}/site`,
        { slug: "puzzles" },
        other,
      );
      expect(res.status).toBe(400);
      expect((res.body as { message: string }).message).toBe(
        "You do not own this app",
      );
    });

    it("stops serving a disabled, deleted or removed site", async () => {
      await api("put", `/apps/${appId}/site`, { slug: "puzzles" });
      await deploy({ "index.html": "hi" });
      const stores = ctx().serverConfig.stores;
      const current = unwrap(await stores.apps.getById(appId))!;
      unwrap(
        await stores.apps.update({
          ...current,
          site: { ...current.site!, disabled: true },
        }),
      );
      expect((await site(`puzzles.${DOMAIN}`)).status).toBe(404);
      unwrap(await stores.apps.update(current));
      expect((await site(`puzzles.${DOMAIN}`)).status).toBe(200);

      expect((await api("delete", `/apps/${appId}/site`)).status).toBe(200);
      expect((await site(`puzzles.${DOMAIN}`)).status).toBe(404);
      // The fs store leaves empty folders behind
      const left = fs
        .readdirSync(path.join(blobDir, "public", "sites", appId), {
          recursive: true,
          withFileTypes: true,
        })
        .filter((e) => e.isFile());
      expect(left).toEqual([]);
    });

    it("counts deploys against the app storage pool", async () => {
      await api("put", `/apps/${appId}/site`, { slug: "puzzles" });
      await deploy({ "index.html": "12345" });
      const measured = await measureOwner(
        localStores(ctx().serverConfig.stores),
        ctx().serverConfig.appData,
        owner,
        true,
      );
      expect(measured.blob).toBe(5);

      setLimits({
        ...noLimits,
        appStoragePool: async () => ({ db: 0, blob: 0 }),
      });
      const full = await api("post", `/apps/${appId}/site/deploys`, {
        files: [{ path: "a", size: 1, sha256: sha(Buffer.from("a")) }],
      });
      expect(full.status).toBe(413);
    });
  });
}

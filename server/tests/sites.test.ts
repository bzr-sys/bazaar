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
import { claimNewSlug, fillSlugs } from "../controllers/sites.ts";
import { slugBase } from "../utils/slug-base.ts";
import { challenge } from "./helpers/pkce.ts";
import { checkSpace, measureOwner } from "../utils/space.ts";

const DOMAIN = "sites.test";
const sha = (data: Buffer) => createHash("sha256").update(data).digest("hex");
const SUFFIX = "[bcdfghjkmnpqrstvwxz2-9]{5}";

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
        // Fixed: supertest takes a new port per request, and sites count by port
        .set("Host", "bazaar.test")
        .set("Authorization", await auth(userId))
        .send(body);
    /** The app update (`PUT /apps/:appId`) with a slug or `spa` alone */
    const setSite = (
      id: string,
      change: { slug?: string; spa?: boolean },
      userId = owner,
    ) => api("put", `/apps/${id}`, change, userId);
    const site = (host: string, urlPath = "/") =>
      request(app).get(urlPath).set("Host", host);

    /**
     * Start a deploy, upload every file, activate (unless `preview`). The
     * deploy's ID
     */
    async function deploy(
      files: Record<string, string>,
      {
        immutable,
        preview = false,
      }: { immutable?: string[]; preview?: boolean } = {},
    ): Promise<string> {
      const list = Object.entries(files).map(([p, text]) => {
        const data = Buffer.from(text);
        return { path: p, size: data.length, sha256: sha(data) };
      });
      const created = await api("post", `/apps/${appId}/deploys`, {
        files: list,
        ...(immutable ? { immutable } : {}),
      });
      expect(created.status).toBe(201);
      const id = (created.body as { id: string }).id;
      for (const [p, text] of Object.entries(files)) {
        const put = await request(app)
          .put(`/api/v1/apps/${appId}/deploys/${id}/files/${p}`)
          .set("Authorization", await auth(owner))
          .set("Content-Type", "application/octet-stream")
          .send(Buffer.from(text));
        expect(put.status).toBe(204);
      }
      if (preview) return id;
      const activated = await api(
        "post",
        `/apps/${appId}/deploys/${id}/activate`,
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
      expect((await setSite(appId, { slug: "puzzles" })).status).toBe(200);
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

      // A single-page app by default: unknown paths get index.html
      expect((await site(`puzzles.${DOMAIN}`, "/nope")).text).toBe(
        "<h1>Puzzles</h1>",
      );
      await setSite(appId, { spa: false });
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

    it("falls back to index.html (spa, the default), else 404.html", async () => {
      await setSite(appId, { slug: "puzzles" });
      await deploy({ "index.html": "home", "404.html": "lost" });
      const spa = await site(`puzzles.${DOMAIN}`, "/a/b");
      expect(spa.status).toBe(200);
      expect(spa.text).toBe("home");

      await setSite(appId, { spa: false });
      const lost = await site(`puzzles.${DOMAIN}`, "/a/b");
      expect(lost.status).toBe(404);
      expect(lost.text).toBe("lost");
    });

    it("caches files under immutable prefixes for a year, never falling back to index.html", async () => {
      await setSite(appId, { slug: "puzzles" });
      const host = `puzzles.${DOMAIN}`;
      await deploy(
        {
          "index.html": "v1",
          "assets/index-aaaa1111.js": "one",
          "assets/shared-cccc3333.js": "shared",
          "logo.png": "png",
        },
        { immutable: ["assets/"] },
      );
      const js = await site(host, "/assets/index-aaaa1111.js");
      expect(js.status).toBe(200);
      expect(js.headers["cache-control"]).toBe(
        "public, max-age=31536000, immutable",
      );
      // Not hashed: a new deploy shows within a minute
      for (const p of ["/", "/logo.png", "/some/route"]) {
        expect((await site(host, p)).headers["cache-control"]).toBe(
          "public, max-age=60",
        );
      }
      // A chunk the build never made is a 404, not index.html served as code
      const missing = await site(host, "/assets/nope-dddd4444.js");
      expect(missing.status).toBe(404);
      expect(missing.text).toBe("Site not found");

      // A tab opened before the next deploy still loads its old chunks
      await deploy(
        {
          "index.html": "v2",
          "assets/index-bbbb2222.js": "two",
          "assets/shared-cccc3333.js": "shared",
        },
        { immutable: ["assets/"] },
      );
      expect((await site(host)).text).toBe("v2");
      const old = await site(host, "/assets/index-aaaa1111.js");
      expect(old.status).toBe(200);
      expect(old.text).toBe("one");
      expect(old.headers["cache-control"]).toBe(
        "public, max-age=31536000, immutable",
      );
      // Only under the old deploy's immutable prefixes: its other files are gone
      expect((await site(host, "/logo.png")).text).toBe("v2");

      // Without prefixes nothing is immutable
      await deploy({ "index.html": "v3", "assets/x-eeee5555.js": "x" });
      const plain = await site(host, "/assets/x-eeee5555.js");
      expect(plain.headers["cache-control"]).toBe("public, max-age=60");
      expect((await site(host, "/assets/index-bbbb2222.js")).text).toBe("v3");

      for (const bad of ["assets", "/assets/", "../x/", "/", "a//"]) {
        const refused = await api("post", `/apps/${appId}/deploys`, {
          files: [
            { path: "index.html", size: 1, sha256: sha(Buffer.from("x")) },
          ],
          immutable: [bad],
        });
        expect(refused.status).toBe(400);
        expect((refused.body as { message: string }).message).toBe(
          "An immutable prefix must be a folder of the site ending in / (like assets/). ",
        );
      }
    });

    it("serves a deploy at its preview address before it goes live", async () => {
      await setSite(appId, { slug: "puzzles" });
      await deploy({ "index.html": "live" });
      const files = { "index.html": "next", "a.txt": "a" };
      const list = Object.entries(files).map(([p, text]) => ({
        path: p,
        size: text.length,
        sha256: sha(Buffer.from(text)),
      }));
      const created = await api("post", `/apps/${appId}/deploys`, {
        files: list,
      });
      const { id, previewUrl } = created.body as {
        id: string;
        previewUrl: string;
      };
      const label = id.slice(-8);
      expect(previewUrl).toMatch(
        new RegExp(`^http://${label}--puzzles\\.sites\\.test(:\\d+)?$`),
      );
      await deploy(files, { preview: true });
      const previewHost = (deployId: string) =>
        `${deployId.slice(-8)}--puzzles.${DOMAIN}`;
      const ids = (
        unwrap(await ctx().serverConfig.stores.apps.getById(appId))!.site!
          .deploys ?? []
      ).map((d) => d.id);
      const next = ids.at(-1)!;

      const preview = await site(previewHost(next));
      expect(preview.status).toBe(200);
      expect(preview.text).toBe("next");
      expect(preview.headers["x-robots-tag"]).toBe("noindex");
      expect((await site(previewHost(next), "/a.txt")).text).toBe("a");
      // The site still serves the live deploy, for search engines too
      const live = await site(`puzzles.${DOMAIN}`);
      expect(live.text).toBe("live");
      expect(live.headers["x-robots-tag"]).toBeUndefined();
      // Earlier kept deploys have previews too
      expect((await site(previewHost(ids[0]!))).text).toBe("live");

      // No such deploy, another app's slug, a malformed label
      expect((await site(`00000000--puzzles.${DOMAIN}`)).status).toBe(404);
      expect((await site(`${next.slice(-8)}--other.${DOMAIN}`)).status).toBe(
        404,
      );
      expect((await site(`xyz--puzzles.${DOMAIN}`)).status).toBe(404);

      await api("post", `/apps/${appId}/deploys/${next}/activate`);
      expect((await site(`puzzles.${DOMAIN}`)).text).toBe("next");
    });

    it("lets logins come back to the app's previews where they may to its site", async () => {
      await setSite(appId, { slug: "puzzles" });
      const updated = await api("put", `/apps/${appId}`, {
        redirectUris: [`https://puzzles.${DOMAIN}/`],
      });
      expect(updated.status).toBe(200);
      const authorize = async (redirectUri: string) =>
        request(app)
          .post("/api/v1/oauth2/authorize")
          .set("Host", "bazaar.test")
          .set("Authorization", await auth(owner))
          .send({
            client_id: appId,
            redirect_uri: redirectUri,
            response_type: "code",
            ...challenge,
          });
      const ok = await authorize(`https://0a1b2c3d--puzzles.${DOMAIN}/`);
      expect(ok.body).toMatchObject({
        redirectURL: expect.stringMatching(
          new RegExp(`^https://0a1b2c3d--puzzles\\.sites\\.test/\\?code=`),
        ) as unknown,
      });
      for (const uri of [
        `https://0a1b2c3d--other.${DOMAIN}/`,
        `https://0a1b2c3d--puzzles.${DOMAIN}.evil.example/`,
        `https://0a1b2c3--puzzles.${DOMAIN}/`,
        `https://0a1b2c3d--puzzles.${DOMAIN}/elsewhere`,
      ]) {
        const refused = await authorize(uri);
        expect(
          (refused.body as { error: { message: string } }).error.message,
        ).toBe(
          "Invalid client: `redirect_uri` does not match client value" +
            `. Got ${uri}, valid is https://puzzles.${DOMAIN}/`,
        );
      }
    });

    it("activates an older deploy to roll back, and keeps a few", async () => {
      await setSite(appId, { slug: "puzzles" });
      const first = await deploy({ "index.html": "v1" });
      await deploy({ "index.html": "v2" });
      expect((await site(`puzzles.${DOMAIN}`)).text).toBe("v2");

      const back = await api(
        "post",
        `/apps/${appId}/deploys/${first}/activate`,
      );
      expect(back.status).toBe(200);
      expect((await site(`puzzles.${DOMAIN}`)).text).toBe("v1");

      // The served deploy and the newest others, 6 in all by default
      for (let i = 3; i < 10; i++) await deploy({ "index.html": `v${i}` });
      const deploys = async () =>
        unwrap(await ctx().serverConfig.stores.apps.getById(appId))?.site
          ?.deploys ?? [];
      expect(await deploys()).toHaveLength(6);
      const gone = await api(
        "post",
        `/apps/${appId}/deploys/${first}/activate`,
      );
      expect(gone.status).toBe(404);

      // Fewer where the owner may keep fewer: the oldest go, files too
      setLimits({ ...noLimits, siteDeploys: () => 3 });
      const before = (await deploys()).map((d) => d.id);
      await deploy({ "index.html": "v10" });
      const after = (await deploys()).map((d) => d.id);
      expect(after).toHaveLength(3);
      expect(after.slice(0, 2)).toEqual(before.slice(-2));
      const left = fs
        .readdirSync(path.join(blobDir, "public", "sites", appId), {
          recursive: true,
          withFileTypes: true,
        })
        .filter((e) => e.isFile())
        .map((e) => path.join(e.parentPath, e.name));
      for (const id of before.slice(0, -2)) {
        expect(left.filter((dir) => dir.includes(id))).toEqual([]);
      }
      expect((await site(`puzzles.${DOMAIN}`)).text).toBe("v10");
    });

    it("activates only once every file is uploaded, with the listed bytes", async () => {
      await setSite(appId, { slug: "puzzles" });
      const data = Buffer.from("hi");
      const created = await api("post", `/apps/${appId}/deploys`, {
        files: [{ path: "index.html", size: 2, sha256: sha(data) }],
      });
      const id = (created.body as { id: string }).id;
      const early = await api("post", `/apps/${appId}/deploys/${id}/activate`);
      expect(early.status).toBe(400);
      expect((early.body as { missing: string[] }).missing).toEqual([
        "index.html",
      ]);

      const wrong = await request(app)
        .put(`/api/v1/apps/${appId}/deploys/${id}/files/index.html`)
        .set("Authorization", await auth(owner))
        .set("Content-Type", "application/octet-stream")
        .send(Buffer.from("ho"));
      expect(wrong.status).toBe(400);
      expect((wrong.body as { message: string }).message).toBe(
        "The file's size or SHA-256 isn't what the deploy lists",
      );
      const unlisted = await request(app)
        .put(`/api/v1/apps/${appId}/deploys/${id}/files/other.html`)
        .set("Authorization", await auth(owner))
        .set("Content-Type", "application/octet-stream")
        .send(data);
      expect(unlisted.status).toBe(404);
      expect((await site(`puzzles.${DOMAIN}`)).status).toBe(404);
    });

    it("refuses bad slugs, taken slugs and paths", async () => {
      const pattern =
        "The slug must be 3 to 30 lowercase letters, digits and hyphens, not starting or ending with a hyphen, without --";
      for (const slug of ["Bad_Name", "x".repeat(31), "ab", "-ab", "a--b"]) {
        const bad = await setSite(appId, { slug });
        expect(bad.status).toBe(400);
        expect((bad.body as { message: string }).message).toBe(`${pattern}. `);
      }
      expect((await setSite(appId, { slug: "x".repeat(30) })).status).toBe(200);
      // Our name: first, or next to a role, hyphens ignored
      for (const slug of ["bazaar", "bzr-notes", "b-zr-app", "help-bazaar"]) {
        const ours = await setSite(appId, { slug });
        expect(ours.status).toBe(400);
        expect((ours.body as { message: string }).message).toBe(
          "This slug is reserved. ",
        );
      }
      expect((await setSite(appId, { slug: "my-bazaar-stall" })).status).toBe(
        200,
      );
      const created = await api("post", "/apps", {
        name: "Other",
        url: "https://other.example.com",
      });
      const otherApp = (created.body as { id: string }).id;
      await setSite(otherApp, { slug: "puzzles" });
      const taken = await setSite(appId, {
        slug: "puzzles",
      });
      expect(taken.status).toBe(409);
      expect((taken.body as { message: string }).message).toBe(
        "This slug is taken",
      );

      // An app from before slugs, until the start fills it in
      const stores = ctx().serverConfig.stores;
      const current = unwrap(await stores.apps.getById(appId))!;
      unwrap(await stores.apps.update({ ...current, site: null as never }));
      const noSite = await api("post", `/apps/${appId}/deploys`, {
        files: [{ path: "a", size: 0, sha256: sha(Buffer.alloc(0)) }],
      });
      expect((noSite.body as { message: string }).message).toBe(
        "Choose a slug first",
      );
      await setSite(appId, { slug: "mine" });
      for (const p of ["../x", "/x", "a//b", "a/./b"]) {
        const res = await api("post", `/apps/${appId}/deploys`, {
          files: [{ path: p, size: 0, sha256: sha(Buffer.alloc(0)) }],
        });
        expect(res.status).toBe(400);
        expect((res.body as { message: string }).message).toBe(
          `Invalid path: ${p}`,
        );
      }
    });

    it("refuses a file over 10 MB, as app file uploads", async () => {
      await setSite(appId, { slug: "puzzles" });
      const res = await api("post", `/apps/${appId}/deploys`, {
        files: [
          {
            path: "big.mp4",
            size: 10 * 1024 * 1024 + 1,
            sha256: "0".repeat(64),
          },
        ],
      });
      expect(res.status).toBe(400);
      expect((res.body as { message: string }).message).toMatch(
        /^A file can be at most 10 MB\b/,
      );
    });

    it("changes slug: the old one frees up and stops serving", async () => {
      await setSite(appId, { slug: "puzzles" });
      await deploy({ "index.html": "hi" });
      await setSite(appId, { slug: "riddles" });
      expect((await site(`puzzles.${DOMAIN}`)).status).toBe(404);
      expect((await site(`riddles.${DOMAIN}`)).text).toBe("hi");
      const created = await api("post", "/apps", {
        name: "Other",
        url: "https://other.example.com",
      });
      const otherApp = (created.body as { id: string }).id;
      expect((await setSite(otherApp, { slug: "puzzles" })).status).toBe(200);
    });

    it("moves the app's URL and redirect URIs on its site to a new slug; others stay", async () => {
      const created = await api("post", "/apps", { name: "Mover" });
      const made = created.body as { id: string; site: { slug: string } };
      const own = `https://${made.site.slug}.${DOMAIN}`;
      const elsewhere = `https://moved.${DOMAIN}:1`;
      expect(
        (
          await api("put", `/apps/${made.id}`, {
            url: own,
            redirectUris: [
              own,
              `${own}/done`,
              "https://mover.example/",
              elsewhere,
            ],
          })
        ).status,
      ).toBe(200);
      const moved = await setSite(made.id, { slug: "moved" });
      expect(moved.status).toBe(200);
      const at = `https://moved.${DOMAIN}`;
      expect(moved.body).toMatchObject({
        url: at,
        redirectUris: [at, `${at}/done`, "https://mover.example/", elsewhere],
      });
    });

    it("refuses another site's address as URL or redirect URI, the app's own taken", async () => {
      const message = (label: string) =>
        `${label} may be on ${DOMAIN} only as the app's own site address, which follows its slug`;
      const atCreate = await api("post", "/apps", {
        name: "Squatter",
        url: `https://puzzles.${DOMAIN}`,
      });
      expect(atCreate.status).toBe(400);
      expect((atCreate.body as { message: string }).message).toBe(
        message('"url"'),
      );
      const uriAtCreate = await api("post", "/apps", {
        name: "Squatter",
        url: "https://squat.example",
        redirectUris: ["https://squat.example", `https://x.${DOMAIN}/cb`],
      });
      expect((uriAtCreate.body as { message: string }).message).toBe(
        message('"redirectUris[1]"'),
      );
      // Another port of the domain serves no site: a dev server's, say
      const devPort = await api("post", "/apps", {
        name: "Dev",
        url: `https://dana.${DOMAIN}:1/`,
        redirectUris: [`https://priya.${DOMAIN}:1/`],
      });
      expect(devPort.status).toBe(201);

      await setSite(appId, { slug: "mine" });
      const other = await api("put", `/apps/${appId}`, {
        url: `https://yours.${DOMAIN}/`,
      });
      expect(other.status).toBe(400);
      expect((other.body as { message: string }).message).toBe(
        message('"url"'),
      );
      const ownSite = await api("put", `/apps/${appId}`, {
        url: `https://mine.${DOMAIN}/`,
        redirectUris: [`https://mine.${DOMAIN}/cb`],
      });
      expect(ownSite.status).toBe(200);
    });

    it("lets only the app's managers change the site", async () => {
      const res = await setSite(appId, { slug: "puzzles" }, other);
      expect(res.status).toBe(400);
      expect((res.body as { message: string }).message).toBe(
        "You do not own this app",
      );
    });

    it("stops serving an unpublished site; unpublishing keeps the slug", async () => {
      await setSite(appId, { slug: "puzzles" });
      await deploy({ "index.html": "hi" });
      expect((await site(`puzzles.${DOMAIN}`)).status).toBe(200);

      const unpublished = await api("delete", `/apps/${appId}/deploys`);
      expect(unpublished.status).toBe(200);
      expect((unpublished.body as { site: unknown }).site).toEqual({
        slug: "puzzles",
        spa: true,
      });
      expect((await site(`puzzles.${DOMAIN}`)).status).toBe(404);
      const created = await api("post", "/apps", {
        name: "Other",
        url: "https://other.example.com",
      });
      const otherApp = (created.body as { id: string }).id;
      expect((await setSite(otherApp, { slug: "puzzles" })).status).toBe(409);
      // The fs store leaves empty folders behind
      const left = fs
        .readdirSync(path.join(blobDir, "public", "sites", appId), {
          recursive: true,
          withFileTypes: true,
        })
        .filter((e) => e.isFile());
      expect(left).toEqual([]);
    });

    it("gives a new app a slug from its name; url and redirect URI default to its address", async () => {
      const created = await api("post", "/apps", { name: "Café Ünïcode!!" });
      expect(created.status).toBe(201);
      const made = created.body as {
        id: string;
        url: string;
        redirectUris: string[];
        siteUrl: string;
        site: { slug: string };
      };
      expect(made.site.slug).toMatch(new RegExp(`^cafe-unicode-${SUFFIX}$`));
      // Most apps are single-page apps
      expect(made.site).toEqual({ slug: made.site.slug, spa: true });
      expect(made.siteUrl).toMatch(
        new RegExp(`^http://${made.site.slug}\\.sites\\.test(:\\d+)?$`),
      );
      expect(made.url).toBe(made.siteUrl);
      expect(made.redirectUris).toEqual([made.siteUrl]);
      const stores = ctx().serverConfig.stores;
      expect(unwrap(await stores.slugs.getById(made.site.slug))).toEqual({
        id: made.site.slug,
        appId: made.id,
      });
      const got = await request(app)
        .get(`/api/v1/apps/${made.id}`)
        .set("Authorization", await auth(owner));
      // supertest listens on a new port per request
      const noPort = (url: string) => url.replace(/:\d+$/, "");
      expect(noPort((got.body as { siteUrl: string }).siteUrl)).toBe(
        noPort(made.siteUrl),
      );
      const listed = await request(app)
        .get("/api/v1/apps")
        .set("Authorization", await auth(owner));
      const inList = (listed.body as { id: string; siteUrl: string }[]).find(
        (a) => a.id === made.id,
      )!;
      expect(noPort(inList.siteUrl)).toBe(noPort(made.siteUrl));

      // A url of its own: redirect URIs default to it
      const own = await api("post", "/apps", {
        name: "Own",
        url: "https://own.example.com",
      });
      expect((own.body as { redirectUris: string[] }).redirectUris).toEqual([
        "https://own.example.com",
      ]);

      // No sites domain: the url is needed
      ctx().serverConfig.sitesDomain = undefined;
      const noUrl = await api("post", "/apps", { name: "No Url" });
      expect(noUrl.status).toBe(400);
      expect((noUrl.body as { message: string }).message).toBe(
        '"url" is required',
      );
    });

    it("tells the dashboard where new apps' sites go, or null without sites", async () => {
      const get = async () =>
        request(app)
          .get("/api/v1/apps/sites-domain")
          .set("Authorization", await auth(owner));
      const got = await get();
      expect(got.status).toBe(200);
      expect((got.body as { domain: string }).domain).toMatch(
        /^sites\.test(:\d+)?$/,
      );
      ctx().serverConfig.sitesDomain = undefined;
      expect((await get()).body).toEqual({ domain: null });
      expect((await request(app).get("/api/v1/apps/sites-domain")).status).toBe(
        401,
      );
    });

    it("makes slugs: name cut to 24, app if nothing's left or it's our name, a new suffix while taken", async () => {
      expect(slugBase("!!!")).toBe("app");
      expect(slugBase("  Hello,  World -- 2 ")).toBe("hello-world-2");
      const long = slugBase(`${"a".repeat(23)} b`);
      expect(long).toBe("a".repeat(23));
      expect(slugBase("x".repeat(80))).toHaveLength(24);
      expect(slugBase("Bazaar Notes")).toBe("app");
      expect(slugBase("BZR Admin")).toBe("app");
      expect(slugBase("My Bazaar Stall")).toBe("my-bazaar-stall");
      const made = await api("post", "/apps", {
        name: "Annual Family Reunion Planner",
      });
      expect((made.body as { site: { slug: string } }).site.slug).toMatch(
        new RegExp(`^annual-family-reunion-pl-${SUFFIX}$`),
      );

      // A suffix completing our name next to a role is skipped
      const roles = ["zrbbb", "ccccc"];
      const skipped = await claimNewSlug(
        ctx().serverConfig.stores.slugs,
        "app-3",
        "Help B",
        () => roles.shift()!,
      );
      expect(unwrap(skipped)).toBe("help-b-ccccc");

      const stores = ctx().serverConfig.stores;
      unwrap(await stores.slugs.insert({ id: "retry-bbbbb", appId: "x" }));
      const suffixes = ["bbbbb", "ccccc"];
      const slug = await claimNewSlug(stores.slugs, "app-2", "Retry", () =>
        suffixes.shift()!,
      );
      expect(unwrap(slug)).toBe("retry-ccccc");
      expect(unwrap(await stores.slugs.getById("retry-ccccc"))?.appId).toBe(
        "app-2",
      );
    });

    it("gives apps from before slugs one at start, once", async () => {
      const local = localStores(ctx().serverConfig.stores);
      const old = {
        ownerId: owner,
        ownerType: "user" as const,
        name: "Old App",
        url: "https://old.example.com",
        redirectUris: [],
      };
      unwrap(await local.apps.insert({ id: "old-app", ...old }));
      unwrap(
        await local.apps.insert({
          id: "gone-app",
          ...old,
          deletedAt: new Date(),
        }),
      );
      unwrap(await fillSlugs(local));
      const filled = unwrap(await local.apps.getById("old-app"))!;
      expect(filled.site?.slug).toMatch(new RegExp(`^old-app-${SUFFIX}$`));
      expect(filled.site?.spa).toBe(true);
      expect(unwrap(await local.slugs.getById(filled.site!.slug))?.appId).toBe(
        "old-app",
      );
      expect(
        unwrap(await local.apps.getById("gone-app"))?.site,
      ).toBeUndefined();
      unwrap(await fillSlugs(local));
      expect(unwrap(await local.apps.getById("old-app"))?.site).toEqual(
        filled.site,
      );
    });

    it("refuses choosing a slug when the owner may not, but sets spa", async () => {
      const getApp = async () =>
        (
          await request(app)
            .get(`/api/v1/apps/${appId}`)
            .set("Authorization", await auth(owner))
        ).body as { slugRefusal?: string };
      expect(await getApp()).not.toHaveProperty("slugRefusal");
      setLimits({ ...noLimits, mayChooseSlug: () => false });
      // The dashboard shows why
      expect((await getApp()).slugRefusal).toBe(
        "This account may not choose a slug",
      );
      const before = unwrap(
        await ctx().serverConfig.stores.apps.getById(appId),
      )!.site!.slug;
      const res = await setSite(appId, { slug: "puzzles" });
      expect(res.status).toBe(400);
      expect((res.body as { message: string }).message).toBe(
        "This account may not choose a slug",
      );
      expect(
        unwrap(await ctx().serverConfig.stores.slugs.getById("puzzles")),
      ).toBeNull();
      // The slug it has, and spa, are not choosing one
      const kept = await setSite(appId, { slug: before, spa: false });
      expect(kept.status).toBe(200);
      expect((kept.body as { site: unknown }).site).toEqual({
        slug: before,
        spa: false,
      });
    });

    it("sets spa alone, keeping the slug", async () => {
      const before = unwrap(
        await ctx().serverConfig.stores.apps.getById(appId),
      )!.site!.slug;
      const res = await setSite(appId, { spa: false });
      expect(res.status).toBe(200);
      expect((res.body as { site: unknown }).site).toEqual({
        slug: before,
        spa: false,
      });
      // An update without them keeps the site
      const renamed = await api("put", `/apps/${appId}`, {
        name: "Renamed",
        url: "https://puzzles.example.com",
      });
      expect(renamed.status).toBe(200);
      expect((renamed.body as { site: unknown }).site).toEqual({
        slug: before,
        spa: false,
      });
    });

    it("changes nothing of the app when its new slug is taken", async () => {
      const created = await api("post", "/apps", {
        name: "Other",
        url: "https://other.example.com",
      });
      const otherApp = (created.body as { id: string }).id;
      expect((await setSite(otherApp, { slug: "puzzles" })).status).toBe(200);
      const before = unwrap(
        await ctx().serverConfig.stores.apps.getById(appId),
      )!;
      const res = await api("put", `/apps/${appId}`, {
        name: "Renamed",
        url: "https://puzzles.example.com",
        slug: "puzzles",
        spa: false,
      });
      expect(res.status).toBe(409);
      expect((res.body as { message: string }).message).toBe(
        "This slug is taken",
      );
      expect(
        unwrap(await ctx().serverConfig.stores.apps.getById(appId)),
      ).toEqual(before);
      expect(
        unwrap(await ctx().serverConfig.stores.slugs.getById("puzzles")),
      ).toEqual({ id: "puzzles", appId: otherApp });
    });

    it("counts deploys against the owner's own files, not the app storage pool", async () => {
      await setSite(appId, { slug: "puzzles" });
      await deploy({ "index.html": "12345" });
      const local = localStores(ctx().serverConfig.stores);
      const { appData } = ctx().serverConfig;
      expect((await measureOwner(local, appData, owner, false)).blob).toBe(5);
      expect((await measureOwner(local, appData, owner, true)).blob).toBe(0);
      // The periodic measure too
      await checkSpace(ctx().serverConfig.stores, appData)();
      expect(
        unwrap(await local.users.getById(owner))?.blobStorageUsedBytes,
      ).toBe(5);

      // No app storage pool: still room in their own
      setLimits({
        ...noLimits,
        appStoragePool: async () => ({ db: 0, blob: 0 }),
      });
      await deploy({ "index.html": "again" });
      // Their own full: 413
      setLimits({ ...noLimits, storageLimit: () => 0 });
      const full = await api("post", `/apps/${appId}/deploys`, {
        files: [{ path: "a", size: 1, sha256: sha(Buffer.from("a")) }],
      });
      expect(full.status).toBe(413);
    });

    it("deletes a deleted app's site files and keeps its slug", async () => {
      await setSite(appId, { slug: "puzzles" });
      await deploy({ "index.html": "hi" });
      expect((await api("delete", `/apps/${appId}`)).status).toBe(200);
      expect((await site(`puzzles.${DOMAIN}`)).status).toBe(404);
      const left = fs
        .readdirSync(path.join(blobDir, "public", "sites", appId), {
          recursive: true,
          withFileTypes: true,
        })
        .filter((e) => e.isFile());
      expect(left).toEqual([]);
      const created = await api("post", "/apps", {
        name: "Other",
        url: "https://other.example.com",
      });
      const otherApp = (created.body as { id: string }).id;
      expect((await setSite(otherApp, { slug: "puzzles" })).status).toBe(409);
    });
  });
}

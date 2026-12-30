/** Publishing a site by an upload link (controllers/site-upload.ts), as the MCP tool apps_deploy does */
import { execFileSync, execFile } from "node:child_process";
import { createHash, randomBytes } from "node:crypto";
import fs from "node:fs";
import type http from "node:http";
import type { AddressInfo } from "node:net";
import os from "node:os";
import path from "node:path";
import { promisify } from "node:util";
import { gzipSync } from "node:zlib";
import jwt from "jsonwebtoken";
import request from "supertest";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StreamableHTTPClientTransport } from "@modelcontextprotocol/sdk/client/streamableHttp.js";

import { server } from "../server.ts";
import { getFsBlobStore } from "../blob/fs.ts";
import { noLimits, setLimits } from "../limits/hooks.ts";
import type { ServerConfig } from "../types/config.ts";
import { signFileToken } from "../utils/file-url.ts";
import { UPLOAD_LINK_SECONDS, signUploadToken } from "../utils/upload-link.ts";
import { useTestContextOnce } from "./helpers/context.ts";
import { getDbCases } from "./helpers/db-cases.ts";

const DOMAIN = "sites.test";

for (const { factory, name } of getDbCases()) {
  describe(`${name}: site uploads`, () => {
    const ctx = useTestContextOnce({ factory });
    let app: http.Server;
    let base: string;
    let tmp: string;
    let config: ServerConfig;
    let user: string;
    let tool: string;
    let appId: string;
    let host: string;

    const login = async (handle: string) => {
      const res = await request(base)
        .post("/api/v1/auth/dev-login")
        .send({ email: `${handle}@example.com`, handle, name: handle });
      expect(res.status).toBe(200);
      return res.body.token as string;
    };
    /** A tool's token, through consent */
    async function connect(as: string, scope = "apps:read apps:write") {
      const redirect_uri = "http://127.0.0.1:1/callback";
      const verifier = randomBytes(32).toString("base64url");
      const consent = await request(base)
        .post("/api/v1/tools/authorize")
        .set("Authorization", `Bearer ${as}`)
        .send({
          client_id: "bzr-cli",
          redirect_uri,
          response_type: "code",
          scope,
          state: "s",
          code_challenge: createHash("sha256")
            .update(verifier)
            .digest("base64url"),
          code_challenge_method: "S256",
        });
      const code = new URL(consent.body.redirectURL).searchParams.get("code")!;
      const res = await request(base)
        .post("/api/v1/tools/token")
        .type("form")
        .send({
          client_id: "bzr-cli",
          grant_type: "authorization_code",
          code,
          redirect_uri,
          code_verifier: verifier,
        });
      expect(res.status).toBe(200);
      return res.body.access_token as string;
    }
    const api = (
      method: "get" | "post" | "put" | "delete",
      url: string,
      token = tool,
    ) =>
      request(base)
        [method](`/api/v1${url}`)
        .set("Authorization", `Bearer ${token}`);
    const link = async () => {
      const res = await api("post", `/apps/${appId}/deploys/upload-link`);
      expect(res.status).toBe(201);
      return res.body.path as string;
    };
    /** Without content type, like `curl -T -` */
    const upload = (url: string, body: Buffer) =>
      request(base)
        .put(url)
        .serialize((b) => b as unknown as string)
        .unset("Content-Type")
        .send(body);
    const site = (urlPath = "/") =>
      request(base).get(urlPath).set("Host", host);
    /** A folder with these files, `null` for a link */
    function folder(files: Record<string, string | Buffer | null>): string {
      const dir = fs.mkdtempSync(path.join(tmp, "site-"));
      for (const [p, data] of Object.entries(files)) {
        const file = path.join(dir, p);
        fs.mkdirSync(path.dirname(file), { recursive: true });
        if (data === null) fs.symlinkSync("/etc/passwd", file);
        else fs.writeFileSync(file, data);
      }
      return dir;
    }
    const pack = (
      files: Record<string, string | Buffer | null>,
      ...a: string[]
    ) =>
      execFileSync("tar", ["-czf", "-", ...a, "-C", folder(files), "."], {
        maxBuffer: 1 << 30,
      });
    const appSite = async () =>
      (await api("get", `/apps/${appId}`)).body.site as {
        deployId?: string;
        deploys?: { id: string; files: number; bytes: number }[];
      };
    /** What's stored for the app, by deploy */
    const stored = async () => [
      ...new Set(
        (await config.publicBlobStore!.list(`sites/${appId}/`)).map((b) =>
          b.key.split("/")[2]!.replace(".json", ""),
        ),
      ),
    ];

    beforeAll(async () => {
      tmp = fs.mkdtempSync(path.join(os.tmpdir(), "uploads-"));
      config = ctx().serverConfig as unknown as ServerConfig;
      Object.assign(config, {
        frontendDir: "./",
        getDataLocation: async () => undefined,
        sitesDomain: DOMAIN,
        publicBlobStore: getFsBlobStore(path.join(tmp, "blobs")),
      });
      app = server(config);
      await new Promise<void>((r) => app.listen(0, "127.0.0.1", r));
      base = `http://127.0.0.1:${(app.address() as AddressInfo).port}`;
      user = await login("uploader");
    });
    afterAll(async () => {
      await new Promise((r) => app.close(r));
      fs.rmSync(tmp, { recursive: true, force: true });
    });
    beforeEach(async () => {
      tool = await connect(user);
      const created = await api("post", "/apps").send({ name: "Up" });
      expect(created.status).toBe(201);
      appId = created.body.id;
      host = `${created.body.site.slug}.${DOMAIN}`;
    });
    afterEach(() => setLimits(noLimits));

    it("publishes a folder in one request, once per link", async () => {
      const url = await link();
      const res = await upload(
        url,
        pack({
          "index.html": "<h1>one</h1>",
          "assets/app 1.js": "js",
          ".well-known/x": "known",
          ".env": "SECRET",
          ".git/HEAD": "ref",
          "._index.html": "mac",
        }),
      );
      expect(res.status, res.text).toBe(201);
      expect(res.body).toMatchObject({ files: 3 });
      expect(res.body.url).toMatch(new RegExp(`^http://${host}:\\d+$`));
      expect((await site()).text).toBe("<h1>one</h1>");
      const js = await site("/assets/app%201.js");
      expect(js.text).toBe("js");
      expect(js.headers["content-type"]).toBe("text/javascript; charset=utf-8");
      expect((await site("/.well-known/x")).body.toString()).toBe("known");
      // Hidden: spa serves the page instead
      expect((await site("/.env")).text).toBe("<h1>one</h1>");

      const again = await upload(url, pack({ "index.html": "two" }));
      expect(again.status).toBe(401);
      expect(again.body.message).toMatch(/link was used/);
      expect((await site()).text).toBe("<h1>one</h1>");
      expect(await stored()).toEqual([res.body.id]);
    });

    it("ends earlier links when one is used, also after unpublishing", async () => {
      const [early, used] = [await link(), await link()];
      expect((await upload(used, pack({ "index.html": "1" }))).status).toBe(
        201,
      );
      expect((await api("delete", `/apps/${appId}/deploys`)).status).toBe(200);
      for (const url of [early, used]) {
        expect((await upload(url, pack({ "index.html": "x" }))).status).toBe(
          401,
        );
      }
      expect(await stored()).toEqual([]);
      expect(
        (await upload(await link(), pack({ "index.html": "2" }))).status,
      ).toBe(201);
    });

    it("keeps the served deploy and the newest others, to roll back to", async () => {
      setLimits({ ...noLimits, siteDeploys: () => 2 });
      const ids: string[] = [];
      for (const v of ["1", "2", "3"]) {
        const res = await upload(await link(), pack({ "index.html": v }));
        expect(res.status).toBe(201);
        ids.push(res.body.id);
      }
      expect((await appSite()).deploys!.map((d) => d.id)).toEqual(ids.slice(1));
      expect((await stored()).sort()).toEqual(ids.slice(1).sort());
      const back = await api(
        "post",
        `/apps/${appId}/deploys/${ids[1]}/activate`,
      );
      expect(back.status).toBe(200);
      expect((await site()).text).toBe("2");
    });

    it("refuses bad archives, keeps nothing of them, and the link still works", async () => {
      const url = await link();
      const outside = fs.mkdtempSync(path.join(tmp, "out-"));
      fs.writeFileSync(path.join(outside, "x"), "x");
      const up = execFileSync("tar", [
        "-czPf",
        "-",
        "-C",
        outside,
        `../${path.basename(outside)}/x`,
      ]);
      const twice = execFileSync("tar", [
        ...["-czf", "-", "-C", folder({ "index.html": "x" })],
        ...["--hard-dereference", "index.html", "index.html"],
      ]);
      const good = pack({ "index.html": "x", "a.js": "y".repeat(5000) });
      const cases: [Buffer, number, RegExp][] = [
        [Buffer.from("no archive"), 400, /Not a \.tar\.gz/],
        [Buffer.alloc(0), 400, /tar/i],
        [gzipSync("no tar at all"), 400, /tar archive/],
        [good.subarray(0, good.length - 20), 400, /Not a \.tar\.gz/],
        [up, 400, /Invalid path/],
        [twice, 400, /Path listed twice/],
        [pack({ "index.html": "x", passwd: null }), 400, /not links: passwd/],
        [pack({ "dist/index.html": "x" }), 400, /No index\.html/],
        [
          pack({ "index.html": "x", big: Buffer.alloc(10 * 1024 * 1024 + 1) }),
          400,
          /at most 10 MB: big/,
        ],
        // A bomb: 210 MB of zeros in a few hundred KB
        [
          gzipSync(
            Buffer.concat([
              execFileSync("tar", ["-cf", "-", "-C", outside, "x"]).subarray(
                0,
                1024,
              ),
              ...Array.from({ length: 21 }, () => bigEntry),
            ]),
          ),
          413,
          /200 MB unpacked/,
        ],
      ];
      for (const [body, status, message] of cases) {
        const res = await upload(url, body);
        expect(res.status, `${message}: ${res.text}`).toBe(status);
        expect(res.body.message).toMatch(message);
      }
      expect(await stored()).toEqual([]);
      expect((await appSite()).deploys).toBeUndefined();
      expect((await upload(url, good)).status).toBe(201);
    }, 30_000);

    it("counts against the owner's storage", async () => {
      // Someone with nothing stored yet
      tool = await connect(await login("newcomer"));
      const own = await api("post", "/apps").send({ name: "Mine" });
      appId = own.body.id;
      setLimits({ ...noLimits, storageLimit: () => 1000 });
      const url = await link();
      const res = await upload(url, pack({ "index.html": "x".repeat(2000) }));
      expect(res.status).toBe(413);
      expect(await stored()).toEqual([]);
      expect((await upload(url, pack({ "index.html": "x" }))).status).toBe(201);
    });

    it("takes a link's own token only, for its app, while the tool's login holds", async () => {
      const body = pack({ "index.html": "x" });
      const at = (token: string, id = appId) =>
        upload(`/api/v1/apps/${id}/deploys/upload?token=${token}`, body);
      const token = (await link()).split("token=")[1]!;
      const claims = jwt.decode(token) as Record<string, string>;
      const secret = config.fileUrlSecret;
      expect(Number(claims.exp) - Number(claims.iat)).toBe(UPLOAD_LINK_SECONDS);

      const other = await api("post", "/apps").send({ name: "Other" });
      expect((await at(token, other.body.id)).status).toBe(401);
      expect((await at("")).status).toBe(401);
      expect((await at(tool)).status).toBe(401);
      expect(
        (
          await at(
            signFileToken(
              {
                user: claims.user!,
                app: appId,
                owner: claims.user!,
                file: "f",
              },
              600,
              secret,
            ),
          )
        ).status,
      ).toBe(401);
      const signed = (change: object, key = secret) =>
        jwt.sign({ ...claims, ...change }, key);
      expect((await at(signed({}, "x".repeat(32)))).status).toBe(401);
      expect(
        (await at(signed({ exp: Math.floor(Date.now() / 1000) - 1 }))).status,
      ).toBe(401);
      expect((await at(signed({ aud: "bazaar-file" }))).status).toBe(401);
      // Nor is it a token for anything else
      expect((await api("get", "/apps", token)).status).toBe(401);

      // A login that may only read, or that ended
      const reader = await connect(user, "apps:read");
      expect(
        (await api("post", `/apps/${appId}/deploys/upload-link`, reader))
          .status,
      ).toBe(403);
      const grants = (await api("get", "/tools/grants", user)).body as {
        id: string;
        scopes: string[];
      }[];
      const readerId = grants.find((g) => !g.scopes.includes("apps:write"))!.id;
      expect(
        (
          await at(
            signUploadToken(
              { user: claims.user!, app: appId, grant: readerId },
              secret,
            ),
          )
        ).status,
      ).toBe(401);
      expect(
        (await api("delete", `/tools/grants/${claims.grant}`, user)).status,
      ).toBeLessThan(300);
      const ended = await at(token);
      expect(ended.status).toBe(401);
      expect(ended.body.message).toBe("The tool's connection ended");
      expect(await stored()).toEqual([]);
    });

    it("makes links for tools, for apps their user manages", async () => {
      const path = `/apps/${appId}/deploys/upload-link`;
      expect((await api("post", path, user)).status).toBe(400);
      const stranger = await connect(await login("stranger"));
      expect((await api("post", path, stranger)).status).toBe(400);
    });

    it("apps_deploy: its command publishes the folder, without the files in a tool call", async () => {
      const client = new Client({ name: "test", version: "0" });
      await client.connect(
        new StreamableHTTPClientTransport(new URL(`${base}/mcp`), {
          requestInit: { headers: { Authorization: `Bearer ${tool}` } },
        }),
      );
      const res = (await client.callTool({
        name: "apps_deploy",
        arguments: { appId },
      })) as { content: { text: string }[] };
      const text = res.content[0]!.text;
      const command = text.split("\n").find((l) => l.startsWith("tar "))!;
      expect(command, text).toContain(`${base}/api/v1/apps/${appId}/`);
      const dir = folder({
        "index.html": "from the shell",
        "big.bin": randomBytes(3 * 1024 * 1024),
      });
      const { stdout } = await promisify(execFile)(
        "sh",
        ["-c", command.replace("DIST", dir)],
        {
          env: { ...process.env, NO_PROXY: "127.0.0.1", no_proxy: "127.0.0.1" },
        },
      );
      expect(JSON.parse(stdout)).toMatchObject({ files: 2 });
      expect((await site()).text).toBe("from the shell");
      await client.close();
    });
  });
}

/** A tar entry of 10 MB of zeros, with a hidden name: skipped, but counted */
const bigEntry = (() => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "bomb-"));
  fs.writeFileSync(path.join(dir, ".zeros"), Buffer.alloc(10 * 1024 * 1024));
  const tar = execFileSync("tar", ["-cf", "-", "-C", dir, ".zeros"], {
    maxBuffer: 1 << 30,
  });
  fs.rmSync(dir, { recursive: true });
  return tar.subarray(0, 512 + 10 * 1024 * 1024);
})();

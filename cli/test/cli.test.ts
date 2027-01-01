/**
 * `bzr` against a running Bazaar (the mock): login through the consent page
 * (the test answers it, as the dashboard would), then apps, then logout.
 */
import { spawn, type ChildProcess } from "node:child_process";
import { createServer, get as httpGet } from "node:http";
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import type { Tokens } from "../src/session.ts";

const server = "http://localhost:3405";
/** Another server, where the account lives and that answers the login */
const home = "http://localhost:3406";
const cwd = fileURLToPath(new URL("..", import.meta.url));
const configHome = mkdtempSync(join(tmpdir(), "bzr-cli-"));
const mocks: ChildProcess[] = [];
const jwts: Record<string, string> = {};

/** Starts a mock at `url` and logs the test user in there */
async function start(url: string) {
  const port = new URL(url).port;
  mocks.push(
    spawn(process.execPath, ["src/bzr.ts", "mock", "-p", port], {
      cwd,
      stdio: "ignore",
    }),
  );
  for (let i = 0; i < 100; i++) {
    const up = await fetch(`${url}/health`).then(
      (r) => r.ok,
      () => false,
    );
    if (up) break;
    await new Promise((r) => setTimeout(r, 100));
  }
  const dev = await fetch(`${url}/api/v1/auth/dev-login`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({
      email: "cli@example.com",
      handle: "clitester",
      name: "Cli Tester",
    }),
  });
  jwts[url] = ((await dev.json()) as { token: string }).token;
}

beforeAll(() => Promise.all([start(server), start(home)]), 15_000);

afterAll(() => {
  for (const m of mocks) m.kill();
  rmSync(configHome, { recursive: true, force: true });
});

/** Runs `bzr args`; `onStderr` sees each chunk while it runs */
function bzr(
  args: string[],
  onStderr?: (text: string) => void,
  env: Record<string, string> = {},
): Promise<{ code: number; out: string; err: string }> {
  return new Promise((resolve) => {
    const child = spawn(process.execPath, ["src/bzr.ts", ...args], {
      cwd,
      env: {
        ...process.env,
        XDG_CONFIG_HOME: configHome,
        BAZAAR_URL: "",
        BZR_DEFAULT_SERVER: "",
        ...env,
      },
    });
    let out = "";
    let err = "";
    child.stdout.on("data", (d: Buffer) => (out += d.toString()));
    child.stderr.on("data", (d: Buffer) => {
      err += d.toString();
      onStderr?.(err);
    });
    child.on("close", (code) => resolve({ code: code ?? -1, out, err }));
  });
}

/**
 * `bzr login`, answering its consent page as the dashboard would; at
 * another server (`at`) as the dashboard of an account living there would
 */
function login(allow: boolean, at = server) {
  let answered = false;
  return bzr(["login", "--server", server, "--no-browser"], (err) => {
    const page = /http:\/\/\S+\/connect\?\S+/.exec(err)?.[0];
    if (page == null || answered) return;
    answered = true;
    const query = Object.fromEntries(new URL(page).searchParams);
    // The token is for the server that grants it
    query.resource = at;
    void (async () => {
      const res = await fetch(`${at}/api/v1/tools/authorize`, {
        method: "POST",
        headers: {
          "content-type": "application/json",
          authorization: `Bearer ${jwts[at]}`,
        },
        body: JSON.stringify({ ...query, ...(allow ? {} : { deny: true }) }),
      });
      const { redirectURL } = (await res.json()) as { redirectURL: string };
      // The browser following the redirect to the CLI
      await fetch(redirectURL);
    })();
  });
}

const grantsAt = (url: string) =>
  fetch(`${url}/api/v1/tools/grants`, {
    headers: { authorization: `Bearer ${jwts[url]}` },
  }).then((r) => r.json() as Promise<unknown[]>);

test("login needs a server; --server only on login", async () => {
  const none = await bzr(["login", "--no-browser"]);
  expect(none.code).toBe(2);
  expect(none.err).toContain(
    "bzr: Which Bazaar? Pass --server <url> or set BAZAAR_URL.",
  );
  // The default the package was built with (here: the env, as in source)
  const byDefault = await bzr(["login", "--no-browser"], undefined, {
    BZR_DEFAULT_SERVER: "localhost:1",
  });
  expect(byDefault.err).toContain("bzr: Can't reach https://localhost:1");
  // A web page where the server's metadata should be
  const page = createServer((_, res) => {
    res.writeHead(200, { "content-type": "text/html" });
    res.end("<!doctype html><title>Not Bazaar</title>");
  });
  await new Promise<void>((r) => page.listen(0, "127.0.0.1", r));
  const pageUrl = `http://127.0.0.1:${(page.address() as { port: number }).port}`;
  const notBazaar = await bzr(["login", "--server", pageUrl, "--no-browser"]);
  page.close();
  expect(notBazaar.code).toBe(1);
  expect(notBazaar.err).toContain(
    `bzr: ${pageUrl} doesn't look like a Bazaar the CLI can log in to (200)`,
  );
  // A host alone is https
  const bare = await bzr(["login", "--server", "localhost:1", "--no-browser"]);
  expect(bare.code).toBe(1);
  expect(bare.err).toContain("bzr: Can't reach https://localhost:1");
  const other = await bzr(["whoami", "--server", server]);
  expect(other.code).toBe(2);
  expect(other.err).toContain("bzr: --server is for bzr login and bzr mcp");
});

test("refused consent logs nothing in", async () => {
  const res = await login(false);
  expect(res.code).toBe(4);
  expect(res.err).toContain("bzr: Login refused (access_denied)");
});

test("login, apps, logout", async () => {
  const logged = await login(true);
  expect(logged.err).not.toContain("bzr:");
  expect(logged.code).toBe(0);
  expect(logged.out).toContain(`Logged in to ${server} as Cli Tester`);
  const file = join(configHome, "bazaar", "credentials.json");
  expect(statSync(file).mode & 0o777).toBe(0o600);

  // Logging in again replaces the login and ends its grant
  expect((await login(true)).code).toBe(0);
  expect(await grantsAt(server)).toHaveLength(1);

  const me = await bzr(["whoami", "--json"]);
  expect(JSON.parse(me.out)).toMatchObject({ server, handle: "clitester" });

  // A failing server doesn't log out
  const saved = () => JSON.parse(readFileSync(file, "utf8")) as Tokens;
  const edit = (change: Partial<Tokens>) =>
    writeFileSync(file, JSON.stringify({ ...saved(), ...change }));
  const failing = createServer((_req, res) => res.writeHead(502).end());
  await new Promise<void>((r) => failing.listen(0, "127.0.0.1", r));
  const issuer = saved().issuer;
  edit({
    issuer: `http://127.0.0.1:${(failing.address() as { port: number }).port}`,
  });
  const down = await bzr(["whoami"]);
  failing.close();
  expect(down.code).toBe(1);
  expect(down.err).toContain("bzr: 502: Bad Gateway");
  edit({ issuer });
  expect((await bzr(["whoami"])).code).toBe(0);

  const created = await bzr([
    "apps",
    "create",
    "--name",
    "Cli App",
    "--url",
    "http://localhost:5173",
  ]);
  expect(created.code).toBe(0);
  const app = JSON.parse(created.out) as { id: string; redirectUris: string[] };
  expect(app.redirectUris).toEqual(["http://localhost:5173"]);

  const updated = await bzr([
    "apps",
    "update",
    app.id,
    "--add-redirect-uri",
    "https://cli-app.example/",
  ]);
  expect(JSON.parse(updated.out).redirectUris).toEqual([
    "http://localhost:5173",
    "https://cli-app.example/",
  ]);

  const list = await bzr(["apps", "list"]);
  expect((JSON.parse(list.out) as { id: string }[]).map((a) => a.id)).toContain(
    app.id,
  );

  const unsure = await bzr(["apps", "delete", app.id]);
  expect(unsure.code).toBe(2);
  expect(unsure.err).toContain(
    "bzr: Deleting Cli App can't be undone. Add --yes to delete it.",
  );
  expect((await bzr(["apps", "delete", app.id, "--yes"])).code).toBe(0);

  const out = await bzr(["logout"]);
  expect(out.out).toContain(`Logged out of ${server}`);
  // The grant ended on the server, not only here
  expect(await grantsAt(server)).toEqual([]);
  const after = await bzr(["whoami"]);
  expect(after.code).toBe(4);
  expect(after.err).toContain(
    "bzr: Not logged in. Run: bzr login --server <url>",
  );
  const again = await bzr(["logout"]);
  expect(again.code).toBe(0);
  expect(again.out).toContain("Not logged in");
}, 30_000);

test("a login ended elsewhere logs the CLI out", async () => {
  expect((await login(true)).code).toBe(0);
  const [grant] = (await grantsAt(server)) as { id: string }[];
  await fetch(`${server}/api/v1/tools/grants/${grant!.id}`, {
    method: "DELETE",
    headers: { authorization: `Bearer ${jwts[server]}` },
  });
  const ended = await bzr(["whoami"]);
  expect(ended.code).toBe(4);
  expect(ended.err).toContain(
    "bzr: Not logged in. Run: bzr login --server <url>",
  );
  expect(existsSync(join(configHome, "bazaar", "credentials.json"))).toBe(
    false,
  );
}, 30_000);

/** GET on a site's host (a slug, or `{preview}--{slug}`): Node may not resolve *.localhost */
const get = (slug: string, path: string) =>
  new Promise<{ status: number; body: string }>((resolve, reject) => {
    httpGet(
      {
        host: "127.0.0.1",
        port: 3405,
        path,
        headers: { host: `${slug}.localhost:3405` },
      },
      (res) => {
        let body = "";
        res.on("data", (c: Buffer) => (body += c.toString()));
        res.on("end", () => {
          headers.set(`${slug}${path}`, res.headers);
          resolve({ status: res.statusCode ?? 0, body });
        });
      },
    ).on("error", reject);
  });
/** The last `get`'s response headers, by slug and path */
const headers = new Map<string, Record<string, unknown>>();

test("site: create gives an address, deploy, change slug, roll back, unpublish", async () => {
  expect((await login(true)).code).toBe(0);
  const created = await bzr(["apps", "create", "--name", "Site App"]);
  expect(created.err).toBe("");
  const app = JSON.parse(created.out) as {
    id: string;
    name: string;
    url: string;
    redirectUris: string[];
    siteUrl: string;
    site: { slug: string; spa?: boolean };
  };
  const id = app.id;
  // A slug from the name, and the url and redirect URI default to its address
  expect(app.site.slug).toMatch(/^site-app-[bcdfghjkmnpqrstvwxz2-9]{5}$/);
  expect(app.site.spa).toBe(true);
  expect(app.siteUrl).toBe(`http://${app.site.slug}.localhost:3405`);
  expect(app.url).toBe(app.siteUrl);
  expect(app.redirectUris).toEqual([app.siteUrl]);

  const dir = mkdtempSync(join(tmpdir(), "bzr-site-"));
  mkdirSync(join(dir, "assets"));
  mkdirSync(join(dir, ".git"));
  writeFileSync(join(dir, "index.html"), "v1");
  writeFileSync(join(dir, "assets", "app 1.js"), "js");
  writeFileSync(join(dir, ".git", "HEAD"), "secret");
  const first = await bzr(["apps", "deploy", id, dir]);
  expect(first.err).toBe("");
  const firstDeploy = JSON.parse(first.out) as { id: string; url: string };
  expect(firstDeploy.url).toBe(app.siteUrl);
  const generated = app.site.slug;
  expect(await get(generated, "/")).toEqual({ status: 200, body: "v1" });
  expect(await get(generated, "/assets/app%201.js")).toEqual({
    status: 200,
    body: "js",
  });
  // Not uploaded: spa (the default) serves the page
  expect((await get(generated, "/.git/HEAD")).body).toBe("v1");

  const slug = `cli-${Date.now()}`;
  const updated = await bzr(["apps", "update", id, "--slug", slug]);
  expect(updated.code).toBe(0);
  expect((JSON.parse(updated.out) as { siteUrl: string }).siteUrl).toBe(
    `http://${slug}.localhost:3405`,
  );
  expect((await get(generated, "/")).status).toBe(404);
  expect(await get(slug, "/")).toEqual({ status: 200, body: "v1" });

  // The app's URL and redirect URIs on its site moved with it
  const movedTo = `http://${slug}.localhost:3405`;
  expect(JSON.parse(updated.out)).toMatchObject({
    url: movedTo,
    redirectUris: [movedTo],
  });

  const noSpa = await bzr(["apps", "update", id, "--no-spa"]);
  expect(noSpa.code).toBe(0);
  // Only spa changed
  expect(JSON.parse(noSpa.out)).toMatchObject({
    name: app.name,
    url: movedTo,
    redirectUris: [movedTo],
    site: { slug, spa: false },
  });
  writeFileSync(join(dir, "index.html"), "v2");
  expect((await bzr(["apps", "deploy", id, dir])).code).toBe(0);
  expect((await get(slug, "/")).body).toBe("v2");
  expect((await get(slug, "/nope")).status).toBe(404);
  const back = await bzr(["apps", "rollback", id, firstDeploy.id]);
  expect(back.code).toBe(0);
  expect((await get(slug, "/")).body).toBe("v1");

  const unsure = await bzr(["apps", "unpublish", id]);
  expect(unsure.code).toBe(2);
  expect((await bzr(["apps", "unpublish", id, "--yes"])).code).toBe(0);
  expect((await get(slug, "/")).status).toBe(404);
  const after = JSON.parse((await bzr(["apps", "get", id])).out) as {
    site: { slug: string; deploys?: unknown[] };
  };
  // The slug and settings stay, the deploys go
  expect(after.site).toEqual({ slug, spa: false });
  rmSync(dir, { recursive: true, force: true });
  await bzr(["apps", "delete", id, "--yes"]);
  await bzr(["logout"]);
}, 30_000);

test("deploy: previews, immutable prefixes from the build, the app ID filled in", async () => {
  expect((await login(true)).code).toBe(0);
  const created = await bzr(["apps", "create", "--name", "Built App"]);
  const app = JSON.parse(created.out) as { id: string; site: { slug: string } };
  const slug = app.site.slug;
  const dir = mkdtempSync(join(tmpdir(), "bzr-build-"));
  mkdirSync(join(dir, "assets"));
  mkdirSync(join(dir, ".bazaar"));
  const page = (v: string) =>
    `<meta name="bazaar-app-id" content="dev-id"><meta name="bazaar-server" content="http://x">${v}`;
  writeFileSync(join(dir, "index.html"), page("v1"));
  writeFileSync(join(dir, "assets", "index-aaaa.js"), "js");
  writeFileSync(
    join(dir, ".bazaar", "site.json"),
    JSON.stringify({ immutable: ["assets/"] }),
  );
  expect((await bzr(["apps", "deploy", app.id, dir])).code).toBe(0);
  // The target app's ID; the server stays the build's
  expect((await get(slug, "/")).body).toBe(
    `<meta name="bazaar-app-id" content="${app.id}"><meta name="bazaar-server" content="http://x">v1`,
  );
  expect((await get(slug, "/assets/index-aaaa.js")).body).toBe("js");
  expect(headers.get(`${slug}/assets/index-aaaa.js`)?.["cache-control"]).toBe(
    "public, max-age=31536000, immutable",
  );
  // Not uploaded: the SPA's page instead
  expect((await get(slug, "/.bazaar/site.json")).body).toContain("v1");

  // A preview isn't served at the site until it's rolled forward
  writeFileSync(join(dir, "index.html"), page("v2"));
  const preview = await bzr(["apps", "deploy", app.id, dir, "--preview"]);
  expect(preview.code).toBe(0);
  const uploaded = JSON.parse(preview.out) as {
    id: string;
    previewUrl: string;
  };
  const label = uploaded.id.slice(-8);
  expect(uploaded.previewUrl).toBe(`http://${label}--${slug}.localhost:3405`);
  expect((await get(`${label}--${slug}`, "/")).body).toContain("v2");
  expect((await get(slug, "/")).body).toContain("v1");
  expect((await bzr(["apps", "rollback", app.id, uploaded.id])).code).toBe(0);
  expect((await get(slug, "/")).body).toContain("v2");

  // --immutable wins over the build's
  writeFileSync(join(dir, "other.js"), "x");
  await bzr(["apps", "deploy", app.id, dir, "--immutable", "other/"]);
  expect((await get(slug, "/assets/index-aaaa.js")).body).toBe("js");
  expect(headers.get(`${slug}/assets/index-aaaa.js`)?.["cache-control"]).toBe(
    "public, max-age=60",
  );
  rmSync(dir, { recursive: true, force: true });
  await bzr(["apps", "delete", app.id, "--yes"]);
  await bzr(["logout"]);
}, 30_000);

test("consent answered by another server: the CLI swaps and calls there", async () => {
  const logged = await login(true, home);
  expect(logged.err).not.toContain("bzr:");
  expect(logged.code).toBe(0);
  // It says where it went
  expect(logged.out).toContain(`Logged in to ${home} as Cli Tester`);

  // Calls go to the account's server, not the one asked
  const created = await bzr([
    "apps",
    "create",
    "--name",
    "Home App",
    "--url",
    "http://localhost:5173",
  ]);
  expect(created.code).toBe(0);
  const { id } = JSON.parse(created.out) as { id: string };
  const at = (url: string) =>
    fetch(`${url}/api/v1/apps`, {
      headers: { authorization: `Bearer ${jwts[url]}` },
    }).then((r) => r.json() as Promise<{ id: string }[]>);
  expect((await at(home)).map((a) => a.id)).toContain(id);
  expect((await at(server)).map((a) => a.id)).not.toContain(id);

  const me = await bzr(["whoami", "--json"]);
  expect(JSON.parse(me.out)).toMatchObject({ server: home });
  expect((await bzr(["logout"])).out).toContain(`Logged out of ${home}`);
  expect(await grantsAt(home)).toEqual([]);
}, 30_000);

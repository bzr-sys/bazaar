/**
 * `bzr` commands for a real Bazaar server: log in, see who you are, manage
 * your apps (`bzr mock` is bzr.ts).
 */
import { createHash } from "node:crypto";
import { readFile, readdir } from "node:fs/promises";
import { join, relative, sep } from "node:path";
import { parseArgs } from "node:util";
import type { App } from "@bzr/bazaar-server/types/db-records.ts";
import {
  CliError,
  api,
  defaultServer,
  loggedIn,
  login,
  logout,
  serverUrl,
} from "./session.ts";
import { runMcp } from "./mcp.ts";

export const usage = `bzr: Bazaar from the terminal

  bzr login [--server <url>] [--no-browser]   connect to your account in the browser
  bzr logout                                  end the CLI's access
  bzr whoami                                  who you are, and your orgs
  bzr apps list
  bzr apps get <id>                           its settings, and its site's deploys
  bzr apps create --name <name> [--url <app url>] [--redirect-uri <uri>]... [--org <id>]
  bzr apps update <id> [--name <name>] [--url <app url>]
                  [--add-redirect-uri <uri>]... [--remove-redirect-uri <uri>]...
                  [--slug <slug>] [--spa | --no-spa]
  bzr apps delete <id> --yes
  bzr apps deploy <id> <dir> [--preview] [--immutable <prefix>]...
                                               publish <dir> at the app's site address
  bzr apps rollback <id> <deploy id>           serve an earlier deploy again (IDs: get)
  bzr apps unpublish <id> --yes                delete every deploy; the slug stays
  bzr mcp [--server <url>] [--dev]            the Bazaar tools for an MCP client (stdio)
  bzr mock [options]                          start the mock server (bzr mock -h)

  --dev           bzr mcp: the tools on a mock of their own, with test people
  --server <url>  the Bazaar server to log in to (https if no scheme); default
                  BAZAAR_URL, else ${defaultServer ?? "none"}. It may hand you to your
                  account's server, which login prints. One login at a time.
  --url           the app's address; default its site, {slug}.<the server's sites domain>
  --redirect-uri  where Bazaar may send users back after login; default the app url.
                  ... after an option: give it once per value
  --org <id>      the org that owns the app, instead of you; you must be its admin.
                  Org IDs: bzr whoami
  --slug <slug>   the site's address: {slug}.<sites domain>. New apps get one from their
                  name and 5 random characters
  --spa           a single-page app: unknown paths serve index.html (on for new apps);
                  --no-spa for real 404s and 404.html
  --preview       deploy: upload without serving it; look at it at its preview address,
                  then serve it with rollback
  --immutable     deploy: a folder of files named by their content's hash (assets/):
                  browsers keep them a year. Default: <dir>/.bazaar/site.json's
                  "immutable", which @bzr/vite writes
  --json          print JSON (the default when the output isn't a terminal)

Examples:
  bzr apps create --name "Retreat RSVP"
  bzr apps deploy <id> ./dist
  bzr apps create --name "Retreat RSVP" --url https://rsvp.example \\
    --redirect-uri https://rsvp.example/ --redirect-uri http://localhost:5173/
  bzr apps create --name "Team Board" --url https://board.example --org <org id>`;

type Print = (line: string) => void;

function table(rows: string[][], print: Print): void {
  const widths = rows[0]!.map((_, i) =>
    Math.max(...rows.map((r) => (r[i] ?? "").length)),
  );
  for (const r of rows) {
    print(
      r.map((c, i) => (i < r.length - 1 ? c.padEnd(widths[i]!) : c)).join("  "),
    );
  }
}

/** An app as its managers get it: with its site's address */
type ShownApp = App & { siteUrl?: string };

function showApp(app: ShownApp, print: Print): void {
  print(`${app.name}  (${app.id})`);
  print(`  url            ${app.url}`);
  print(`  redirect URIs  ${app.redirectUris.join(", ") || "none"}`);
  print(`  owner          ${app.ownerType ?? "user"} ${app.ownerId}`);
  if (app.site != null) {
    const spa = app.site.spa === true ? ", spa" : "";
    print(
      `  site           ${app.siteUrl ?? app.site.slug}  (slug ${app.site.slug}${spa})`,
    );
    for (const d of app.site.deploys ?? []) {
      const serving = d.id === app.site.deployId ? "  serving" : "";
      print(`    deploy ${d.id}  ${d.createdAt}  ${d.files} files${serving}`);
    }
  }
}

/**
 * The app's ID in `<meta name="bazaar-app-id">`, so one build serves every app
 * it's deployed to (dev, prod). Pages without it stay as they are
 */
export function fillAppId(html: string, appId: string): string {
  const value = appId.replaceAll("&", "&amp;").replaceAll('"', "&quot;");
  return html.replace(
    /(<meta\s+name=["']bazaar-app-id["']\s+content=)(["'])[^"']*\2/g,
    `$1"${value}"`,
  );
}

/** What a build says about its site: `<dir>/.bazaar/site.json` */
async function siteSettings(dir: string): Promise<{ immutable?: string[] }> {
  let text: string;
  try {
    text = await readFile(join(dir, ".bazaar", "site.json"), "utf8");
  } catch {
    return {};
  }
  try {
    return JSON.parse(text) as { immutable?: string[] };
  } catch {
    throw new CliError(`${join(dir, ".bazaar", "site.json")} isn't JSON`, 2);
  }
}

/**
 * Every file under `dir` but hidden ones (`.git`, `.env`, `.bazaar`), except
 * `.well-known`. HTML with `fillAppId`
 */
async function siteFiles(
  dir: string,
  appId: string,
): Promise<{ path: string; data: Buffer; size: number; sha256: string }[]> {
  const entries = await readdir(dir, { recursive: true, withFileTypes: true });
  const files = [];
  for (const e of entries) {
    if (!e.isFile()) continue;
    const file = join(e.parentPath, e.name);
    const path = relative(dir, file).split(sep).join("/");
    const hidden = path
      .split("/")
      .some((s) => s.startsWith(".") && s !== ".well-known");
    if (hidden) continue;
    let data = await readFile(file);
    if (/\.html?$/i.test(path)) {
      data = Buffer.from(fillAppId(data.toString("utf8"), appId));
    }
    const sha256 = createHash("sha256").update(data).digest("hex");
    files.push({ path, data, size: data.length, sha256 });
  }
  return files.sort((a, b) => a.path.localeCompare(b.path));
}

/** Runs `argv` (no `bzr`); returns the exit code */
export async function runCli(
  argv: string[],
  print: Print = (l) => console.log(l),
  printError: Print = (l) => console.error(l),
): Promise<number> {
  try {
    return await run(argv, print);
  } catch (e) {
    if (e instanceof CliError) {
      printError(`bzr: ${e.message}`);
      return e.code;
    }
    if (e instanceof TypeError && "code" in e) {
      // parseArgs: unknown option, missing value
      printError(`bzr: ${e.message}\n\n${usage}`);
      return 2;
    }
    throw e;
  }
}

async function run(argv: string[], print: Print): Promise<number> {
  const { values: o, positionals } = parseArgs({
    args: argv,
    allowPositionals: true,
    options: {
      server: { type: "string" },
      json: { type: "boolean" },
      help: { type: "boolean", short: "h" },
      "no-browser": { type: "boolean" },
      name: { type: "string" },
      slug: { type: "string" },
      url: { type: "string" },
      org: { type: "string" },
      "redirect-uri": { type: "string", multiple: true },
      "add-redirect-uri": { type: "string", multiple: true },
      "remove-redirect-uri": { type: "string", multiple: true },
      yes: { type: "boolean" },
      dev: { type: "boolean" },
      spa: { type: "boolean" },
      preview: { type: "boolean" },
      immutable: { type: "string", multiple: true },
    },
    allowNegative: true,
  });
  const [command, sub, id, arg] = positionals;
  if (o.help === true || command === "help" || command == null) {
    print(usage);
    return 0;
  }
  const json = o.json === true || !process.stdout.isTTY;
  const out = (value: unknown, human: () => void) => {
    if (json) print(JSON.stringify(value, null, 2));
    else human();
  };
  if (o.server != null && command !== "login" && command !== "mcp") {
    throw new CliError("--server is for bzr login and bzr mcp", 2);
  }

  switch (command) {
    case "login": {
      const server = await login(serverUrl(o.server), {
        browser: o["no-browser"] !== true,
        print: (l) => console.error(l),
      });
      const me = await api<{ name?: string; handle?: string }>("GET", "/users");
      print(`Logged in to ${server} as ${me.name ?? ""} (@${me.handle ?? ""})`);
      return 0;
    }
    case "logout": {
      const server = await logout();
      print(server == null ? "Not logged in" : `Logged out of ${server}`);
      return 0;
    }
    case "whoami": {
      const [me, orgs] = await Promise.all([
        api<{ id: string; name?: string; handle?: string }>("GET", "/users"),
        api<{ id: string; name?: string }[]>("GET", "/organizations"),
      ]);
      const server = await loggedIn();
      out({ server, ...me, orgs }, () => {
        print(`${me.name ?? ""} (@${me.handle ?? ""})  ${me.id}  on ${server}`);
        for (const org of orgs) print(`  org ${org.name ?? ""}  ${org.id}`);
      });
      return 0;
    }
    case "apps":
      return apps(sub, id, arg, o, out, print);
    case "mcp":
      // Serves until the MCP client closes stdin
      await runMcp({ dev: o.dev === true, server: o.server });
      return 0;
    default:
      throw new CliError(`Unknown command: ${command}\n\n${usage}`, 2);
  }
}

async function apps(
  sub: string | undefined,
  id: string | undefined,
  arg: string | undefined,
  o: {
    name?: string;
    slug?: string;
    url?: string;
    org?: string;
    "redirect-uri"?: string[];
    "add-redirect-uri"?: string[];
    "remove-redirect-uri"?: string[];
    yes?: boolean;
    spa?: boolean;
    preview?: boolean;
    immutable?: string[];
  },
  out: (value: unknown, human: () => void) => void,
  print: Print,
): Promise<number> {
  const needId = () => {
    if (id == null) throw new CliError(`bzr apps ${sub} <id>`, 2);
    return encodeURIComponent(id);
  };
  switch (sub) {
    case "list": {
      const list = await api<App[]>("GET", "/apps");
      out(list, () => {
        if (list.length === 0) print("No apps yet. Make one: bzr apps create");
        else
          table(
            [["ID", "NAME", "URL"], ...list.map((a) => [a.id, a.name, a.url])],
            print,
          );
      });
      return 0;
    }
    case "get": {
      const app = await api<ShownApp>("GET", `/apps/${needId()}`);
      out(app, () => showApp(app, print));
      return 0;
    }
    case "create": {
      if (o.name == null) {
        throw new CliError(
          "bzr apps create --name <name> [--url <app url>]",
          2,
        );
      }
      // The server defaults the url to the site's address, redirect URIs to the url
      const app = await api<ShownApp>("POST", "/apps", {
        name: o.name,
        ...(o.url != null && { url: o.url }),
        ...(o["redirect-uri"] != null && { redirectUris: o["redirect-uri"] }),
        ...(o.org != null && { orgId: o.org }),
      });
      out(app, () => showApp(app, print));
      return 0;
    }
    case "update": {
      const path = `/apps/${needId()}`;
      if (
        o.name == null &&
        o.url == null &&
        o["add-redirect-uri"] == null &&
        o["remove-redirect-uri"] == null &&
        o.slug == null &&
        o.spa === undefined
      ) {
        throw new CliError(
          "Nothing to change: give --name, --url, --add-redirect-uri, --remove-redirect-uri, --slug or --spa",
          2,
        );
      }
      let redirectUris: string[] | undefined;
      if (o["add-redirect-uri"] != null || o["remove-redirect-uri"] != null) {
        const cur = await api<ShownApp>("GET", path);
        const remove = new Set(o["remove-redirect-uri"] ?? []);
        redirectUris = [
          ...new Set([
            ...cur.redirectUris.filter((u) => !remove.has(u)),
            ...(o["add-redirect-uri"] ?? []),
          ]),
        ];
      }
      // PUT keeps what it isn't sent
      const app = await api<ShownApp>("PUT", path, {
        ...(o.name != null && { name: o.name }),
        ...(o.url != null && { url: o.url }),
        ...(redirectUris != null && { redirectUris }),
        ...(o.slug != null && { slug: o.slug }),
        ...(o.spa !== undefined && { spa: o.spa }),
      });
      out(app, () => showApp(app, print));
      return 0;
    }
    case "delete": {
      const path = `/apps/${needId()}`;
      if (o.yes !== true) {
        const app = await api<App>("GET", path);
        throw new CliError(
          `Deleting ${app.name} can't be undone. Add --yes to delete it.`,
          2,
        );
      }
      await api("DELETE", path);
      out({ id, deleted: true }, () => print(`Deleted ${id}`));
      return 0;
    }
    case "unpublish": {
      const path = `/apps/${needId()}/deploys`;
      if (o.yes !== true) {
        throw new CliError(
          "Unpublishing deletes every deploy; the slug stays. Add --yes to unpublish.",
          2,
        );
      }
      const app = await api<ShownApp>("DELETE", path);
      out(app, () => print(`Unpublished ${app.siteUrl ?? id}`));
      return 0;
    }
    case "deploy": {
      const appPath = `/apps/${needId()}`;
      if (arg == null) {
        throw new CliError("bzr apps deploy <id> <dir>", 2);
      }
      const files = await siteFiles(arg, needId());
      if (files.length === 0) throw new CliError(`No files in ${arg}`, 2);
      const immutable = o.immutable ?? (await siteSettings(arg)).immutable;
      const deploy = await api<{ id: string; previewUrl?: string }>(
        "POST",
        `${appPath}/deploys`,
        {
          files: files.map(({ path, size, sha256 }) => ({
            path,
            size,
            sha256,
          })),
          ...(immutable != null && immutable.length > 0 ? { immutable } : {}),
        },
      );
      const base = `${appPath}/deploys/${deploy.id}`;
      // A few uploads at once
      const queue = [...files];
      await Promise.all(
        Array.from({ length: 4 }, async () => {
          for (let f = queue.shift(); f != null; f = queue.shift()) {
            const route = f.path.split("/").map(encodeURIComponent).join("/");
            await api("PUT", `${base}/files/${route}`, f.data);
          }
        }),
      );
      if (o.preview === true) {
        out(deploy, () =>
          print(
            `Uploaded ${files.length} files (${deploy.id})${deploy.previewUrl != null ? `: preview at ${deploy.previewUrl}` : ""}\n` +
              `Serve it: bzr apps rollback ${needId()} ${deploy.id}`,
          ),
        );
        return 0;
      }
      const done = await api<{ id: string; url?: string }>(
        "POST",
        `${base}/activate`,
      );
      out(done, () =>
        print(
          `Deployed ${files.length} files (${deploy.id})${done.url != null ? ` to ${done.url}` : ""}`,
        ),
      );
      return 0;
    }
    case "rollback": {
      if (arg == null) {
        throw new CliError("bzr apps rollback <id> <deploy id>", 2);
      }
      const done = await api<{ id: string; url?: string }>(
        "POST",
        `/apps/${needId()}/deploys/${encodeURIComponent(arg)}/activate`,
      );
      out(done, () =>
        print(`Serving ${done.id}${done.url != null ? ` at ${done.url}` : ""}`),
      );
      return 0;
    }
    default:
      throw new CliError(
        "bzr apps list|get|create|update|delete|deploy|rollback|unpublish",
        2,
      );
  }
}

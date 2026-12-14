/**
 * The CLI's login to a Bazaar server: OAuth 2.1 with the dashboard's consent
 * page (loopback redirect + PKCE, RFC 8252), tokens kept per server URL in a
 * file only the user can read, refreshed when they run out. The server that
 * answers the consent (RFC 9207 `iss`) may be another than the one asked,
 * e.g. where the account lives: the CLI then talks to that one.
 */
import { createHash, randomBytes } from "node:crypto";
import { spawn } from "node:child_process";
import { createServer } from "node:http";
import {
  chmod,
  mkdir,
  readFile,
  rename,
  rm,
  writeFile,
} from "node:fs/promises";
import { homedir } from "node:os";
import { join } from "node:path";

export const CLIENT_ID = "bzr-cli";
const SCOPE = "apps:read apps:write";
const LOGIN_TIMEOUT_MS = 5 * 60_000;

/** A failure the user can act on: printed without a stack, exit `code` */
export class CliError extends Error {
  code: number;
  constructor(message: string, code = 1) {
    super(message);
    this.code = code;
  }
}

export interface Tokens {
  /** The server that issued them, which the CLI calls */
  issuer: string;
  accessToken: string;
  refreshToken: string;
  /** ms since epoch */
  expiresAt: number;
}

interface Metadata {
  issuer: string;
  authorization_endpoint: string;
  token_endpoint: string;
  revocation_endpoint: string;
}

function configDir(): string {
  return join(
    process.env.XDG_CONFIG_HOME != null && process.env.XDG_CONFIG_HOME !== ""
      ? process.env.XDG_CONFIG_HOME
      : join(homedir(), ".config"),
    "bazaar",
  );
}
const credentialsFile = () => join(configDir(), "credentials.json");

async function readAll(): Promise<Record<string, Tokens>> {
  try {
    return JSON.parse(await readFile(credentialsFile(), "utf8"));
  } catch {
    return {};
  }
}

async function writeAll(all: Record<string, Tokens>): Promise<void> {
  const dir = configDir();
  await mkdir(dir, { recursive: true, mode: 0o700 });
  await chmod(dir, 0o700);
  const tmp = join(dir, `.credentials.${randomBytes(6).toString("hex")}`);
  await writeFile(tmp, JSON.stringify(all, null, 2), { mode: 0o600 });
  await rename(tmp, credentialsFile());
}

async function save(server: string, tokens: Tokens | undefined) {
  const all = await readAll();
  if (tokens == null) delete all[server];
  else all[server] = tokens;
  if (Object.keys(all).length === 0) {
    await rm(credentialsFile(), { force: true });
  } else {
    await writeAll(all);
  }
}

/** The server: `--server`, else BAZAAR_URL, else the only one logged in to */
export async function serverUrl(flag: string | undefined): Promise<string> {
  const given = flag ?? process.env.BAZAAR_URL;
  if (given != null && given !== "") {
    let url: URL;
    try {
      url = new URL(given);
    } catch {
      throw new CliError(`Not a URL: ${given}`, 2);
    }
    return url.origin;
  }
  const known = Object.keys(await readAll());
  if (known.length === 1) return known[0]!;
  throw new CliError(
    known.length === 0
      ? "Which Bazaar? Pass --server <url> or set BAZAAR_URL."
      : `Logged in to several: ${known.join(", ")}. Pass --server <url>.`,
    2,
  );
}

async function metadata(server: string): Promise<Metadata> {
  let res: Response;
  try {
    res = await fetch(`${server}/.well-known/oauth-authorization-server`);
  } catch (e) {
    throw new CliError(`Can't reach ${server}: ${(e as Error).message}`);
  }
  if (!res.ok) {
    throw new CliError(`${server} doesn't look like Bazaar (${res.status})`);
  }
  return (await res.json()) as Metadata;
}

async function tokenRequest(
  meta: Metadata,
  form: Record<string, string>,
): Promise<Tokens> {
  const issuer = meta.issuer.replace(/\/+$/, "");
  const res = await fetch(meta.token_endpoint, {
    method: "POST",
    headers: { "Content-Type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams({ client_id: CLIENT_ID, ...form }),
  });
  const body = (await res.json().catch(() => ({}))) as Record<string, unknown>;
  if (!res.ok || typeof body.access_token !== "string") {
    throw new CliError(
      `Login failed: ${String(body.error_description ?? body.error ?? res.status)}`,
      4,
    );
  }
  return {
    issuer,
    accessToken: body.access_token,
    refreshToken: body.refresh_token as string,
    expiresAt: Date.now() + Number(body.expires_in) * 1000,
  };
}

function openBrowser(url: string): void {
  const [cmd, args] =
    process.platform === "darwin"
      ? ["open", [url]]
      : process.platform === "win32"
        ? ["cmd", ["/c", "start", "", url]]
        : ["xdg-open", [url]];
  try {
    const child = spawn(cmd, args, { stdio: "ignore", detached: true });
    child.on("error", () => {});
    child.unref();
  } catch {
    // The URL is printed too
  }
}

/** Waits for the browser to come back to the loopback redirect with a code */
function receiveCode(state: string): Promise<{
  redirectUri: string;
  code: Promise<{ code: string; iss: string | null }>;
}> {
  return new Promise((ready, fail) => {
    let answer!: (got: { code: string; iss: string | null }) => void;
    let refuse!: (e: Error) => void;
    const code = new Promise<{ code: string; iss: string | null }>((a, r) => {
      answer = a;
      refuse = r;
    });
    const server = createServer((req, res) => {
      const url = new URL(req.url ?? "/", "http://127.0.0.1");
      if (url.pathname !== "/callback") {
        res.writeHead(404).end();
        return;
      }
      const page = (text: string) => {
        res.writeHead(200, { "Content-Type": "text/html; charset=utf-8" });
        res.end(
          `<!doctype html><title>Bazaar CLI</title><p style="font:16px system-ui;margin:3em">${text}</p>`,
        );
      };
      if (url.searchParams.get("state") !== state) {
        page("This login doesn't match the CLI's. Run bzr login again.");
        return;
      }
      const error = url.searchParams.get("error");
      const got = url.searchParams.get("code");
      if (error != null || got == null) {
        page("Not connected. You can close this tab.");
        refuse(new CliError(`Login refused (${error ?? "no code"})`, 4));
      } else {
        page("Connected. You can close this tab and go back to the terminal.");
        answer({ code: got, iss: url.searchParams.get("iss") });
      }
      done();
    });
    const timer = setTimeout(() => {
      refuse(new CliError("Login timed out. Run bzr login again.", 4));
      done();
    }, LOGIN_TIMEOUT_MS);
    function done() {
      clearTimeout(timer);
      server.close();
      server.closeAllConnections();
    }
    server.on("error", fail);
    server.listen(0, "127.0.0.1", () => {
      const port = (server.address() as { port: number }).port;
      ready({ redirectUri: `http://127.0.0.1:${port}/callback`, code });
    });
  });
}

/** Log in through the browser; prints the URL in case it doesn't open */
export async function login(
  server: string,
  opts: { browser: boolean; print: (line: string) => void },
): Promise<void> {
  const meta = await metadata(server);
  const state = randomBytes(16).toString("base64url");
  const verifier = randomBytes(32).toString("base64url");
  const challenge = createHash("sha256").update(verifier).digest("base64url");
  const { redirectUri, code } = await receiveCode(state);
  const url = new URL(meta.authorization_endpoint);
  for (const [k, v] of Object.entries({
    client_id: CLIENT_ID,
    redirect_uri: redirectUri,
    response_type: "code",
    scope: SCOPE,
    state,
    code_challenge: challenge,
    code_challenge_method: "S256",
    resource: meta.issuer,
  })) {
    url.searchParams.set(k, v);
  }
  opts.print(`Open this page to connect the CLI to your account:\n${url.href}`);
  if (opts.browser) openBrowser(url.href);
  const got = await code;
  // Swap the code where it was issued (the state proves it's our login)
  let issuer = meta;
  if (got.iss != null && got.iss !== meta.issuer) {
    issuer = await metadata(got.iss);
    if (issuer.issuer !== got.iss) {
      throw new CliError(`Login answered by an unknown server: ${got.iss}`, 4);
    }
  }
  const tokens = await tokenRequest(issuer, {
    grant_type: "authorization_code",
    code: got.code,
    redirect_uri: redirectUri,
    code_verifier: verifier,
  });
  await save(server, tokens);
}

/** Ends the grant on the server and forgets the tokens */
export async function logout(server: string): Promise<boolean> {
  const tokens = (await readAll())[server];
  if (tokens == null) return false;
  try {
    const meta = await metadata(tokens.issuer);
    await fetch(meta.revocation_endpoint, {
      method: "POST",
      headers: { "Content-Type": "application/x-www-form-urlencoded" },
      body: new URLSearchParams({
        client_id: CLIENT_ID,
        token: tokens.refreshToken,
      }),
    });
  } finally {
    await save(server, undefined);
  }
  return true;
}

const notLoggedIn = (server: string) =>
  new CliError(
    `Not logged in to ${server}. Run: bzr login --server ${server}`,
    4,
  );

async function refresh(server: string, tokens: Tokens): Promise<Tokens> {
  try {
    const next = await tokenRequest(await metadata(tokens.issuer), {
      grant_type: "refresh_token",
      refresh_token: tokens.refreshToken,
    });
    await save(server, next);
    return next;
  } catch (e) {
    if (e instanceof CliError && e.code === 4) {
      await save(server, undefined);
      throw notLoggedIn(server);
    }
    throw e;
  }
}

/** A REST call to `/api/v1`, as the logged-in user */
export async function api<T>(
  server: string,
  method: string,
  path: string,
  body?: unknown,
): Promise<T> {
  let tokens = (await readAll())[server];
  if (tokens == null) throw notLoggedIn(server);
  if (tokens.expiresAt - 30_000 < Date.now()) {
    tokens = await refresh(server, tokens);
  }
  const call = (t: Tokens) =>
    fetch(`${t.issuer}/api/v1${path}`, {
      method,
      headers: {
        Authorization: `Bearer ${t.accessToken}`,
        ...(body !== undefined && { "Content-Type": "application/json" }),
      },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
  let res = await call(tokens);
  if (res.status === 401) res = await call(await refresh(server, tokens));
  const text = await res.text();
  let parsed: unknown;
  try {
    parsed = text === "" ? undefined : JSON.parse(text);
  } catch {
    parsed = text;
  }
  if (!res.ok) {
    const message =
      (parsed as { message?: string } | undefined)?.message ?? text;
    throw new CliError(`${res.status}: ${message || res.statusText}`);
  }
  return parsed as T;
}

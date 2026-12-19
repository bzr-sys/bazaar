// Starts a local Bazaar mock for one eval run: the workspace CLI's own (`bzr _mcp-mock`, the one
// `bzr mcp --dev` uses). It exits when its stdin pipe closes, and this process holds the other end,
// so a runner killed in any way (even SIGKILL) can't leave a mock running. It listens on 127.0.0.1
// only.
import { spawn } from "node:child_process";
import { createHash, randomBytes } from "node:crypto";
import { mkdtemp, rm } from "node:fs/promises";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { openSync, closeSync, existsSync } from "node:fs";

function freePort() {
  return new Promise((resolve, reject) => {
    const s = createServer();
    s.once("error", reject);
    s.listen(0, "127.0.0.1", () => {
      const { port } = s.address();
      s.close(() => resolve(port));
    });
  });
}

/** Returns { url, devLogin({email, handle, name}), toolLogin(token), close() }. logFile receives the mock's output. */
export async function startMock({ bzr, logFile }) {
  if (!existsSync(bzr)) throw new Error(`${bzr} is missing (run pnpm build at the repo root)`);
  const port = await freePort();
  const url = `http://127.0.0.1:${port}`;
  const cwd = await mkdtemp(join(tmpdir(), "bazaar-eval-mock-"));
  const fd = openSync(logFile, "a");
  // stdin: a pipe never written to; the launcher (and the mock with it) exits when it closes.
  const child = spawn(process.execPath, [bzr, "_mcp-mock", "-p", String(port)], { cwd, stdio: ["pipe", fd, fd] });
  closeSync(fd);
  let exited = false;
  child.once("exit", () => (exited = true));

  const close = async () => {
    if (!exited) {
      const done = new Promise((r) => child.once("exit", r));
      child.kill("SIGTERM");
      await Promise.race([done, new Promise((r) => setTimeout(r, 3000))]);
      if (!exited) child.kill("SIGKILL");
    }
    await rm(cwd, { recursive: true, force: true });
  };

  const deadline = Date.now() + 60_000;
  for (;;) {
    if (exited) {
      await close();
      throw new Error(`mock bazaar exited during startup (see ${logFile})`);
    }
    try {
      await fetch(`${url}/api/v1/apps`);
      break;
    } catch {
      if (Date.now() > deadline) {
        await close();
        throw new Error("mock bazaar did not start in time");
      }
      await new Promise((r) => setTimeout(r, 250));
    }
  }

  return {
    url,
    close,
    /** POST /api/v1/auth/dev-login; handle must be at least 4 characters. */
    async devLogin({ email, handle, name }) {
      const res = await fetch(`${url}/api/v1/auth/dev-login`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ email, handle, name }),
      });
      if (!res.ok) throw new Error(`dev-login failed: ${res.status} ${await res.text()}`);
      return res.json(); // { token, user: { id, name, ... } }
    },
    /**
     * What `bzr mcp`'s bazaar_connect leaves behind, without the browser: the consent page's
     * Allow (POST /api/v1/tools/authorize) as the dashboard user, then the code swapped for tokens.
     * Returns the CLI's credentials.json.
     */
    async toolLogin(dashboardToken) {
      const meta = await (await fetch(`${url}/.well-known/oauth-authorization-server`)).json();
      const redirect = "http://127.0.0.1:9/callback";
      const verifier = randomBytes(32).toString("base64url");
      const scope = "apps:read apps:write data:write";
      const allow = await fetch(`${url}/api/v1/tools/authorize`, {
        method: "POST",
        headers: { "content-type": "application/json", authorization: `Bearer ${dashboardToken}` },
        body: JSON.stringify({
          client_id: "bzr-cli",
          redirect_uri: redirect,
          response_type: "code",
          scope,
          state: "eval",
          code_challenge: createHash("sha256").update(verifier).digest("base64url"),
          code_challenge_method: "S256",
          resource: meta.issuer,
        }),
      });
      if (!allow.ok) throw new Error(`tools/authorize failed: ${allow.status} ${await allow.text()}`);
      const code = new URL((await allow.json()).redirectURL).searchParams.get("code");
      const res = await fetch(meta.token_endpoint, {
        method: "POST",
        body: new URLSearchParams({ client_id: "bzr-cli", grant_type: "authorization_code", code, redirect_uri: redirect, code_verifier: verifier }),
      });
      if (!res.ok) throw new Error(`token request failed: ${res.status} ${await res.text()}`);
      const t = await res.json();
      return { issuer: meta.issuer, accessToken: t.access_token, refreshToken: t.refresh_token, expiresAt: Date.now() + t.expires_in * 1000, scope: t.scope };
    },
  };
}

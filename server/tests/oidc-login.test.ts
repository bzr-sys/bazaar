import request from "supertest";
import express from "express";
import type { AddressInfo } from "node:net";
import type { Server } from "node:http";
import { createHash, generateKeyPairSync, type KeyObject } from "node:crypto";
import jwt from "jsonwebtoken";

import { server } from "../server.ts";
import { getMockDbFactory } from "../db/factory/mock.ts";
import { openTestDbs, type TestDbs } from "./helpers/context.ts";
import { envType } from "../utils/names.ts";
import { mockWatchdog } from "../utils/watchdog.ts";
import { mockEmail } from "../email/mock.ts";
import { migrateBazaar } from "../db/lifecycle/migrate.ts";
import { fileUrlSecret } from "./helpers/test-keys.ts";
import { localAccountByEmail } from "../utils/users.ts";
import {
  staleLoginMessage,
  unverifiedEmailMessage,
} from "../controllers/workos-auth.ts";
import { loginFailedMessage } from "../controllers/oidc-auth.ts";
import type { ServerConfig } from "../types/config.ts";

const clientId = "dashboard";
// Form-encoded in Basic credentials: `!` and the space differ from a URI's
const clientSecret = "provider secret!";
const kid = "key-1";
const rsa = () => generateKeyPairSync("rsa", { modulusLength: 2048 });
const providerKey = rsa();

/** What the provider's token endpoint answers for a code */
interface Grant {
  challenge: string;
  claims: Record<string, unknown>;
  /** Signs the ID token instead of the provider's key */
  key?: KeyObject;
  /** The ID token names no key */
  noKid?: boolean;
}

/** An OpenID provider: discovery, keys, and a token endpoint with PKCE */
function provider(opts: { secretInForm?: boolean } = {}) {
  const grants = new Map<string, Grant>();
  const app = express();
  let iss = "";
  app.get("/.well-known/openid-configuration", (_req, res) => {
    res.json({
      issuer: iss,
      authorization_endpoint: `${iss}/authorize`,
      token_endpoint: `${iss}/token`,
      jwks_uri: `${iss}/jwks`,
      end_session_endpoint: `${iss}/logout`,
      ...(opts.secretInForm === true && {
        token_endpoint_auth_methods_supported: ["client_secret_post"],
      }),
    });
  });
  app.get("/jwks", (_req, res) => {
    res.json({
      keys: [{ ...providerKey.publicKey.export({ format: "jwk" }), kid }],
    });
  });
  app.post("/token", express.urlencoded({ extended: false }), (req, res) => {
    // RFC 6749 2.3.1: client ID and secret form-encoded, then Basic
    const basic = `Basic ${Buffer.from(`${clientId}:provider+secret%21`).toString("base64")}`;
    const client =
      opts.secretInForm === true
        ? req.body.client_id === clientId &&
          req.body.client_secret === clientSecret &&
          req.headers.authorization == null
        : req.headers.authorization === basic;
    if (!client) {
      res.status(401).json({ error: "invalid_client" });
      return;
    }
    const grant = grants.get(req.body.code as string);
    const verifier = req.body.code_verifier as string;
    if (
      grant == null ||
      createHash("sha256").update(verifier).digest("base64url") !==
        grant.challenge
    ) {
      res.status(400).json({ error: "invalid_grant" });
      return;
    }
    grants.delete(req.body.code as string);
    res.json({
      access_token: "at",
      token_type: "Bearer",
      id_token: jwt.sign(
        { iss, aud: clientId, ...grant.claims },
        grant.key ?? providerKey.privateKey,
        {
          algorithm: "RS256",
          expiresIn: 300,
          ...(grant.noKid !== true && { keyid: kid }),
        },
      ),
    });
  });
  return {
    grants,
    async listen() {
      const s: Server = app.listen(0);
      await new Promise((r) => s.once("listening", r));
      iss = `http://localhost:${(s.address() as AddressInfo).port}`;
      return { iss, close: () => s.close() };
    },
  };
}

const factory = getMockDbFactory();
let dbs: TestDbs;
let op: ReturnType<typeof provider>;
let opUrl: { iss: string; close: () => void };

function config(secret = clientSecret): ServerConfig {
  return {
    env: envType.test,
    stores: dbs.stores,
    appData: dbs.appData,
    watchdog: mockWatchdog(),
    email: mockEmail,
    fileUrlSecret,
    frontendDir: "./",
    oidc: {
      issuer: opUrl.iss,
      clientId,
      clientSecret: secret,
      redirectUri: "http://localhost/auth/callback",
    },
  } as unknown as ServerConfig;
}

const email = "oidc-user@example.com";

/**
 * A login as the dashboard runs it: start, the provider grants a code for
 * this login (as its authorize page would), the callback
 */
async function login(
  a: ReturnType<typeof server>,
  grant: Partial<Grant> & { claims?: Record<string, unknown> } = {},
  callback: (b: { state: string; nonce: string }) => object = (b) => b,
) {
  const start = await request(a).get("/api/v1/auth/oidc");
  expect(start.status).toBe(200);
  const url = new URL(start.body.url as string);
  const q = url.searchParams;
  expect(url.origin + url.pathname).toBe(`${opUrl.iss}/authorize`);
  const code = `code-${Math.random()}`;
  op.grants.set(code, {
    challenge: q.get("code_challenge")!,
    claims: {
      sub: "op-user-1",
      nonce: q.get("nonce"),
      email,
      email_verified: true,
      name: "Oidc User",
      ...grant.claims,
    },
    key: grant.key,
    noKid: grant.noKid,
  });
  return request(a)
    .post("/api/v1/auth/callback")
    .send({
      code,
      ...callback({ state: q.get("state")!, nonce: start.body.nonce }),
    });
}

describe("OIDC login", () => {
  beforeAll(async () => {
    op = provider();
    opUrl = await op.listen();
  });
  afterAll(() => opUrl.close());

  beforeEach(async () => {
    dbs = await openTestDbs(factory, factory);
    await migrateBazaar(dbs.bazaar);
  });
  afterEach(async () => {
    await dbs.reset();
  });

  it("tells the dashboard to log in through the provider", async () => {
    const res = await request(server(config())).get("/api/v1/auth/config");
    expect(res.body).toEqual({ method: "oidc" });
  });

  it("asks the provider with PKCE: the nonce's hash is state, nonce and challenge", async () => {
    const res = await request(server(config())).get("/api/v1/auth/oidc");
    const q = new URL(res.body.url as string).searchParams;
    const hash = createHash("sha256")
      .update(res.body.nonce as string)
      .digest("base64url");
    expect(Object.fromEntries(q)).toMatchObject({
      response_type: "code",
      client_id: clientId,
      redirect_uri: "http://localhost/auth/callback",
      scope: "openid email profile",
      state: hash,
      nonce: hash,
      code_challenge: hash,
      code_challenge_method: "S256",
    });
  });

  it("signs up a new user by their verified email", async () => {
    const res = await login(server(config()));
    expect(res.status).toBe(200);
    expect(res.body).toMatchObject({ needsOnboarding: true });
    expect(typeof res.body.token).toBe("string");
    const user = await localAccountByEmail(dbs.stores, email);
    expect(user.success && user.value).toMatchObject({
      email,
      name: "Oidc User",
      authProvider: "oidc",
    });
    // Logout ends the provider's session too
    const logout = new URL(res.body.logoutUrl as string);
    expect(logout.origin + logout.pathname).toBe(`${opUrl.iss}/logout`);
    expect(logout.searchParams.get("post_logout_redirect_uri")).toBe(
      "http://localhost/",
    );
    expect(logout.searchParams.get("id_token_hint")).not.toBeNull();
  });

  it("logs in the user who has that email", async () => {
    const a = server(config());
    const dev = await request(a)
      .post("/api/v1/auth/dev-login")
      .send({ email, handle: "oidcuser", name: "Oidc User" });
    expect(dev.status).toBe(200);
    const res = await login(a);
    expect(res.status).toBe(200);
    expect(res.body.needsOnboarding).toBe(false);
    const me = await request(a)
      .get("/api/v1/users")
      .set("Authorization", `Bearer ${res.body.token}`);
    expect(me.body.data ?? me.body).toMatchObject({ handle: "oidcuser" });
  });

  it("refuses a login started in another browser", async () => {
    const res = await login(server(config()), {}, ({ state }) => ({
      state,
      nonce: "another-browser's-nonce-".padEnd(43, "x"),
    }));
    expect(res.status).toBe(400);
    expect(res.body.message).toBe(staleLoginMessage);
  });

  it("refuses an email the provider hasn't verified", async () => {
    const res = await login(server(config()), {
      claims: { email_verified: false },
    });
    expect(res.status).toBe(403);
    expect(res.body.message).toBe(unverifiedEmailMessage);
  });

  // Each: an ID token the provider wouldn't give for this login
  for (const [what, grant] of [
    [
      "signed by another key under the provider's key ID",
      { key: rsa().privateKey },
    ],
    ["for another client", { claims: { aud: "another-client" } }],
    ["of another issuer", { claims: { iss: "https://op.example" } }],
    ["of another login", { claims: { nonce: "another-login" } }],
    ["expired", { claims: { exp: Math.floor(Date.now() / 1000) - 60 } }],
  ] as const) {
    it(`refuses an ID token ${what}`, async () => {
      const res = await login(server(config()), grant);
      expect(res.status).toBe(401);
      expect(res.body.message).toBe(loginFailedMessage);
      const user = await localAccountByEmail(dbs.stores, email);
      expect(user.success && user.value).toBeNull();
    });
  }

  it("takes an email_verified sent as a string, and an ID token naming no key of the provider's one", async () => {
    const res = await login(server(config()), {
      claims: { email_verified: "true" },
      noKid: true,
    });
    expect(res.status).toBe(200);
  });

  it("sends the secret in the form to a provider that takes it only there", async () => {
    const formOp = provider({ secretInForm: true });
    const formUrl = await formOp.listen();
    const [op0, url0] = [op, opUrl];
    [op, opUrl] = [formOp, formUrl];
    try {
      expect((await login(server(config()))).status).toBe(200);
    } finally {
      [op, opUrl] = [op0, url0];
      formUrl.close();
    }
  });

  it("refuses when the provider refuses this server's client", async () => {
    const res = await login(server(config("wrong-secret")));
    expect(res.status).toBe(401);
    expect(res.body.message).toBe(loginFailedMessage);
  });
});

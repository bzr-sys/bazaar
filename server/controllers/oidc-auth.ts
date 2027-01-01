/**
 * Dashboard login through any OpenID Connect provider (`OIDC_*` env):
 * authorization code with PKCE, the ID token checked with the provider's
 * published keys. Like the WorkOS login, stateless: the browser keeps a
 * nonce; the authorization URL carries its hash as `state` (and the ID
 * token's `nonce`), and the nonce itself is the PKCE verifier.
 */
import type { Request, Response, ServerConfig } from "../types/index.ts";
import type { KeyObject } from "node:crypto";
import type { Result } from "../types/result.ts";

import { createPublicKey, randomBytes } from "node:crypto";
import debug from "debug";
import jwt from "jsonwebtoken";

import { err, ok } from "../types/result.ts";
import { debugPrefix } from "../utils/names.ts";
import { safeTry, safeTrySync } from "../utils/safe-try.ts";
import {
  callbackLogin,
  emailLogin,
  loginState,
  unverifiedEmailMessage,
} from "./workos-auth.ts";

const debugAuth = debug(debugPrefix + "auth");

export interface OidcConfig {
  /** The provider's issuer URL: its discovery document is under it */
  issuer: string;
  clientId: string;
  /** None for a public client (PKCE alone) */
  clientSecret?: string;
  /** This dashboard's `/auth/callback` */
  redirectUri: string;
}

interface Provider {
  issuer: string;
  authorization_endpoint: string;
  token_endpoint: string;
  jwks_uri: string;
  end_session_endpoint?: string;
  token_endpoint_auth_methods_supported?: string[];
}

/** application/x-www-form-urlencoded, as Basic client credentials are */
const formEncode = (v: string) =>
  new URLSearchParams({ v }).toString().slice(2);

const FETCH_TIMEOUT_MS = 5_000;
/** An unknown `kid` asks for the keys again, but not more often than this */
const REFETCH_MS = 30_000;
const algorithms: jwt.Algorithm[] = ["RS256", "ES256", "PS256"];

export const loginFailedMessage = "Authentication failed";
export const providerUnreachableMessage =
  "The login provider can't be reached, or OIDC_ISSUER isn't its issuer";

const getJson = async (url: string, init?: RequestInit) => {
  const res = await fetch(url, {
    ...init,
    signal: AbortSignal.timeout(FETCH_TIMEOUT_MS),
  });
  const body = (await res.json()) as Record<string, unknown>;
  if (!res.ok) {
    throw new Error(`${url}: ${res.status} ${JSON.stringify(body)}`);
  }
  return body;
};

const providers = new Map<string, Promise<Provider>>();

/** The provider's discovery document, kept once fetched */
function provider(oidc: OidcConfig): Promise<Provider> {
  const issuer = oidc.issuer.replace(/\/$/, "");
  let p = providers.get(issuer);
  if (p == null) {
    p = getJson(`${issuer}/.well-known/openid-configuration`).then((doc) => {
      for (const k of [
        "authorization_endpoint",
        "token_endpoint",
        "jwks_uri",
      ]) {
        if (typeof doc[k] !== "string") {
          throw new Error(`${issuer}: discovery has no ${k}`);
        }
      }
      // The issuer the tokens name must be the one configured
      if (doc.issuer !== oidc.issuer && doc.issuer !== issuer) {
        throw new Error(
          `${issuer}: discovery names issuer ${String(doc.issuer)}`,
        );
      }
      return doc as unknown as Provider;
    });
    // A failed fetch is asked again next time
    p.catch(() => providers.delete(issuer));
    providers.set(issuer, p);
  }
  return p;
}

const keySets = new Map<string, { keys: Map<string, KeyObject>; at: number }>();

/**
 * The provider's key `kid` (none named: its only key), fetched again once
 * for a key it didn't have
 */
async function providerKey(
  jwksUri: string,
  kid: string | undefined,
): Promise<KeyObject | undefined> {
  let set = keySets.get(jwksUri);
  const has = (keys: Map<string, KeyObject>) =>
    kid == null ? keys.size === 1 : keys.has(kid);
  if (set == null || (!has(set.keys) && Date.now() - set.at > REFETCH_MS)) {
    const body = await getJson(jwksUri);
    const keys = new Map<string, KeyObject>();
    for (const jwk of Array.isArray(body.keys) ? body.keys : []) {
      const k = jwk as JsonWebKey & { kid?: unknown; use?: unknown };
      if (k.use != null && k.use !== "sig") continue;
      const [bad, key] = safeTrySync(() =>
        createPublicKey({ key: k, format: "jwk" }),
      );
      if (bad == null) keys.set(typeof k.kid === "string" ? k.kid : "", key);
    }
    set = { keys, at: Date.now() };
    keySets.set(jwksUri, set);
  }
  if (kid != null) return set.keys.get(kid);
  return set.keys.size === 1 ? [...set.keys.values()][0] : undefined;
}

/** GET /auth/oidc — the provider's authorization URL, and the nonce to keep */
export const initiateOidc = function (config: ServerConfig) {
  return async (_req: Request, res: Response) => {
    const oidc = config.oidc!;
    const [failed, p] = await safeTry(provider(oidc));
    if (failed != null) {
      debugAuth("OIDC discovery error:", failed);
      res.status(502).json({ message: providerUnreachableMessage });
      return;
    }
    const nonce = randomBytes(32).toString("base64url");
    const state = loginState(nonce);
    const url = new URL(p.authorization_endpoint);
    url.search = new URLSearchParams({
      response_type: "code",
      client_id: oidc.clientId,
      redirect_uri: oidc.redirectUri,
      scope: "openid email profile",
      state,
      nonce: state,
      code_challenge: state,
      code_challenge_method: "S256",
    }).toString();
    res.json({ url: url.href, nonce });
  };
};

/** The provider's user of a callback's code, once state and ID token check out */
export async function oidcUser(
  oidc: OidcConfig,
  body: Record<string, unknown>,
): Promise<
  Result<
    {
      email: string;
      emailVerified: boolean;
      name?: string;
      logoutUrl?: string;
    },
    { status: number; message: string }
  >
> {
  const login = callbackLogin(body);
  if (!login.success) return login;
  const { code, nonce } = login.value;
  const state = loginState(nonce);

  const [failed, checked] = await safeTry(
    (async () => {
      const p = await provider(oidc);
      const form = new URLSearchParams({
        grant_type: "authorization_code",
        code,
        redirect_uri: oidc.redirectUri,
        code_verifier: nonce,
        client_id: oidc.clientId,
      });
      const headers: Record<string, string> = {
        "content-type": "application/x-www-form-urlencoded",
      };
      if (oidc.clientSecret != null) {
        // Basic is the default (RFC 6749 2.3.1); some providers take only the form
        const methods = p.token_endpoint_auth_methods_supported;
        if (
          methods != null &&
          !methods.includes("client_secret_basic") &&
          methods.includes("client_secret_post")
        ) {
          form.set("client_secret", oidc.clientSecret);
        } else {
          const basic = `${formEncode(oidc.clientId)}:${formEncode(oidc.clientSecret)}`;
          headers.authorization = `Basic ${Buffer.from(basic).toString("base64")}`;
        }
      }
      const tokens = await getJson(p.token_endpoint, {
        method: "POST",
        headers,
        body: form,
      });
      const idToken = tokens.id_token;
      if (typeof idToken !== "string") throw new Error("No id_token");
      const header = jwt.decode(idToken, { complete: true })?.header;
      if (header == null) throw new Error("Not a JWT");
      const key = await providerKey(p.jwks_uri, header.kid);
      if (key == null)
        throw new Error(`No key ${header.kid ?? "(none named)"}`);
      const claims = jwt.verify(idToken, key, {
        algorithms,
        issuer: p.issuer,
        audience: oidc.clientId,
      }) as jwt.JwtPayload;
      if (claims.nonce !== state) throw new Error("ID token nonce mismatch");
      return { claims, idToken, p };
    })(),
  );
  if (failed != null) {
    debugAuth("OIDC callback error:", failed);
    return err({ status: 401, message: loginFailedMessage });
  }

  const { claims, idToken, p } = checked;
  // Some providers send it as a string
  const verified =
    claims.email_verified === true || claims.email_verified === "true";
  if (typeof claims.email !== "string" || !verified) {
    return err({ status: 403, message: unverifiedEmailMessage });
  }
  const name =
    typeof claims.name === "string" && claims.name !== ""
      ? claims.name
      : [claims.given_name, claims.family_name]
          .filter((n) => typeof n === "string" && n !== "")
          .join(" ") || undefined;
  let logoutUrl: string | undefined;
  if (p.end_session_endpoint != null) {
    const url = new URL(p.end_session_endpoint);
    url.searchParams.set("id_token_hint", idToken);
    url.searchParams.set("client_id", oidc.clientId);
    url.searchParams.set(
      "post_logout_redirect_uri",
      new URL("/", oidc.redirectUri).href,
    );
    logoutUrl = url.href;
  }
  // The provider's user, about themselves
  const email = claims.email;
  return ok({ email, emailVerified: true, name, logoutUrl });
}

/** POST /auth/callback with an OIDC provider */
export const oidcCallback = function (config: ServerConfig) {
  return async (req: Request, res: Response) => {
    const user = await oidcUser(
      config.oidc!,
      req.body as Record<string, unknown>,
    );
    if (!user.success) {
      res.status(user.error.status).json({ message: user.error.message });
      return;
    }
    const answer = await emailLogin(
      config,
      { ...user.value, link: { authProvider: "oidc" } },
      req.ip,
    );
    if (!answer.success) {
      res.status(answer.error.status).json({ message: answer.error.message });
      return;
    }
    res.json(answer.value);
  };
};

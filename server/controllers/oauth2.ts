import type {
  Request as ExpressRequest,
  Response as ExpressResponse,
  ServerConfig,
} from "../types/index.ts";

import { randomBytes } from "node:crypto";
import { hashSecret } from "../utils/secret-hash.ts";
import { pkcePattern, s256 } from "../tools/index.ts";
import { sessionIdleMs } from "../oauth2/model.ts";
import { envType } from "../utils/names.ts";
import { previewToSite } from "./sites.ts";
import {
  getProfileStatus,
  profileIncompleteBody,
} from "../middleware/profile-gate.ts";

export const getApp = function (config: ServerConfig) {
  const stores = config.stores;
  return async (req: ExpressRequest, res: ExpressResponse) => {
    const appId = req.params.appId!;

    const appResult = await stores.apps.getById(appId);
    if (!appResult.success) {
      return res
        .status(500)
        .send({ error: { message: appResult.error.message } });
    }
    const app = appResult.value;
    if (app) {
      return res.send({
        data: {
          id: app.id,
          name: app.name,
        },
      }); // TODO add redirect URIs?
    }
    return res.send({ error: { message: "Client does not exist." } });
  };
};

export const getAppAuthorization = function (config: ServerConfig) {
  const stores = config.stores;
  return async (req: ExpressRequest, res: ExpressResponse) => {
    const userId = req.user;
    const appId = req.params.appId!;

    const authorizationsResult = await stores.appAuths.of(userId!, {
      filter: { appId },
    });
    if (!authorizationsResult.success) {
      return res
        .status(500)
        .send({ error: { message: authorizationsResult.error.message } });
    }
    if (authorizationsResult.value.length > 0) {
      return res.send({
        data: authorizationsResult.value[0],
      });
    }

    return res.send({ error: { message: "No app authorization" } });
  };
};

/** An app's code lives this long, unexchanged */
export const APP_CODE_TTL_MS = 5 * 60_000;

/**
 * Exact match, except one trailing slash may differ:
 * `https://app.example.com` and `https://app.example.com/` are the same app.
 */
export function redirectUriMatches(registered: string[], uri: string): boolean {
  // Drops the slash ending the path, before any query or fragment
  const strip = (u: string) => u.replace(/\/?([?#].*)?$/, "$1");
  return registered.some((r) => strip(r) === strip(uri));
}

/** Refusal for a redirect URI over plain http off the machine */
export const insecureRedirectMessage = "must use https, or http on localhost";

/**
 * Codes travel only over TLS, or stay on the machine (RFC 9700 §2.6):
 * https, or http on loopback. `*.localhost` is loopback too (RFC 6761,
 * browsers never ask DNS): the dev tools give each person one.
 */
export function secureRedirect(uri: string): boolean {
  let url: URL;
  try {
    url = new URL(uri);
  } catch {
    return false;
  }
  const host = url.hostname;
  return (
    url.protocol === "https:" ||
    (url.protocol === "http:" &&
      (host === "localhost" ||
        host.endsWith(".localhost") ||
        host === "127.0.0.1" ||
        host === "[::1]"))
  );
}

const str = (v: unknown): string | undefined =>
  typeof v === "string" && v !== "" ? v : undefined;

/**
 * The consent page's (or a returning user's) code for an app, at the app's
 * redirect URI: `{ data: { authorizationCode }, redirectURL }`. Refusals as
 * `{ error: { message } }`, status 200: the page shows them.
 */
export const authorize = (config: ServerConfig) => {
  const stores = config.stores;
  return async (req: ExpressRequest, res: ExpressResponse) => {
    const userId = req.user!;
    const body = (req.body ?? {}) as Record<string, unknown>;
    const refuse = (message: string) => res.send({ error: { message } });

    const clientId = str(body.client_id);
    if (clientId == null) return refuse("Missing parameter: `client_id`");
    const found = await stores.apps.getById(clientId);
    if (!found.success) {
      return res.status(500).send({ error: { message: found.error.message } });
    }
    const app = found.value;
    if (app == null) {
      return refuse("Invalid client: client credentials are invalid");
    }
    const redirectUri = str(body.redirect_uri);
    // An app's previews take logins where its site does
    const atSite =
      redirectUri == null
        ? null
        : previewToSite(config, req, redirectUri, app.site?.slug);
    if (
      redirectUri == null ||
      !redirectUriMatches(app.redirectUris, atSite ?? redirectUri)
    ) {
      return refuse(
        "Invalid client: `redirect_uri` does not match client value" +
          `. Got ${redirectUri}, valid is ${app.redirectUris}`,
      );
    }
    // Also for URIs stored before apps had to register https
    if (!secureRedirect(redirectUri)) {
      return refuse(
        `Invalid client: \`redirect_uri\` ${insecureRedirectMessage}`,
      );
    }
    if (body.response_type !== "code") {
      return refuse(
        "Unsupported response type: `response_type` must be `code`",
      );
    }
    const challenge = str(body.code_challenge);
    if (
      body.code_challenge_method !== "S256" ||
      challenge == null ||
      !pkcePattern.test(challenge)
    ) {
      return refuse("Invalid request: PKCE with S256 is required");
    }
    const code = randomBytes(32).toString("base64url");
    const pending = {
      userIp: req.ip,
      authorizationCode: hashSecret(code),
      expiresAt: new Date(Date.now() + APP_CODE_TTL_MS),
      redirectUri,
      codeChallenge: challenge,
      codeChallengeMethod: "S256",
    };
    // One authorization per user and app: its latest code
    const auths = await stores.appAuths.of(userId, {
      filter: { appId: app.id },
    });
    if (!auths.success) {
      return res.status(500).send({ error: { message: auths.error.message } });
    }
    const existing = auths.value[0];
    const saved =
      existing != null
        ? await stores.appAuths.update({ id: existing.id, userId, ...pending })
        : await stores.appAuths.insert({ userId, appId: app.id, ...pending });
    if (!saved.success) {
      return res.status(500).send({ error: { message: saved.error.message } });
    }

    const back = new URL(redirectUri);
    back.searchParams.set("code", code);
    const state = str(body.state);
    if (state != null) back.searchParams.set("state", state);
    return res.send({
      data: { authorizationCode: code },
      redirectURL: back.href,
    });
  };
};

/**
 * Token endpoint: an `authorization_code` grant with its PKCE verifier, for
 * an app token used until it's left unused for the idle time. No refresh
 * tokens. Refusals as `{ error: { message } }`.
 */
export const token = (config: ServerConfig) => {
  const stores = config.stores;
  return async (req: ExpressRequest, res: ExpressResponse) => {
    const body = (req.body ?? {}) as Record<string, unknown>;
    const refuse = (message: string, status = 400) =>
      res.status(status).send({ error: { message } });

    if (body.grant_type === "refresh_token") {
      return refuse("App tokens aren't refreshed: log in again");
    }
    if (body.grant_type !== "authorization_code") {
      return refuse("Unsupported grant type: `grant_type` is invalid");
    }
    const code = str(body.code);
    const clientId = str(body.client_id);
    if (code == null || clientId == null) {
      return refuse("Missing parameter: `code` and `client_id` are required");
    }
    const found = await stores.appAuths.byCode(hashSecret(code));
    if (!found.success) return refuse(found.error.message, 500);
    const auth = found.value;
    if (auth == null || auth.appId !== clientId) {
      return refuse("Invalid grant: authorization code is invalid");
    }
    // Used once, whatever the answer
    const used = await stores.appAuths.update({
      id: auth.id,
      userId: auth.userId,
      userIp: null,
      authorizationCode: null,
      expiresAt: null,
      redirectUri: null,
      codeChallenge: null,
      codeChallengeMethod: null,
    });
    if (!used.success) return refuse(used.error.message, 500);
    if (
      auth.expiresAt == null ||
      new Date(auth.expiresAt).getTime() <= Date.now()
    ) {
      return refuse("Invalid grant: authorization code has expired");
    }
    if (body.redirect_uri !== auth.redirectUri) {
      return refuse("Invalid request: `redirect_uri` is invalid");
    }
    const verifier = str(body.code_verifier);
    if (verifier == null || s256(verifier) !== auth.codeChallenge) {
      return refuse("Invalid grant: code verifier is invalid");
    }
    const app = await stores.apps.getById(clientId);
    if (!app.success) return refuse(app.error.message, 500);
    if (app.value == null) {
      return refuse("Invalid client: client credentials are invalid");
    }

    // No app token for a user who has not finished onboarding, including
    // codes issued before the check
    const status = await getProfileStatus(stores, auth.userId);
    if (status instanceof Error) return refuse(status.message, 500);
    if (status === "incomplete") {
      return res.status(403).send({ error: profileIncompleteBody });
    }

    const accessToken = randomBytes(32).toString("base64url");
    const now = Date.now();
    const inserted = await stores.sessions.insert({
      userId: auth.userId,
      userIp: auth.userIp ?? undefined,
      appId: clientId,
      accessTokenHash: hashSecret(accessToken),
      accessTokenExpiresAt: new Date(
        now + sessionIdleMs(config.env === envType.prod),
      ),
      created: new Date(now),
    });
    if (!inserted.success) return refuse(inserted.error.message, 500);
    res.setHeader("Cache-Control", "no-store");
    return res.send({
      access_token: accessToken,
      token_type: "Bearer",
      // The API the app talks to with the token, when it isn't the one it asked
      ...(config.publicUrl?.() != null && { api_uri: config.publicUrl() }),
    });
  };
};

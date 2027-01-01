import type {
  Request as ExpressRequest,
  Response as ExpressResponse,
  ServerConfig,
} from "../types/index.ts";

import { randomBytes } from "node:crypto";
import { hashSecret } from "../utils/secret-hash.ts";
import { pkcePattern, s256 } from "../tools/index.ts";
import { loginByToken, sessionIdleMs } from "../oauth2/model.ts";
import {
  accessTokenType,
  appTokenScope,
  issueServerToken,
  jwtTokenType,
  noServerTokensMessage,
  serverId,
  tokenExchangeGrant,
} from "../oauth2/signed.ts";
import { envType } from "../utils/names.ts";
import { elsewhere } from "../node/node.ts";
import {
  getProfileStatus,
  profileIncompleteBody,
} from "../middleware/profile-gate.ts";
import {
  fetchPeerApp,
  loginApp,
  noSuchAppMessage,
  type LoginApp,
} from "../peer/apps.ts";
import { isPeer } from "../peer/peer.ts";
import { vouchAt } from "../peer/home.ts";

export const appsAtHomeMessage =
  "Your account is on another server: log in to apps there";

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
    // A peer's app, its server named (peer/apps.ts)
    const server = str(req.query.server);
    if (server != null) {
      const peers = await fetchPeerApp(config, server, appId, false);
      if (!peers.success) {
        return res.send({ error: { message: peers.error.message } });
      }
      return res.send({
        data: { id: appId, name: peers.value.name, server: peers.value.server },
      });
    }
    return res.send({ error: { message: noSuchAppMessage } });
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
    // A peer's user logs in to apps at their own server (peer/apps.ts)
    const me = await stores.users.account(userId);
    if (!me.success) {
      return res.status(500).send({ error: { message: me.error.message } });
    }
    if (me.value?.home != null) {
      return res.send({
        error: { message: appsAtHomeMessage, home: me.value.home },
      });
    }
    const found = await stores.apps.getById(clientId);
    if (!found.success) {
      return res.status(500).send({ error: { message: found.error.message } });
    }
    let app: LoginApp | null = found.value;
    // A peer's: as it says now
    const server = str(body.server);
    if (app == null && server != null) {
      const peers = await fetchPeerApp(config, server, clientId);
      if (!peers.success) return refuse(peers.error.message);
      app = peers.value;
    }
    if (app == null) {
      return refuse("Invalid client: client credentials are invalid");
    }
    const redirectUri = str(body.redirect_uri);
    if (
      redirectUri == null ||
      !redirectUriMatches(app.redirectUris, redirectUri)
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
    // A peer's app swaps the code here, not at its own server (RFC 9207)
    const self = config.publicUrl?.();
    if (app.server != null && self != null) {
      back.searchParams.set("iss", serverId(self));
    }
    return res.send({
      data: { authorizationCode: code },
      redirectURL: back.href,
    });
  };
};

export const audienceMessage =
  "Invalid request: `audience` must be a server's https URL";

/**
 * RFC 8693 token exchange: an app's login token (`subject_token`) for a
 * server token (oauth2/signed.ts) good only at `audience`, a server's URL,
 * for minutes. The app swaps again before it runs out: that's the refresh,
 * and the login token never leaves this server. Refusals as
 * `{ error: { message } }`.
 */
async function exchange(
  config: ServerConfig,
  body: Record<string, unknown>,
  res: ExpressResponse,
) {
  const refuse = (message: string, status = 400) =>
    res.status(status).send({ error: { message } });
  const self = config.publicUrl?.();
  if (self == null || config.serverKey == null) {
    return refuse(noServerTokensMessage);
  }
  const subject = str(body.subject_token);
  if (subject == null || body.subject_token_type !== accessTokenType) {
    return refuse(
      `Missing parameter: \`subject_token\` of type \`${accessTokenType}\``,
    );
  }
  const audience = str(body.audience);
  let url: URL | undefined;
  try {
    url = audience == null ? undefined : new URL(audience);
  } catch {
    url = undefined;
  }
  // Plain http only off production: tests and local servers
  const schemes =
    config.env === envType.prod ? ["https:"] : ["https:", "http:"];
  if (url == null || !schemes.includes(url.protocol)) {
    return refuse(audienceMessage);
  }
  const found = await loginByToken(
    config.stores.sessions,
    subject,
    sessionIdleMs(config.env === envType.prod),
  );
  if (!found.success) return refuse(found.error.message, 500);
  const login = found.value;
  if (login?.kind !== "app") {
    return refuse("Invalid grant: subject token is unknown or expired", 401);
  }
  const status = await getProfileStatus(config.stores, login.userId);
  if (status instanceof Error) return refuse(status.message, 500);
  if (status === "missing") return refuse("User does not exist", 401);
  if (status === "incomplete") {
    return res.status(403).send({ error: profileIncompleteBody });
  }
  // A peer takes it only for a user it knows to be this server's
  if (await isPeer(config, audience!)) {
    const told = await vouchAt(config, login.userId, serverId(audience!));
    if (!told.success) return refuse(told.error.message, told.error.status);
  }
  const issued = issueServerToken(config.serverKey, {
    iss: serverId(self),
    sub: login.userId,
    aud: serverId(audience!),
    app: login.appId,
    scope: appTokenScope,
    sid: login.id,
  });
  res.setHeader("Cache-Control", "no-store");
  return res.send({
    access_token: issued.token,
    issued_token_type: jwtTokenType,
    token_type: "Bearer",
    expires_in: issued.expiresIn,
  });
}

/**
 * Token endpoint: an `authorization_code` grant with its PKCE verifier, for
 * an app token used until it's left unused for the idle time. No refresh
 * tokens. Or a token exchange (`exchange`) for a server token. Refusals as `{ error: { message } }`.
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
    if (body.grant_type === tokenExchangeGrant) {
      return exchange(config, body, res);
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
    const app = await loginApp(config, clientId);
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
    // The user's own data, when a data node keeps it (node/node.ts)
    const dataAt = await config.getDataLocation({ ownerId: auth.userId });
    res.setHeader("Cache-Control", "no-store");
    return res.send({
      access_token: accessToken,
      token_type: "Bearer",
      // The API the app talks to with the token, when it isn't the one it asked
      ...(config.publicUrl?.() != null && { api_uri: config.publicUrl() }),
      ...(elsewhere(config, dataAt) && { data_uri: serverId(dataAt!) }),
      // A peer's app: its own server, for its market (peer/apps.ts)
      ...(app.value.server != null && { app_uri: app.value.server }),
    });
  };
};

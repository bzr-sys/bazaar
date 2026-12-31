/**
 * A peer's user logs in here: the dashboard sends them to their own server
 * (an OpenID provider, peer/provider.ts), which sends them back with a
 * code. This server swaps it, proving itself with its server key, for an
 * ID token signed by the peer, and logs in the user it names: here
 * `name@host` (the peer's host), with the peer as their `home` and no
 * email. As with the other logins, the browser keeps a nonce: the hash of
 * the peer's URL and it is `state` (and the ID token's `nonce`), so a
 * callback can't be for another peer than the one this browser chose.
 */
import { emailKey } from "../utils/email-key.ts";
import jwt from "jsonwebtoken";
import { randomBytes, randomUUID } from "node:crypto";
import type { Request, Response, ServerConfig } from "../types/index.ts";
import type { UserRecord } from "../types/db-records.ts";
import { err, ok, type Result } from "../types/result.ts";
import { serverId } from "../oauth2/signed.ts";
import { safeTry } from "../utils/safe-try.ts";
import {
  dashboardToken,
  handleUserLoginSideEffects,
  handleValidation,
} from "../controllers/login.ts";
import { loginState, staleLoginMessage } from "../controllers/workos-auth.ts";
import { localStores } from "../bazaar/stores.ts";
import { claimHandle, releaseHandle } from "../utils/handles.ts";
import { createRemoteUser } from "../utils/users.ts";
import { isPeer, notAPeerMessage, peerName } from "./peer.ts";

const FETCH_TIMEOUT_MS = 5_000;
const ASSERTION_TTL_S = 60;
const jwtBearer = "urn:ietf:params:oauth:client-assertion-type:jwt-bearer";

export const peerLoginFailedMessage = "Your server didn't vouch for you";
export const takenAccountMessage =
  "Another account here has this ID: your server can't log it in";

/** The state of a login at `peer` for the browser keeping `nonce` */
const peerState = (peer: string, nonce: string) =>
  loginState(`${serverId(peer)}\n${nonce}`);

/**
 * A peer's user has their ID there here too: a lowercase UUID, as every
 * user ID, so it reaches no DB or file name but its own
 */
export const userIdPattern =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;

/** A peer's `name@host`: its user's handle there, and its host */
export const peerHandle = (handle: string, peer: string) =>
  `${handle}@${new URL(peer).host}`.toLowerCase();

interface Provider {
  authorization_endpoint: string;
  token_endpoint: string;
}

/** The peer's OpenID provider metadata; its issuer must be the peer */
async function providerOf(peer: string): Promise<Provider> {
  const res = await fetch(`${peer}/.well-known/openid-configuration`, {
    signal: AbortSignal.timeout(FETCH_TIMEOUT_MS),
  });
  if (!res.ok) throw new Error(`${peer}: ${res.status}`);
  const doc = (await res.json()) as Record<string, unknown>;
  if (doc.issuer !== peer) throw new Error(`${peer} names another issuer`);
  for (const k of ["authorization_endpoint", "token_endpoint"]) {
    if (typeof doc[k] !== "string" || !URL.canParse(doc[k])) {
      throw new Error(`${peer}: no ${k}`);
    }
  }
  return doc as unknown as Provider;
}

/** Where the peer sends the user back: this dashboard's callback */
const callbackUri = (config: ServerConfig, self: string) =>
  `${(config.dashboardUrl ?? self).replace(/\/+$/, "")}/auth/callback`;

export const notListedMessage =
  "The registry doesn't list this account at your server";

export const noSuchAccountMessage =
  "No server in the registry has this account";

/**
 * GET /auth/peer?server=<URL>, or POST /auth/peer `{ account }` (email or
 * `name@server`: in the body, so no log has it) — the authorization URL of
 * the peer (the account's home), the nonce to keep, and the peer
 */
export const initiatePeerLogin = function (config: ServerConfig) {
  return async (req: Request, res: Response) => {
    let server: unknown = req.query.server;
    const account = (req.body as { account?: unknown } | undefined)?.account;
    if (req.method === "POST") {
      server =
        typeof account === "string" ? await homeOf(config, account) : null;
      if (server == null) {
        res.status(404).json({ message: noSuchAccountMessage });
        return;
      }
    }
    const self = config.publicUrl?.();
    if (
      self == null ||
      typeof server !== "string" ||
      !(await isPeer(config, server))
    ) {
      res.status(403).json({ message: notAPeerMessage });
      return;
    }
    const peer = serverId(server);
    const [failed, provider] = await safeTry(providerOf(peer));
    if (failed != null) {
      res.status(502).json({ message: `${peer} isn't reachable` });
      return;
    }
    const nonce = randomBytes(32).toString("base64url");
    const state = peerState(peer, nonce);
    const url = new URL(provider.authorization_endpoint);
    url.search = new URLSearchParams({
      response_type: "code",
      client_id: serverId(self),
      redirect_uri: callbackUri(config, self),
      scope: "openid profile",
      state,
      nonce: state,
      code_challenge: loginState(nonce),
      code_challenge_method: "S256",
    }).toString();
    res.json({ url: url.href, nonce, server: peer });
  };
};

/**
 * The home of the user with this account: for `name@<a peer's host>`, that
 * peer; for an email, the server the registry lists it at (by its hash: the
 * email never leaves). Null when there's none
 */
async function homeOf(
  config: ServerConfig,
  account: string,
): Promise<string | null> {
  // URLs and email keys ignore case and spaces
  const host = account.slice(account.lastIndexOf("@") + 1).trim();
  for (const scheme of ["https", "http"]) {
    const url = `${scheme}://${host}`;
    if (URL.canParse(url) && (await isPeer(config, url))) return url;
  }
  const found = await config.registry?.findUser({
    emailHash: emailKey(account),
  });
  return typeof found?.home === "string" ? found.home : null;
}

export interface PeerUser {
  id: string;
  handle: string;
  name: string;
  home: string;
}

/** The user the peer `iss` vouches for, once state and ID token check out */
export async function peerUser(
  config: ServerConfig,
  body: Record<string, unknown>,
): Promise<Result<PeerUser, { status: number; message: string }>> {
  const { code, state, nonce, peer: iss } = body;
  const self = config.publicUrl?.();
  if (self == null || typeof iss !== "string" || !(await isPeer(config, iss))) {
    return err({ status: 403, message: notAPeerMessage });
  }
  const peer = serverId(iss);
  if (typeof code !== "string" || code === "") {
    return err({ status: 400, message: "Missing code parameter" });
  }
  if (
    typeof state !== "string" ||
    typeof nonce !== "string" ||
    peerState(peer, nonce) !== state
  ) {
    return err({ status: 400, message: staleLoginMessage });
  }
  const me = serverId(self);
  const [failed, claims] = await safeTry(
    (async () => {
      const provider = await providerOf(peer);
      const assertion = jwt.sign({}, config.serverKey!.privateKey, {
        algorithm: "ES256",
        expiresIn: ASSERTION_TTL_S,
        issuer: me,
        subject: me,
        audience: provider.token_endpoint,
        jwtid: randomUUID(),
        header: { alg: "ES256", kid: config.serverKey!.kid },
      });
      const res = await fetch(provider.token_endpoint, {
        method: "POST",
        headers: { "content-type": "application/x-www-form-urlencoded" },
        body: new URLSearchParams({
          grant_type: "authorization_code",
          code,
          redirect_uri: callbackUri(config, self),
          code_verifier: nonce,
          client_id: me,
          client_assertion_type: jwtBearer,
          client_assertion: assertion,
        }),
        signal: AbortSignal.timeout(FETCH_TIMEOUT_MS),
      });
      const tokens = (await res.json()) as { id_token?: unknown };
      if (!res.ok || typeof tokens.id_token !== "string") {
        throw new Error(`${peer}: ${res.status} ${JSON.stringify(tokens)}`);
      }
      const decoded = jwt.decode(tokens.id_token, { complete: true });
      if (decoded?.header.typ !== "JWT" || decoded.header.kid == null) {
        throw new Error("Not an ID token");
      }
      const key = await config.issuerKeys!(peer, decoded.header.kid);
      if (key == null) throw new Error(`No key ${decoded.header.kid}`);
      const verified = jwt.verify(tokens.id_token, key, {
        algorithms: ["ES256"],
        issuer: peer,
        audience: me,
      }) as jwt.JwtPayload;
      if (verified.nonce !== state)
        throw new Error("ID token of another login");
      return verified;
    })(),
  );
  if (failed != null) {
    return err({ status: 401, message: peerLoginFailedMessage });
  }
  const user = peerUserOf(peer, claims);
  return user == null
    ? err({ status: 401, message: peerLoginFailedMessage })
    : ok(user);
}

/**
 * `peer`'s user as it names them (ID token claims, or a call's `from`): ID,
 * handle there and name. Null when they aren't a user by this server's rules
 */
export function peerUserOf(
  peer: string,
  claims: { sub?: unknown; preferred_username?: unknown; name?: unknown },
): PeerUser | null {
  const { sub, preferred_username, name } = claims;
  const handle = handleValidation.required().validate(preferred_username);
  if (
    typeof sub !== "string" ||
    !userIdPattern.test(sub) ||
    handle.error != null ||
    typeof name !== "string" ||
    name === ""
  ) {
    return null;
  }
  return {
    id: sub,
    handle: peerHandle(handle.value as string, peer),
    name: peerName(name),
    home: peer,
  };
}

/** The account here of the peer's user: made on their first login, kept up to date */
export async function peerAccount(
  config: ServerConfig,
  user: PeerUser,
): Promise<Result<UserRecord, { status: number; message: string }>> {
  const local = localStores(config.stores);
  const found = await local.users.getById(user.id);
  if (!found.success) return err({ status: 500, message: found.error.message });
  if (found.value == null) {
    // Nor a team's, org's or app's ID: they name DBs too
    const [team, org, app] = await Promise.all([
      local.teams.getById(user.id),
      local.orgs.getById(user.id),
      local.peerApps.getById(user.id),
    ]);
    if (!team.success || !org.success || !app.success) {
      return err({ status: 500, message: "Account not checked" });
    }
    if (team.value != null || org.value != null || app.value != null) {
      return err({ status: 409, message: takenAccountMessage });
    }
    // The registry knows whose user this is: a peer names only its own
    if (config.registry != null) {
      const listed = await config.registry.findUser({ handle: user.handle });
      if (
        listed?.id !== user.id ||
        typeof listed.home !== "string" ||
        serverId(listed.home) !== user.home
      ) {
        return err({ status: 403, message: notListedMessage });
      }
    }
    const created = await createRemoteUser(config.stores, user);
    return created.success
      ? created
      : err({
          status: created.error.type === "DUPLICATE_ID" ? 409 : 500,
          message: created.error.message,
        });
  }
  // Only that peer logs its user in: never one of this server or another's
  if (found.value.home !== user.home) {
    return err({ status: 409, message: takenAccountMessage });
  }
  const old = found.value.handle;
  if (old !== user.handle) {
    const claimed = await claimHandle(
      config.stores,
      user.handle,
      user.id,
      "user",
    );
    if (!claimed.success || !claimed.value) {
      return err({ status: 409, message: `${user.handle} is taken here` });
    }
    if (old != null) await releaseHandle(config.stores, old, user.id);
  }
  if (old !== user.handle || found.value.name !== user.name) {
    const updated = await config.stores.users.update({
      id: user.id,
      handle: user.handle,
      name: user.name,
    });
    if (!updated.success) {
      return err({ status: 500, message: updated.error.message });
    }
  }
  return ok({ ...found.value, handle: user.handle, name: user.name });
}

/** POST /auth/callback with `peer`, the peer the dashboard sent the user to: log in its user */
export const peerCallback = function (config: ServerConfig) {
  return async (req: Request, res: Response) => {
    const user = await peerUser(config, req.body as Record<string, unknown>);
    if (!user.success) {
      res.status(user.error.status).json({ message: user.error.message });
      return;
    }
    const account = await peerAccount(config, user.value);
    if (!account.success) {
      res.status(account.error.status).json({ message: account.error.message });
      return;
    }
    // As every login: counted when new, and when last
    await handleUserLoginSideEffects(config.email, account.value);
    const seen = await config.stores.users.update({
      id: account.value.id,
      lastLogin: account.value.lastLogin,
    });
    if (!seen.success) {
      res.status(500).json({ message: seen.error.message });
      return;
    }
    const token = await dashboardToken(config, account.value.id, req.ip);
    if (!token.success) {
      res.status(500).json({ message: token.error.message });
      return;
    }
    res.json({
      token: token.value,
      needsOnboarding: false,
      apiUrl: config.publicUrl?.(),
    });
  };
};

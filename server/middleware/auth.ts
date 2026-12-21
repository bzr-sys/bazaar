import { ErrorTypes } from "../errors/api.ts";
import { createPublicKey } from "node:crypto";
import jwt from "jsonwebtoken";
import { Request, Response } from "@node-oauth/oauth2-server";
import type { AppData } from "../appdata/index.ts";
import type { BazaarStores } from "../bazaar/stores.ts";
import type {
  ServerConfig,
  Request as ExpressRequest,
  Response as ExpressResponse,
  NextFunction,
  BazaarSocket,
} from "../types/index.ts";
import type { Socket } from "socket.io";
import type OAuth2Server from "@node-oauth/oauth2-server";
import { isProfileComplete } from "../utils/profile.ts";
import {
  hashSecret,
  isToolToken,
  reaches,
  toolAppMessage,
  type identity,
  type ToolScope,
} from "../tools/index.ts";
import { toolReachRefusal } from "../tools/grant-check.ts";
import { sessionIdleMs, touchSession } from "../oauth2/model.ts";
import type { SessionStore, ToolGrant } from "../bazaar/types.ts";
import { ok, type Result } from "../types/result.ts";
import { envType } from "../utils/names.ts";
import {
  getProfileStatus,
  profileIncompleteBody,
  profileIncompleteSocketError,
} from "./profile-gate.ts";
/*
 * Express middleware
 */

/** Verified tokens a key keeps, at most */
const MAX_VERIFIED = 10_000;
const verifiers = new Map<string, (token: string) => jwt.JwtPayload>();

/**
 * Verifies JWTs signed with this key. RSA-4096 verification dominates a REST
 * request: a token verified once is trusted until it expires. Logins are
 * revoked by the user's `tokenVersion`, checked in `authenticate`.
 */
export function jwtVerifier(
  publicKeyPem: string,
): (token: string) => jwt.JwtPayload {
  const known = verifiers.get(publicKeyPem);
  if (known != null) return known;
  const key = createPublicKey(publicKeyPem);
  const verified = new Map<string, jwt.JwtPayload>();
  const verify = (token: string) => {
    const hit = verified.get(token);
    if (hit != null && hit.exp! * 1000 > Date.now()) return hit;
    const payload = jwt.verify(token, key) as jwt.JwtPayload;
    if (payload.exp != null) {
      if (verified.size >= MAX_VERIFIED) verified.clear();
      verified.set(token, payload);
    }
    return payload;
  };
  verifiers.set(publicKeyPem, verify);
  return verify;
}

export type AuthenticateOptions = {
  /**
   * Let a user who has not finished onboarding through. Only routes they need
   * to finish their own profile set this (see profile-gate.ts).
   */
  allowIncompleteProfile?: boolean;
  /**
   * Let tool tokens (tools/index.ts) through when they hold this scope (a
   * list: any of them), and, on a route with `:appId`, reach that app;
   * `identity`: any tool token. Unset: the route refuses tool tokens.
   */
  tool?: ToolScope | ToolScope[] | typeof identity;
};

export const toolRefusedMessage = "This route does not take tool tokens";
export const toolTokenInvalidMessage = "Tool token invalid or expired";

/** Write a grant's last use at most this often */
const LAST_USED_MS = 60_000;

export const loggedOutMessage = "Logged out. Log in again.";

export const authenticate = function (
  config: ServerConfig,
  options: AuthenticateOptions = {},
) {
  const stores = config.stores;
  const verify = jwtVerifier(config.jwtPublicKey);
  return async function (
    req: ExpressRequest,
    res: ExpressResponse,
    next: NextFunction,
  ) {
    if (req.headers != null) {
      if (
        req.headers.authorization != null &&
        req.headers.authorization !== ""
      ) {
        const parts = req.headers.authorization.split(" ");
        if (
          parts.length === 2 &&
          parts[0] === "Bearer" &&
          isToolToken(parts[1]!)
        ) {
          await authenticateTool(parts[1]!, options, config, req, res, next);
          return;
        }
        if (parts.length === 2 && parts[0] === "Bearer") {
          try {
            const payload = verify(parts[1]!);
            // Signed with the same key, but no login (utils/file-url.ts)
            if (typeof payload.sub !== "string") {
              res.status(401).json({ message: "Not a login token" });
              return;
            }
            const userResult = await stores.users.account(payload.sub);
            if (!userResult.success || !userResult.value) {
              res.status(401).json({ message: "User does not exist" });
              return;
            }
            // Logged out everywhere since. No `ver`: issued before versions
            if ((payload.ver ?? 0) !== (userResult.value.tokenVersion ?? 0)) {
              res.status(401).json({ message: loggedOutMessage });
              return;
            }
            if (
              options.allowIncompleteProfile !== true &&
              !isProfileComplete(userResult.value)
            ) {
              res.status(403).json(profileIncompleteBody);
              return;
            }
            req["user"] = payload.sub as string;
            next();
            return;
          } catch (err) {
            res.status(401).json({ message: "Failed to verify JWT:", err });
            return;
          }
        }
      }
    }
    return res.status(401).json({ message: "Cannot find JWT in header" });
  };
};

/**
 * A tool's login by its token, if in use; extended when due. Its lookup may
 * answer from another server's cache; revocations close what's open.
 */
export async function toolLogin(
  sessions: SessionStore,
  token: string,
  idleMs: number,
): Promise<Result<ToolGrant | null, { message: string }>> {
  const found = await sessions.byAccessTokenHash(hashSecret(token));
  if (!found.success) return found;
  const login = found.value;
  if (
    login?.clientId == null ||
    login.accessTokenExpiresAt == null ||
    new Date(login.accessTokenExpiresAt).getTime() <= Date.now()
  ) {
    return ok(null);
  }
  const extended = touchSession(sessions, login, idleMs);
  return ok({
    ...(login as ToolGrant),
    ...(extended != null && { accessTokenExpiresAt: extended }),
  });
}

/** A tool token: its login's user, if the route takes it and its scopes do */
async function authenticateTool(
  token: string,
  options: AuthenticateOptions,
  config: ServerConfig,
  req: ExpressRequest,
  res: ExpressResponse,
  next: NextFunction,
): Promise<void> {
  const { stores } = config;
  if (options.tool == null) {
    res.status(403).json({ message: toolRefusedMessage });
    return;
  }
  const found = await toolLogin(
    stores.sessions,
    token,
    sessionIdleMs(config.env === envType.prod),
  );
  if (!found.success) {
    res.status(500).json({ message: found.error.message });
    return;
  }
  const grant = found.value;
  const now = Date.now();
  if (grant == null) {
    res.status(401).json({ message: toolTokenInvalidMessage });
    return;
  }
  const needs = options.tool === "identity" ? [] : [options.tool].flat();
  if (needs.length > 0 && !needs.some((s) => grant.scope.includes(s))) {
    res.status(403).json({
      message: `This tool token lacks the ${needs.join(" or ")} scope`,
    });
    return;
  }
  const appId = req.params?.appId;
  if (appId != null && !reaches(grant.apps, appId)) {
    res.status(403).json({ message: toolAppMessage(appId) });
    return;
  }
  const userResult = await stores.users.account(grant.userId);
  if (!userResult.success || !userResult.value) {
    res.status(401).json({ message: "User does not exist" });
    return;
  }
  if (
    options.allowIncompleteProfile !== true &&
    !isProfileComplete(userResult.value)
  ) {
    res.status(403).json(profileIncompleteBody);
    return;
  }
  if (
    grant.lastUsedAt == null ||
    now - new Date(grant.lastUsedAt).getTime() >= LAST_USED_MS
  ) {
    void stores.sessions.update({
      id: grant.id,
      userId: grant.userId,
      lastUsedAt: new Date(now),
      lastUsedIp: req.ip,
    });
  }
  req["user"] = grant.userId;
  req["tokenId"] = grant.id;
  req["toolGrant"] = grant;
  next();
}

/*
 * Socket.IO middleware
 */

/** The connection failed on our side, not because of who is connecting. */
function serverSocketError(message: string) {
  const error = new Error(message) as Error & { data: { type: number } };
  error.data = { type: ErrorTypes.Unspecified };
  return error;
}

export const toolSocketAppMessage =
  "A tool token connects for one app: set auth.appId";

/** What a socket's token lets it do */
type SocketSession = {
  user: { id: string };
  client: { id: string };
  scope: string[] | string;
  sessionId?: string;
  accessTokenExpiresAt?: Date;
  toolGrantId?: string;
  readOnly?: boolean;
};

export const authenticateSocket = (
  oauth2Server: OAuth2Server,
  stores: BazaarStores,
  appData: AppData,
  getDbName: (userId: string, appId: string) => string,
  idleMs: number,
) => {
  return async (socket: Socket, next: (err?: Error) => void) => {
    const auth = socket.handshake.auth as Record<string, unknown>;
    const token = auth.token;

    if (typeof token !== "string" || token === "") {
      return next(new Error("No token provided"));
    }

    let session: SocketSession;
    if (isToolToken(token)) {
      // A tool's own token, for the data of the app it names
      const appId = auth.appId;
      if (typeof appId !== "string" || appId === "") {
        return next(new Error(toolSocketAppMessage));
      }
      const found = await toolLogin(stores.sessions, token, idleMs);
      if (!found.success) return next(serverSocketError("Internal error"));
      const login = found.value;
      if (login == null) return next(new Error(toolTokenInvalidMessage));
      const write = login.scope.includes("data:write");
      session = {
        user: { id: login.userId },
        client: { id: appId },
        scope: [write ? "data:write" : "data:read"],
        sessionId: login.id,
        accessTokenExpiresAt: new Date(login.accessTokenExpiresAt!),
        toolGrantId: login.id,
        readOnly: !write,
      };
    } else {
      const req = new Request({
        method: "GET",
        query: {},
        headers: { authorization: "Bearer " + token },
      });
      const resp = new Response();
      try {
        session = (await oauth2Server.authenticate(
          req,
          resp,
        )) as unknown as SocketSession;
      } catch (e) {
        // The token is fine as far as anyone knows: the SDK tries again
        if ((e as { code?: number }).code === 503) {
          return next(serverSocketError(String(e)));
        }
        return next(new Error(String(e)));
      }
    }

    // A tool's: its login still reaches an app the user manages
    const toolGrantId = session.toolGrantId;
    if (toolGrantId != null) {
      const refusal = await toolReachRefusal(
        stores,
        toolGrantId,
        session.user.id,
        session.client.id,
      );
      if (!refusal.success) return next(serverSocketError("Internal error"));
      if (refusal.value != null) return next(new Error(refusal.value));
    }

    // An app token for a user who has not finished onboarding (issued before
    // authorize checked profiles) stops working here, before any DB exists.
    const status = await getProfileStatus(stores, session.user.id);
    if (status instanceof Error) return next(serverSocketError(status.message));
    if (status === "missing") return next(new Error("User does not exist"));
    if (status === "incomplete") return next(profileIncompleteSocketError());

    // Acquire user's own app CollectionDB (auto-creates if owner). One this
    // server doesn't keep isn't needed to connect for others' DBs.
    const dbName = getDbName(session.user.id, session.client.id);
    const acqResult = await appData.acquire(dbName, socket.id, {
      createFor: session.user.id,
    });
    if (
      !acqResult.success &&
      acqResult.error.type !== ErrorTypes.DatabaseDoesNotExist
    ) {
      return next(serverSocketError(acqResult.error.message));
    }

    // Provide necessary info for API
    const s = socket as BazaarSocket;
    s.userId = session.user.id;
    s.appId = session.client.id;
    s.scope = Array.isArray(session.scope)
      ? session.scope
      : String(session.scope).split(" ");
    s.sessionId = session.sessionId;
    s.accessTokenExpiresAt = session.accessTokenExpiresAt ?? new Date();
    if (toolGrantId != null) {
      s.toolGrantId = toolGrantId;
      s.readOnly = session.readOnly === true;
    }

    // For tracking subscription cursors and acquired DBs
    (socket as BazaarSocket).changefeeds = {};
    (socket as BazaarSocket).acquiredDBs = new Set();

    next();
  };
};

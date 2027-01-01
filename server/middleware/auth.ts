import { ErrorTypes } from "../errors/api.ts";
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
import { isProfileComplete } from "../utils/profile.ts";
import { tokensOnlyMessage, type NodeLink } from "../node/node.ts";
import {
  isToolToken,
  reaches,
  toolAppMessage,
  type identity,
  type ToolScope,
} from "../tools/index.ts";
import { toolReachRefusal } from "../tools/grant-check.ts";
import { loginByToken, sessionIdleMs, type Login } from "../oauth2/model.ts";
import { isServerToken, type ServerLogin } from "../oauth2/signed.ts";
import type { Result } from "../types/result.ts";
import type { ToolGrant } from "../bazaar/types.ts";
import { envType } from "../utils/names.ts";
import {
  downloadLinkInvalidMessage,
  verifyDownloadLink,
} from "../utils/download-link.ts";
import {
  getProfileStatus,
  profileIncompleteBody,
  profileIncompleteSocketError,
} from "./profile-gate.ts";
/*
 * Express middleware
 */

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
  /** Without a login, take a download link for this path (`?link=`) */
  link?: true;
  /**
   * Only for users whose account is on this server: a peer's user keeps
   * this (their contacts, requests, notifications) at their home (peer/)
   */
  atHome?: true;
};

export const atHomeMessage =
  "Your account is on another server: this is kept there";

export const toolRefusedMessage = "This route does not take tool tokens";
export const toolTokenInvalidMessage = "Tool token invalid or expired";

/** A socket's app token, unknown or run out: the app logs in again */
export const appTokenInvalidMessage = "Invalid token: unknown or expired";

/** Write a grant's last use at most this often */
const LAST_USED_MS = 60_000;

export const loggedOutMessage = "Logged out. Log in again.";
export const noTokenMessage = "No login token: send Authorization: Bearer";

/** The token of an `Authorization: Bearer` header, if any */
function bearer(header: string | undefined): string | undefined {
  const parts = (header ?? "").split(" ");
  return parts.length === 2 && parts[0] === "Bearer" && parts[1] !== ""
    ? parts[1]
    : undefined;
}

/** A dashboard login's or a tool's token, by the route's options */
export const authenticate = function (
  config: ServerConfig,
  options: AuthenticateOptions = {},
) {
  const stores = config.stores;
  const idleMs = sessionIdleMs(config.env === envType.prod);
  return async function (
    req: ExpressRequest,
    res: ExpressResponse,
    next: NextFunction,
  ) {
    const token = bearer(req.headers?.authorization);
    const link = options.link ? req.query?.link : undefined;
    if (token == null && typeof link === "string") {
      const userId = verifyDownloadLink(
        link,
        req.originalUrl.split("?")[0]!,
        config.fileUrlSecret,
      );
      if (userId == null) {
        res.status(401).json({ message: downloadLinkInvalidMessage });
        return;
      }
      if (!(await accountMayPass(config, userId, options, res))) return;
      req["user"] = userId;
      next();
      return;
    }
    if (token == null) {
      res.status(401).json({ message: noTokenMessage });
      return;
    }
    const tool = isToolToken(token);
    if (tool && options.tool == null) {
      res.status(403).json({ message: toolRefusedMessage });
      return;
    }
    const found = await loginByToken(stores.sessions, token, idleMs);
    if (!found.success) {
      res.status(500).json({ message: "Internal error" });
      return;
    }
    const login = found.value;
    if (tool) {
      if (login?.kind !== "tool") {
        res.status(401).json({ message: toolTokenInvalidMessage });
        return;
      }
      if (!toolMayPass(login as ToolGrant, options, req, res)) return;
    } else if (login?.kind !== "dashboard") {
      // Unknown, run out, ended, or an app's token
      res.status(401).json({ message: loggedOutMessage });
      return;
    }
    if (!(await accountMayPass(config, login.userId, options, res))) return;
    req["user"] = login.userId;
    if (tool) {
      noteToolUse(config, login, req);
      req["tokenId"] = login.id;
      req["toolGrant"] = login as ToolGrant;
    } else {
      req["sessionId"] = login.id;
    }
    next();
  };
};

/** Whether the user exists and, unless the route lets them, finished their profile; answers if not */
async function accountMayPass(
  config: ServerConfig,
  userId: string,
  options: AuthenticateOptions,
  res: ExpressResponse,
): Promise<boolean> {
  const userResult = await config.stores.users.account(userId);
  if (!userResult.success || !userResult.value) {
    res.status(401).json({ message: "User does not exist" });
    return false;
  }
  if (
    options.allowIncompleteProfile !== true &&
    !isProfileComplete(userResult.value)
  ) {
    res.status(403).json(profileIncompleteBody);
    return false;
  }
  if (options.atHome === true && userResult.value.home != null) {
    res
      .status(403)
      .json({ message: atHomeMessage, home: userResult.value.home });
    return false;
  }
  return true;
}

/** Whether a tool's login holds the route's scope and reaches its app; answers if not */
function toolMayPass(
  grant: ToolGrant,
  options: AuthenticateOptions,
  req: ExpressRequest,
  res: ExpressResponse,
): boolean {
  const needs = options.tool === "identity" ? [] : [options.tool!].flat();
  if (needs.length > 0 && !needs.some((s) => grant.scope.includes(s))) {
    res.status(403).json({
      message: `This tool token lacks the ${needs.join(" or ")} scope`,
    });
    return false;
  }
  const appId = req.params?.appId;
  if (appId != null && !reaches(grant.apps, appId)) {
    res.status(403).json({ message: toolAppMessage(appId) });
    return false;
  }
  return true;
}

/** A tool's last use and IP, written at most every `LAST_USED_MS` */
function noteToolUse(config: ServerConfig, login: Login, req: ExpressRequest) {
  const now = Date.now();
  if (
    login.lastUsedAt == null ||
    now - new Date(login.lastUsedAt).getTime() >= LAST_USED_MS
  ) {
    void config.stores.sessions.update({
      id: login.id,
      userId: login.userId,
      lastUsedAt: new Date(now),
      lastUsedIp: req.ip,
    });
  }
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

export const authenticateSocket = (
  stores: BazaarStores,
  appData: AppData,
  getDbName: (userId: string, appId: string) => string,
  idleMs: number,
  /** Logins of server tokens (oauth2/signed.ts). None taken without it */
  serverTokens?: (
    token: string,
  ) => Promise<Result<ServerLogin, { message: string; unavailable?: boolean }>>,
  where: {
    /** On a data node: server tokens only, kept for calls about their user */
    node?: NodeLink;
    /** Where a user's own data is, if not on this server */
    ownDataAt?: (userId: string) => Promise<string | undefined>;
  } = {},
) => {
  return async (socket: Socket, next: (err?: Error) => void) => {
    const auth = socket.handshake.auth as Record<string, unknown>;
    const token = auth.token;

    if (typeof token !== "string" || token === "") {
      return next(new Error("No token provided"));
    }

    let who: {
      userId: string;
      appId: string;
      sessionId: string;
      expiresAt: Date;
      toolGrantId?: string;
      readOnly?: boolean;
      serverToken?: true;
    };
    if (where.node != null && !isServerToken(token)) {
      return next(new Error(tokensOnlyMessage));
    }
    if (isServerToken(token)) {
      // Issued for this server, here or by a server it trusts
      if (serverTokens == null) return next(new Error(appTokenInvalidMessage));
      const found = await serverTokens(token);
      if (!found.success) {
        // The issuer's keys couldn't be had: the token may be fine
        return next(
          found.error.unavailable === true
            ? serverSocketError(found.error.message)
            : new Error(found.error.message),
        );
      }
      const login = found.value;
      who = {
        userId: login.userId,
        appId: login.appId,
        sessionId: login.sessionId,
        expiresAt: login.expiresAt,
        serverToken: true,
      };
      where.node?.remember({ ...login, token });
    } else {
      // A tool's own token is for the data of the app it names
      const tool = isToolToken(token);
      if (tool && (typeof auth.appId !== "string" || auth.appId === "")) {
        return next(new Error(toolSocketAppMessage));
      }
      const found = await loginByToken(stores.sessions, token, idleMs);
      // The token is fine as far as anyone knows: the SDK tries again
      if (!found.success) return next(serverSocketError("Internal error"));
      const login = found.value;
      if (tool && login?.kind !== "tool") {
        return next(new Error(toolTokenInvalidMessage));
      }
      if (!tool && login?.kind !== "app") {
        return next(new Error(appTokenInvalidMessage));
      }
      who = {
        userId: login!.userId,
        appId: tool ? (auth.appId as string) : login!.appId,
        sessionId: login!.id,
        expiresAt: new Date(login!.accessTokenExpiresAt),
      };
      // A tool's: its login still reaches an app the user manages
      if (tool) {
        const refusal = await toolReachRefusal(
          stores,
          login!.id,
          who.userId,
          who.appId,
        );
        if (!refusal.success) return next(serverSocketError("Internal error"));
        if (refusal.value != null) return next(new Error(refusal.value));
        who.toolGrantId = login!.id;
        who.readOnly = !login!.scope!.includes("data:write");
      }
    }
    const { userId, appId } = who;
    const s = socket as BazaarSocket;

    // A data node: its main server checked the profile at the swap, and no
    // DB is opened before the first call names its owner
    if (where.node == null) {
      const refused = await checkProfileAndOwnDb();
      if (refused != null) return next(refused);
    }

    // Provide necessary info for API
    s.userId = userId;
    s.appId = appId;
    s.sessionId = who.sessionId;
    s.accessTokenExpiresAt = who.expiresAt;
    if (who.toolGrantId != null) s.toolGrantId = who.toolGrantId;
    if (who.readOnly != null) s.readOnly = who.readOnly;
    if (who.serverToken) s.serverToken = true;

    // For tracking subscription cursors and acquired DBs
    s.changefeeds = {};
    s.acquiredDBs = new Set();

    next();

    async function checkProfileAndOwnDb(): Promise<Error | null> {
      // An app token for a user who has not finished onboarding (issued before
      // authorize checked profiles) stops working here, before any DB exists.
      const status = await getProfileStatus(stores, userId);
      if (status instanceof Error) return serverSocketError(status.message);
      if (status === "missing") return new Error("User does not exist");
      if (status === "incomplete") return profileIncompleteSocketError();

      // Own data a data node keeps: not opened here (node/node.ts)
      const at = await where.ownDataAt?.(userId);
      if (at != null) {
        s.dataAt = at;
        return null;
      }

      // Acquire user's own app CollectionDB (auto-creates if owner). One this
      // server doesn't keep isn't needed to connect for others' DBs.
      const dbName = getDbName(userId, appId);
      const acqResult = await appData.acquire(dbName, socket.id, {
        createFor: userId,
      });
      if (
        !acqResult.success &&
        acqResult.error.type !== ErrorTypes.DatabaseDoesNotExist
      ) {
        return serverSocketError(acqResult.error.message);
      }
      return null;
    }
  };
};

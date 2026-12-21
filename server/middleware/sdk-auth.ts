import type {
  Request as ExpressRequest,
  Response as ExpressResponse,
  NextFunction,
  ServerConfig,
} from "../types/index.ts";
import type { BazaarStores } from "../bazaar/stores.ts";
import { fileClaims, type FileUrlClaims } from "../utils/file-url.ts";
import { jwtVerifier } from "./auth.ts";
import { ErrorTypes } from "../errors/api.ts";
import { toolReadOnlyMessage } from "../tools/events.ts";
import { toolReachRefusal } from "../tools/grant-check.ts";
import { getProfileStatus, profileIncompleteBody } from "./profile-gate.ts";
import { appLogin, sessionIdleMs } from "../oauth2/model.ts";
import { envType } from "../utils/names.ts";
import { ok } from "../types/result.ts";

/** Sets req.user and req.appId, unless the user can't make requests. */
async function admit(
  stores: BazaarStores,
  userId: string,
  appId: string,
  req: ExpressRequest,
  res: ExpressResponse,
  next: NextFunction,
) {
  const status = await getProfileStatus(stores, userId);
  if (status instanceof Error) {
    res.status(500).json({ message: status.message });
    return;
  }
  if (status === "missing") {
    res.status(401).json({ message: "User does not exist" });
    return;
  }
  if (status === "incomplete") {
    res.status(403).json(profileIncompleteBody);
    return;
  }

  req["user"] = userId;
  (req as ExpressRequest & { appId: string }).appId = appId;

  next();
}

/**
 * Whether what a tool got for `appId` (its app token, a file URL) still
 * holds; answers the request if not. Names its grant for the audit log.
 */
async function grantHolds(
  stores: BazaarStores,
  grantId: string,
  userId: string,
  appId: string,
  req: ExpressRequest,
  res: ExpressResponse,
): Promise<boolean> {
  const refusal = await toolReachRefusal(stores, grantId, userId, appId);
  if (!refusal.success) {
    res.status(500).json({ message: "Internal error" });
    return false;
  }
  if (refusal.value != null) {
    res.status(401).json({ message: refusal.value });
    return false;
  }
  req["tokenId"] = grantId;
  return true;
}

/**
 * Express middleware for SDK REST endpoints.
 * Authenticates using OAuth2 access tokens (same as Socket.IO)
 * and sets req.userId and req.appId on the request. A tool's app token only
 * while its grant holds, and only to read without data:write.
 */
export const authenticateSdkRequest = function (config: ServerConfig) {
  const idleMs = sessionIdleMs(config.env === envType.prod);
  return async function (
    req: ExpressRequest,
    res: ExpressResponse,
    next: NextFunction,
  ) {
    const { stores } = config;
    const header = req.headers.authorization ?? "";
    const token = header.startsWith("Bearer ") ? header.slice(7) : "";
    const found =
      token === "" ? ok(null) : await appLogin(stores.sessions, token, idleMs);
    if (!found.success) {
      res.status(500).json({ message: "Internal error" });
      return;
    }
    const session = found.value;
    if (session == null) {
      res.status(401).json({ message: "Invalid or expired OAuth2 token" });
      return;
    }

    const userId = session.user.id;
    const appId = session.client.id;
    const { toolGrantId, readOnly } = session;
    if (toolGrantId != null) {
      if (readOnly === true && req.method !== "GET" && req.method !== "HEAD") {
        res.status(403).json({
          type: ErrorTypes.NoPermission,
          message: toolReadOnlyMessage("uploading files"),
        });
        return;
      }
      if (!(await grantHolds(stores, toolGrantId, userId, appId, req, res))) {
        return;
      }
    }

    await admit(stores, userId, appId, req, res, next);
  };
};

/**
 * For a file's GET: the token of its URL (`files.getUrl`) in place of the
 * Authorization header, which wins when both are sent. Only that file and
 * owner, and only while the user still has the app; one made for a tool,
 * while its grant reaches the app instead. What the user may read is the
 * handler's normal permission check, on every request.
 */
export const authenticateFileRequest = function (config: ServerConfig) {
  const stores = config.stores;
  const byHeader = authenticateSdkRequest(config);
  const verify = jwtVerifier(config.jwtPublicKey);
  return async function (
    req: ExpressRequest,
    res: ExpressResponse,
    next: NextFunction,
  ) {
    const token = req.query.token;
    if (
      req.method !== "GET" ||
      typeof token !== "string" ||
      (req.headers.authorization ?? "") !== ""
    ) {
      await byHeader(req, res, next);
      return;
    }

    let claims: FileUrlClaims | null = null;
    try {
      claims = fileClaims(verify(token));
    } catch (_e) {
      // Answered below
    }
    if (claims == null) {
      res.status(401).json({ message: "Invalid or expired file URL" });
      return;
    }
    if (
      claims.file !== req.params.fileId ||
      claims.owner !== req.query.ownerId
    ) {
      res.status(403).json({ message: "This URL is for another file" });
      return;
    }

    if (claims.grant != null) {
      const { grant, user, app } = claims;
      if (!(await grantHolds(stores, grant, user, app, req, res))) return;
    } else {
      const auths = await stores.appAuths.of(claims.user, {
        filter: { appId: claims.app },
      });
      if (!auths.success) {
        res.status(500).json({ message: auths.error.message });
        return;
      }
      if (auths.value.length === 0) {
        res.status(401).json({ message: "The app no longer has access" });
        return;
      }
    }

    await admit(stores, claims.user, claims.app, req, res, next);
  };
};

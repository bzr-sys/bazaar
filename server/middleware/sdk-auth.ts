import type {
  Request as ExpressRequest,
  Response as ExpressResponse,
  NextFunction,
  ServerConfig,
} from "../types/index.ts";
import type { BazaarStores } from "../bazaar/stores.ts";
import { verifyFileToken } from "../utils/file-url.ts";
import { toolReachRefusal } from "../tools/grant-check.ts";
import { getProfileStatus, profileIncompleteBody } from "./profile-gate.ts";
import { loginByToken, sessionIdleMs } from "../oauth2/model.ts";
import { isServerToken, serverTokenLogin } from "../oauth2/signed.ts";
import { envType } from "../utils/names.ts";
import { ok } from "../types/result.ts";
import { tokensOnlyMessage, type NodeLink } from "../node/node.ts";

/** Sets req.user and req.appId, unless the user can't make requests. */
async function admit(
  stores: BazaarStores,
  userId: string,
  appId: string,
  req: ExpressRequest,
  res: ExpressResponse,
  next: NextFunction,
  /** Not on a data node: its main server checked the profile at the swap */
  node?: NodeLink,
) {
  if (node != null) {
    req["user"] = userId;
    (req as ExpressRequest & { appId: string }).appId = appId;
    next();
    return;
  }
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

/** Whether a file URL made for a tool still holds; answers the request if not */
async function grantHolds(
  stores: BazaarStores,
  grantId: string,
  userId: string,
  appId: string,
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
  return true;
}

/**
 * Express middleware for SDK REST endpoints: an app login's token, as the
 * socket takes it. Sets req.user and req.appId.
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
    // Issued for this server, here or by a server it trusts
    if (isServerToken(token)) {
      const signed = await serverTokenLogin(config, token);
      if (!signed.success) {
        res
          .status(signed.error.unavailable === true ? 503 : 401)
          .json({ message: signed.error.message });
        return;
      }
      config.node?.remember({ ...signed.value, token });
      await admit(
        stores,
        signed.value.userId,
        signed.value.appId,
        req,
        res,
        next,
        config.node,
      );
      return;
    }
    if (config.node != null) {
      res.status(401).json({ message: tokensOnlyMessage });
      return;
    }
    const found =
      token === ""
        ? ok(null)
        : await loginByToken(stores.sessions, token, idleMs);
    if (!found.success) {
      res.status(500).json({ message: "Internal error" });
      return;
    }
    const login = found.value;
    if (login?.kind !== "app") {
      res.status(401).json({ message: "Invalid or expired OAuth2 token" });
      return;
    }

    await admit(stores, login.userId, login.appId, req, res, next);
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

    const claims = verifyFileToken(token, config.fileUrlSecret);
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
      if (!(await grantHolds(stores, grant, user, app, res))) return;
    } else if (config.node == null) {
      // A data node keeps no app authorizations: its URLs hold till they expire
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

    await admit(stores, claims.user, claims.app, req, res, next, config.node);
  };
};

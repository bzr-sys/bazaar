/**
 * Tool logins over OAuth 2.1 (server/tools/index.ts): the dashboard's consent
 * page asks for a code, the tool exchanges it with its PKCE verifier for a
 * token, and revokes it. The user lists and ends them in the dashboard
 * (Connected tools, "grants").
 */
import type {
  Request,
  Response,
  ServerConfig,
  NextFunction,
} from "../types/index.ts";
import type { ToolLogin } from "../types/db-records.ts";
import type { Result } from "../types/result.ts";
import { createRestHandler, refuse, sendResult } from "./handler-factory.ts";
import { randomBytes } from "node:crypto";
import {
  APP_TOKEN_TTL_MS,
  CODE_TTL_MS,
  hashSecret,
  newSecret,
  parseAppSelection,
  parseScopes,
  toolDataMessage,
  pkcePattern,
  s256,
  clientIdForm,
  clientLabel,
  toolClient,
  toolScopes,
} from "../tools/index.ts";
import { inUse, isToolLogin, managesAppId } from "../tools/grant-check.ts";
import { endAppTokens } from "../tools/app-tokens.ts";
import { closeRevoked } from "../utils/revoked.ts";
import { sessionIdleMs } from "../oauth2/model.ts";
import { envType } from "../utils/names.ts";
import { rateLimitNames } from "../limits/constants.ts";
import { httpLogger } from "../logger.ts";

/** This server's URL: what tool tokens are for (RFC 8707 `resource`) */
export function serverUrl(config: ServerConfig, req: Request): string {
  return (
    config.publicUrl?.() ?? `${req.protocol}://${req.get("host")}`
  ).replace(/\/+$/, "");
}

const str = (v: unknown): string | undefined =>
  typeof v === "string" && v !== "" ? v : undefined;

/** The MCP endpoint (mcp.ts): tool tokens may be for it too (RFC 8707 `resource`) */
export const mcpPath = "/mcp";

/** The client's name, if it may receive codes at `redirect_uri` (consent page) */
export const getToolClient =
  (_config: ServerConfig) =>
  async (req: Request, res: Response): Promise<void> => {
    const found = await toolClient(req.params.clientId, req.query.redirect_uri);
    if ("error" in found) {
      res.status(400).json({ message: found.error });
      return;
    }
    res.json({
      id: found.client.id,
      name: found.client.name,
      // A client that describes itself: the page names who published that
      ...(found.client.host != null && { host: found.client.host }),
    });
  };

/**
 * The consent page's answer. Allowed: a pending grant and a code for the
 * redirect URI. Denied: `access_denied`. Either way `{ redirectURL }`.
 */
export const authorizeTool = createRestHandler(
  {},
  async ({ userId, stores, config, req, res }) => {
    const body = (req.body ?? {}) as Record<string, unknown>;
    const found = await toolClient(body.client_id, body.redirect_uri);
    // Never redirect where the client may not receive codes
    if ("error" in found) {
      res.status(400).json({ message: found.error });
      return;
    }
    const redirect = new URL(body.redirect_uri as string);
    const state = str(body.state);
    if (state != null) redirect.searchParams.set("state", state);
    // Who answered (RFC 9207): the client swaps the code and calls there
    const url = serverUrl(config, req);
    redirect.searchParams.set("iss", url);
    const back = (params: Record<string, string>) => {
      for (const [k, v] of Object.entries(params)) {
        redirect.searchParams.set(k, v);
      }
      res.json({ redirectURL: redirect.href });
    };

    if (body.deny === true) {
      back({ error: "access_denied" });
      return;
    }
    if (body.response_type !== "code") {
      back({ error: "unsupported_response_type" });
      return;
    }
    const challenge = str(body.code_challenge);
    if (
      body.code_challenge_method !== "S256" ||
      challenge == null ||
      !pkcePattern.test(challenge)
    ) {
      back({
        error: "invalid_request",
        error_description: "PKCE with S256 is required",
      });
      return;
    }
    const scopes = parseScopes(body.scope);
    if (scopes == null) {
      back({
        error: "invalid_scope",
        error_description: `Scopes: ${toolScopes.join(" ")}`,
      });
      return;
    }
    // This server's API, or its MCP endpoint; a token works for both
    const resource = str(body.resource)?.replace(/\/+$/, "") ?? url;
    if (resource !== url && resource !== url + mcpPath) {
      // Most likely the tool was set up with another server of this
      // deployment than the one the account is on, and clients don't follow
      // `iss`: say so on the consent page, where the user can act on it
      // (RFC 8707's invalid_target back to the client would only fail there)
      res.status(400).json({
        message: `Your account is on ${url}, not ${resource}. Set the tool up with ${url}${mcpPath} (MCP clients) or ${url}.`,
      });
      return;
    }
    const apps = parseAppSelection(body.apps);
    if (apps === null) {
      back({
        error: "invalid_request",
        error_description: "apps: { only: [ids] } or { except: [ids] }",
      });
      return;
    }

    // Codes nobody exchanged, and tool logins run out, go now
    const mine = await stores.sessions.of(userId);
    if (!mine.success) {
      res.status(500).json({ message: mine.error.message });
      return;
    }
    const now = Date.now();
    for (const s of mine.value) {
      if (isToolLogin(s) && expired(s.accessTokenExpiresAt)) {
        await stores.sessions.delete(s);
      }
    }

    const code = newSecret("code");
    const inserted = await stores.sessions.insert({
      userId,
      appId: "",
      clientId: found.client.id,
      scope: scopes,
      ...(apps != null && { apps }),
      resource,
      codeHash: hashSecret(code),
      codeChallenge: challenge,
      redirectUri: body.redirect_uri as string,
      accessTokenExpiresAt: new Date(now + CODE_TTL_MS),
      created: new Date(now),
    });
    if (sendResult(res, inserted) === null) return;
    back({ code });
  },
);

/** RFC 6749 error answer */
function oauthError(
  res: Response,
  error: string,
  description: string,
  status = 400,
): void {
  res.status(status).json({ error, error_description: description });
}

const expired = (d: Date | string | undefined) =>
  d == null || new Date(d).getTime() <= Date.now();

/**
 * End a tool's login: its row, the app tokens it swapped for, and its
 * sockets wherever they are. After this, none can connect again.
 */
async function endToolLogin(
  config: ServerConfig,
  login: ToolLogin,
): Promise<Result<void, { message: string }>> {
  const deleted = await config.stores.sessions.delete(login);
  if (!deleted.success) return deleted;
  await closeRevoked(config, { userId: login.userId, sessionId: login.id });
  return endAppTokens(config, login.userId, { grantId: login.id });
}

/** `endToolLogin`, where the answer can't tell of a failure */
async function endQuietly(
  config: ServerConfig,
  login: ToolLogin,
): Promise<void> {
  const ended = await endToolLogin(config, login);
  if (!ended.success) {
    httpLogger.error(
      { err: ended.error, grantId: login.id },
      "Couldn't end a tool's login",
    );
  }
}

/**
 * Token endpoint: the `authorization_code` grant. Its token is used until
 * it's left unused for the idle time; there is no refresh token.
 */
export const toolToken =
  (config: ServerConfig) =>
  async (req: Request, res: Response): Promise<void> => {
    const body = (req.body ?? {}) as Record<string, unknown>;
    const stores = config.stores;
    const clientId = str(body.client_id);
    // The grant holds the client checked at consent: nothing to fetch here
    if (clientId == null || !clientIdForm(clientId)) {
      oauthError(res, "invalid_client", "Unknown client_id");
      return;
    }

    if (body.grant_type === "authorization_code") {
      const code = str(body.code);
      const verifier = str(body.code_verifier);
      if (code == null || verifier == null) {
        oauthError(res, "invalid_request", "code and code_verifier required");
        return;
      }
      const found = await stores.sessions.byCodeHash(hashSecret(code));
      if (!found.success) {
        oauthError(res, "server_error", found.error.message, 500);
        return;
      }
      const grant = found.value;
      if (
        !isToolLogin(grant) ||
        grant.clientId !== clientId ||
        (grant.accessTokenHash ?? "") !== ""
      ) {
        oauthError(res, "invalid_grant", "Unknown code");
        return;
      }
      if (expired(grant.accessTokenExpiresAt)) {
        await stores.sessions.delete(grant);
        oauthError(res, "invalid_grant", "Code expired");
        return;
      }
      if (body.redirect_uri !== grant.redirectUri) {
        oauthError(res, "invalid_grant", "redirect_uri does not match");
        return;
      }
      if (s256(verifier) !== grant.codeChallenge) {
        oauthError(res, "invalid_grant", "code_verifier does not match");
        return;
      }
      const now = Date.now();
      const idleMs = sessionIdleMs(config.env === envType.prod);
      const access = newSecret("access");
      const updated = await stores.sessions.update({
        id: grant.id,
        userId: grant.userId,
        codeHash: "",
        codeChallenge: "",
        accessTokenHash: hashSecret(access),
        accessTokenExpiresAt: new Date(now + idleMs),
        userIp: req.ip,
        lastUsedAt: new Date(now),
        lastUsedIp: req.ip,
      });
      if (!updated.success) {
        oauthError(res, "server_error", updated.error.message, 500);
        return;
      }
      res.setHeader("Cache-Control", "no-store");
      res.json({
        access_token: access,
        token_type: "Bearer",
        expires_in: Math.floor(idleMs / 1000),
        scope: grant.scope.join(" "),
      });
      return;
    }

    if (body.grant_type === "refresh_token") {
      // Issued before tool tokens became one token each: log in again
      oauthError(
        res,
        "invalid_grant",
        "Tool tokens aren't refreshed any more: log in again",
      );
      return;
    }

    oauthError(res, "unsupported_grant_type", "authorization_code");
  };

/** RFC 7009: ends the tool login a token is of. Always 200 */
export const revokeToolToken =
  (config: ServerConfig) =>
  async (req: Request, res: Response): Promise<void> => {
    const token = str((req.body as Record<string, unknown> | undefined)?.token);
    if (token != null) {
      const found = await config.stores.sessions.byAccessTokenHash(
        hashSecret(token),
      );
      if (found.success && isToolLogin(found.value)) {
        const login = await config.stores.sessions.getById(found.value.id);
        if (login.success && isToolLogin(login.value)) {
          await endQuietly(config, login.value);
        }
      }
    }
    res.status(200).json({});
  };

/** The user's tool logins in use (pending and run-out ones left out) */
export const listToolGrants = createRestHandler(
  {},
  async ({ userId, stores, res }) => {
    const mine = sendResult(res, await stores.sessions.of(userId));
    if (mine === null) return;
    res.json(
      mine.filter(inUse).map((g) => ({
        id: g.id,
        clientId: g.clientId,
        clientName: clientLabel(g.clientId),
        scopes: g.scope,
        apps: g.apps ?? { except: [] },
        createdAt: g.created,
        expiresAt: g.accessTokenExpiresAt,
        lastUsedAt: g.lastUsedAt,
        lastUsedIp: g.lastUsedIp,
      })),
    );
  },
);

/** The user's tool login, or 404 */
async function myGrant(
  config: ServerConfig,
  userId: string,
  res: Response,
  grantId: string,
): Promise<ToolLogin | null> {
  const found = await config.stores.sessions.getById(grantId);
  if (!found.success) {
    res.status(500).json({ message: found.error.message });
    return null;
  }
  const login = found.value;
  if (login == null || !inUse(login) || login.userId !== userId) {
    res.status(404).json({ message: "Grant does not exist" });
    return null;
  }
  return login;
}

/** Which apps the grant reaches: `{ apps: { only } | { except } }` */
export const updateToolGrant = createRestHandler(
  {},
  async ({ userId, config, req, res }) => {
    const grant = await myGrant(config, userId, res, req.params.grantId!);
    if (grant === null) return;
    const apps = parseAppSelection((req.body as { apps?: unknown })?.apps);
    if (apps == null) {
      res
        .status(400)
        .json({ message: "apps: { only: [ids] } or { except: [ids] }" });
      return;
    }
    const updated = await config.stores.sessions.update({
      id: grant.id,
      userId,
      apps,
    });
    if (sendResult(res, updated) === null) return;
    // Its sockets connect again, checked against the apps it reaches now
    await closeRevoked(config, { userId, sessionId: grant.id });
    const ended = await endAppTokens(config, userId, {
      grantId: grant.id,
      apps,
    });
    if (sendResult(res, ended) === null) return;
    res.json({ id: grant.id, apps });
  },
);

/**
 * Deprecated: a tool's token connects to the socket itself (`auth.appId`).
 * A tool's token (a data scope) for an app token: as the user, in an app
 * they manage, for minutes, never extended. Each use checks the tool's
 * login (tools/grant-check.ts); `data:read` alone reads only (tools/events.ts).
 */
export const toolAppToken = createRestHandler(
  {},
  async ({ userId, stores, config, req, res }) => {
    const grant = req.toolGrant!;
    const appId = req.params.appId!;
    const refusal = config.watchdog.inc(rateLimitNames.toolSwap, userId, appId);
    if (refusal) {
      refuse(res, refusal);
      return;
    }
    const manages = sendResult(res, await managesAppId(stores, appId, userId));
    if (manages === null) return;
    if (!manages) {
      res.status(403).json({ message: toolDataMessage });
      return;
    }
    const now = Date.now();
    // Nothing else deletes them: they're never refreshed
    const swept = await stores.sessions.deleteOf(userId, {
      toolGrantId: grant.id,
      accessTokenExpiresAt: { $lt: new Date(now).toISOString() },
    });
    if (sendResult(res, swept) === null) return;
    const write = grant.scope.includes("data:write");
    const accessToken = randomBytes(20).toString("hex");
    const expiresAt = Math.min(
      now + APP_TOKEN_TTL_MS,
      new Date(grant.accessTokenExpiresAt!).getTime(),
    );
    const inserted = await stores.sessions.insert({
      userId,
      appId,
      accessTokenHash: hashSecret(accessToken),
      accessTokenExpiresAt: new Date(expiresAt),
      scope: [write ? "data:write" : "data:read"],
      userIp: req.ip,
      created: new Date(now),
      toolGrantId: grant.id,
      readOnly: !write,
    });
    if (sendResult(res, inserted) === null) return;
    res.setHeader("Cache-Control", "no-store");
    // RFC 9745: connect to the socket with the tool token instead
    res.setHeader("Deprecation", "true");
    res.json({
      access_token: accessToken,
      token_type: "Bearer",
      expires_in: Math.floor((expiresAt - now) / 1000),
      scope: write ? "data:write" : "data:read",
      // The API the app token is for, as in /oauth2/token
      ...(config.publicUrl?.() != null && { api_uri: config.publicUrl() }),
    });
  },
);

export const deleteToolGrant = createRestHandler(
  {},
  async ({ userId, config, req, res }) => {
    const grant = await myGrant(config, userId, res, req.params.grantId!);
    if (grant === null) return;
    if (sendResult(res, await endToolLogin(config, grant)) === null) return;
    res.status(204).end();
  },
);

/** RFC 8414 metadata, for tools that discover the endpoints */
export const toolAuthServerMetadata =
  (config: ServerConfig) =>
  (req: Request, res: Response, _next: NextFunction): void => {
    const url = serverUrl(config, req);
    res.json({
      issuer: url,
      authorization_endpoint: `${url}/connect`,
      token_endpoint: `${url}/api/v1/tools/token`,
      revocation_endpoint: `${url}/api/v1/tools/revoke`,
      response_types_supported: ["code"],
      grant_types_supported: ["authorization_code"],
      code_challenge_methods_supported: ["S256"],
      token_endpoint_auth_methods_supported: ["none"],
      revocation_endpoint_auth_methods_supported: ["none"],
      authorization_response_iss_parameter_supported: true,
      // MCP clients name themselves with a metadata document URL (tools/cimd.ts)
      client_id_metadata_document_supported: true,
      scopes_supported: toolScopes,
    });
  };

/** RFC 9728: where MCP clients find how to get a token for /mcp */
export const mcpResourceMetadata =
  (config: ServerConfig) =>
  (req: Request, res: Response): void => {
    const url = serverUrl(config, req);
    res.json({
      resource: url + mcpPath,
      authorization_servers: [url],
      scopes_supported: toolScopes,
      bearer_methods_supported: ["header"],
      resource_name: "Bazaar",
    });
  };

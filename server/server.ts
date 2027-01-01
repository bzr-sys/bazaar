import {
  isPeer,
  peerApiPath,
  peerCallsRouter,
  peerDataAt,
} from "./peer/peer.ts";
import {
  CACHE_MS,
  endFormerPeersLogins,
  registryClient,
  registryPeers,
} from "./peer/registry.ts";
import { peerLoginRouter, providerMetadata } from "./peer/provider.ts";
import { userCalls } from "./peer/users.ts";
import { appCalls } from "./peer/apps.ts";
import { contactCalls } from "./peer/contacts.ts";
import { notificationCalls } from "./peer/notifications.ts";
import { grantCalls } from "./peer/grants.ts";
import { retryCopies, RETRY_COPY_MS, teamCalls } from "./peer/teams.ts";
import { retryCloses, RETRY_CLOSE_MS } from "./peer/home.ts";
import express from "express";
import { pinoHttp } from "pino-http";
import cors from "cors";
import jwt from "jsonwebtoken";
import { serveSites } from "./middleware/sites.ts";
import history from "connect-history-api-fallback";
import http from "http";
import { Server } from "socket.io";

import { sessionIdleMs, touchSession, touchStepMs } from "./oauth2/model.ts";
import type { SessionStore } from "./bazaar/types.ts";
import {
  issuerKeys,
  jwks,
  jwksPath,
  serverKey,
  serverId,
  serverTokenLogin,
  endedLogins,
} from "./oauth2/signed.ts";
import { getDbName } from "./db/names.ts";
import { oauth2Router } from "./routes/oauth2.ts";
import { userRouter } from "./routes/users.ts";
import { contactRouter } from "./routes/contacts.ts";
import { connectionRequestRouter } from "./routes/connection_requests.ts";
import { appRouter } from "./routes/apps.ts";
import { databaseRouter, downloadLinkRouter } from "./routes/databases.ts";
import { sessionRouter } from "./routes/sessions.ts";
import { toolRouter } from "./routes/tools.ts";
import {
  mcpPath,
  mcpResourceMetadata,
  toolAuthServerMetadata,
} from "./controllers/tools.ts";
import { mcpRouter } from "./routes/mcp.ts";
import { appAuthorizationRouter } from "./routes/app_authorizations.ts";
import { loginRouter } from "./routes/login.ts";
import { workosAuthRouter } from "./routes/workos-auth.ts";
import { errorHandler } from "./middleware/error.ts";
import { authenticateSocket } from "./middleware/auth.ts";
import { ioEvents } from "./routes/api.ts";
import type { BazaarSocket } from "./types/api.ts";
import { linkRouter } from "./routes/links.ts";
import { envType } from "./utils/names.ts";
import { httpLogger, httpLogSerializers } from "./logger.ts";
import {
  httpRequestDuration,
  httpRequestsTotal,
  routeLabel,
  socketConnectionsActive,
} from "./metrics.ts";
import { notificationRouter } from "./routes/notifications.ts";
import { organizationRouter } from "./routes/organizations.ts";
import { teamRouter } from "./routes/teams.ts";
import { listingRouter, profileRouter } from "./routes/profiles.ts";
import { sdkRouter } from "./routes/sdk.ts";
import { auditLogRouter } from "./routes/audit-logs.ts";
import { auditMiddleware } from "./middleware/audit.ts";
import {
  cspHeader,
  cspReportPath,
  cspReportRouter,
  dashboardCsp,
} from "./middleware/csp.ts";

// ServerConfig now lives in types/config.ts — re-export for consumers
export type { ServerConfig } from "./types/config.ts";
import type { ServerConfig } from "./types/config.ts";
import { nodeApiPath } from "./node/calls.ts";
import { nodeCallsRouter } from "./node/main.ts";
import { elsewhere, nodeSideRouter } from "./node/node.ts";

/** setTimeout's longest delay; an expiry further off waits in steps */
const MAX_TIMEOUT_MS = 2 ** 31 - 1;

/**
 * Tokens are checked when connecting: this ends a connection that outlives
 * its token. An open connection is use: its app login is extended when due
 * (model.ts `touchSession`) while its session still exists, so it ends when
 * revoked even if it missed the revoke.
 */
export function closeAtExpiry(
  socket: BazaarSocket,
  sessions: SessionStore,
  idleMs: number,
): void {
  // A server token's login is at its issuer: the app sends a new token
  // (`v1:serverToken:renew`), which moves the expiry
  const slides = socket.sessionId != null && socket.serverToken !== true;
  let timer: NodeJS.Timeout | undefined;
  let ended = false;
  // A socket told to disconnect wouldn't try again, and find out its token ended
  const close = () => socket.conn.close();
  const extend = async () => {
    const found = await sessions.getById(socket.sessionId!);
    if (ended) return;
    const session = found.success ? found.value : null;
    // Gone (revoked) or unreadable: reconnecting checks the token
    if (session == null) return close();
    const ends =
      touchSession(sessions, session, idleMs) ?? session.accessTokenExpiresAt;
    if (ends == null || new Date(ends).getTime() <= Date.now()) return close();
    socket.accessTokenExpiresAt = new Date(ends);
    wait();
  };
  const wait = () => {
    const expiresAt = new Date(socket.accessTokenExpiresAt).getTime();
    if (Number.isNaN(expiresAt)) return;
    const due = slides ? expiresAt - idleMs + touchStepMs(idleMs) : expiresAt;
    const left = due - Date.now();
    if (left <= 0) {
      if (slides) void extend();
      else close();
      return;
    }
    timer = setTimeout(wait, Math.min(left, MAX_TIMEOUT_MS));
    timer.unref();
  };
  wait();
  socket.on("disconnect", () => {
    ended = true;
    clearTimeout(timer);
  });
}

export const server = function (config: ServerConfig): http.Server {
  const idleMs = sessionIdleMs(config.env === envType.prod);
  if (config.serverKey == null) {
    const key = serverKey();
    if (!key.success) throw key.error;
    config.serverKey = key.value;
  }
  const ownKey = config.serverKey;
  // A data node takes server tokens its main server issued, and no others
  const node = config.node;
  if (node != null) {
    config.trustsIssuer ??= (iss) => iss === serverId(node.main);
  }
  // Peers: by default, the registry's active backends (peer/registry.ts)
  if (node == null) {
    config.acceptsPeer ??= registryPeers(config);
    config.registry ??= registryClient(config);
  }
  // Peers: their server tokens for their own users (oauth2/signed.ts), and
  // the data of owners they keep
  if (config.acceptsPeer != null) {
    const trusts = config.trustsIssuer;
    config.trustsIssuer = async (iss) =>
      (await trusts?.(iss)) === true || (await isPeer(config, iss));
    const dataAt = config.getDataLocation;
    config.getDataLocation = async (opts) =>
      (await dataAt(opts)) ?? (await peerDataAt(config, opts.ownerId));
  }
  config.issuerKeys ??= issuerKeys(() => ({
    iss: config.publicUrl?.(),
    key: ownKey,
  }));
  /*
   * Bazaar App
   */
  const app = express();

  // A reverse proxy is one hop in front of deployments. Tests and local
  // dev connect directly, so they keep Express's default (socket address).
  if (config.env === envType.prod) {
    app.set("trust proxy", 1);
  }
  app.disable("x-powered-by");

  // No includeSubDomains: not every subdomain is known to serve HTTPS
  app.use((req, res, next) => {
    if (req.secure) {
      res.setHeader("Strict-Transport-Security", "max-age=31536000");
    }
    next();
  });

  app.use(
    pinoHttp({
      logger: httpLogger,
      serializers: httpLogSerializers,
      autoLogging: {
        ignore: (req) =>
          req.url === "/health" ||
          req.url === "/version" ||
          req.url === "/metrics",
      },
    }),
  );

  // HTTP timing metrics
  app.use((req, res, next) => {
    const start = process.hrtime.bigint();
    res.on("finish", () => {
      // A throw here is uncaught: it would end the process
      try {
        const durationSec = Number(process.hrtime.bigint() - start) / 1e9;
        const labels = {
          method: req.method,
          route: routeLabel(req),
          status_code: String(res.statusCode),
        };
        httpRequestDuration.observe(labels, durationSec);
        httpRequestsTotal.inc(labels);
      } catch (e) {
        httpLogger.error({ err: e }, "Request metrics failed");
      }
    });
    next();
  });

  // Apps' static sites, on their own hosts: before CORS, the API and the dashboard
  if (config.sitesDomain != null) app.use(serveSites(config));

  app.use(cors());

  httpLogger.info(
    { env: config.env, version: config.version },
    "Server starting",
  );
  app.get("/version", (req, res) => {
    res.send(config.version);
    return;
  });
  app.get("/health", (req, res) => {
    res.status(200).json({ status: "ok", version: config.version });
    return;
  });
  // Served on METRICS_PORT only (metricsApp); not the dashboard either
  app.get("/metrics", (_req, res) => {
    res.status(404).end();
  });

  // A deployment's own routes
  config.extensions?.root?.(app);

  // Server tokens' public keys (oauth2/signed.ts)
  app.get(jwksPath, (_req, res) => {
    res.setHeader("Cache-Control", "public, max-age=300");
    res.json(jwks(ownKey));
  });

  // Data nodes' calls (node/main.ts)
  app.use(
    nodeApiPath,
    node == null ? nodeCallsRouter(config) : nodeSideRouter(config),
  );
  // Peers' calls, and this server as their OpenID provider (peer/)
  if (node == null) {
    // A former peer's users' logins end (its removal missed, or at start)
    void endFormerPeersLogins(config);
    setInterval(() => void endFormerPeersLogins(config), CACHE_MS).unref();
    // Peers that didn't take a user's logins ending are asked again
    setInterval(() => void retryCloses(config), RETRY_CLOSE_MS).unref();
    setInterval(() => void retryCopies(config), RETRY_COPY_MS).unref();
    app.use(
      peerApiPath,
      peerCallsRouter(
        config,
        userCalls(config),
        appCalls(config),
        contactCalls(config),
        notificationCalls(config),
        grantCalls(config),
        teamCalls(config),
      ),
    );
    app.get("/.well-known/openid-configuration", providerMetadata(config));
  }

  // RFC 8414: where tools get a grant (controllers/tools.ts)
  app.get(
    "/.well-known/oauth-authorization-server",
    toolAuthServerMetadata(config),
  );
  // RFC 9728, and the MCP tools it's for (routes/mcp.ts)
  for (const path of ["", mcpPath]) {
    app.get(
      `/.well-known/oauth-protected-resource${path}`,
      mcpResourceMetadata(config),
    );
  }
  // A data node serves only the context API: socket and files REST
  if (node == null) app.use(mcpPath, mcpRouter(config));

  app.use(
    history({
      rewrites: [
        // API requests (e.g. SDK fetches with `Accept: */*`) are not SPA routes
        {
          from: /^\/(api|sdk-api)\//,
          to: (context) => context.parsedUrl.path ?? "/",
        },
        // Allow for dots in profile URLs
        { from: /\/p\/.*/, to: "/index.html" },
      ],
    }) as unknown as express.RequestHandler,
  );
  app.use(express.urlencoded({ extended: false }));

  // Routes
  const api = express.Router();
  api.use(express.json());
  api.use(auditMiddleware(config, "rest"));
  // First: a deployment's routes may answer before core's
  config.extensions?.api?.(api);
  api.use("/users", userRouter(config));
  api.use("/contacts", contactRouter(config));
  api.use("/organizations", organizationRouter(config));
  api.use("/teams", teamRouter(config));
  api.use("/connection_requests", connectionRequestRouter(config));
  api.use("/notifications", notificationRouter(config));
  api.use("/apps", appRouter(config));
  api.use("/databases", databaseRouter(config));
  api.use("/download-links", downloadLinkRouter(config));
  api.use("/sessions", sessionRouter(config));
  api.use("/tools", toolRouter(config));
  api.use("/app_authorizations", appAuthorizationRouter(config));
  api.use("/links", linkRouter(config)); // Handle links
  api.use("/oauth2", oauth2Router(config));
  api.use("/profiles", profileRouter(config));
  api.use("/listings", listingRouter(config));
  api.use("/", loginRouter(config));
  api.use("/peer-login", peerLoginRouter(config));
  api.use("/auth", workosAuthRouter(config));
  api.use("/audit-logs", auditLogRouter(config));

  app.use(cspReportPath, cspReportRouter());
  if (node == null) app.use("/api/v1", api);
  app.use("/sdk-api/v1", sdkRouter(config));
  // After the API: static would stat the frontend dir for every API request
  const csp = dashboardCsp(config.extensions?.csp);
  if (node == null) {
    app.use(
      express.static(config.frontendDir, {
        setHeaders: (res, path) => {
          if (!path.endsWith(".html")) return;
          res.setHeader(cspHeader, csp);
          // No other site may frame a page and trick the user into clicking Allow
          // or Buy. Not frame-ancestors: browsers ignore it in a report-only CSP
          res.setHeader("X-Frame-Options", "DENY");
        },
      }),
    );
  }
  app.use(errorHandler());

  /*
   * Bazaar API
   */
  const server = http.createServer(app);
  const io = new Server(server, {
    cors: {
      origin: true,
    },
  });
  io.use((socket, next) => {
    void authenticateSocket(
      config.stores,
      config.appData,
      getDbName,
      idleMs,
      (token) => serverTokenLogin(config, token),
      {
        node,
        ownDataAt: async (userId) => {
          const at = await config.getDataLocation({ ownerId: userId });
          return elsewhere(config, at) ? at : undefined;
        },
      },
    )(socket, next);
  });
  config.extensions?.socket?.(io);
  const ended = (config.endedLogins = endedLogins());
  io.on("connection", (socket) => {
    const s = socket as BazaarSocket;
    void socket.join(`user:${s.userId}`);
    // Its login ended while it connected, before it was in the room
    if (s.serverToken === true) {
      const token = (socket.handshake.auth as { token: string }).token;
      const { iat } = jwt.decode(token) as { iat: number };
      if (ended.has({ sub: s.userId, app: s.appId, sid: s.sessionId!, iat })) {
        socket.conn.close();
        return;
      }
    }
    socketConnectionsActive.inc();
    socket.on("disconnect", () => socketConnectionsActive.dec());
    closeAtExpiry(socket as BazaarSocket, config.stores.sessions, idleMs);
  });
  // Drops the connection: a socket the server disconnects doesn't come back,
  // one that lost its connection does, and hears how the move went
  const disconnect = (socketIds: Iterable<string>) => {
    for (const id of socketIds) io.sockets.sockets.get(id)?.conn.close();
  };
  config.disconnectSockets = disconnect;
  config.disconnectUser = (userId) => {
    disconnect(io.sockets.adapter.rooms.get(`user:${userId}`) ?? []);
  };
  config.disconnectRevoked = ({ userId, appId, sessionId }) => {
    // Their server tokens, which the SDK would reconnect with
    ended.add({ userId, appId, sessionId });
    const ids = [...(io.sockets.adapter.rooms.get(`user:${userId}`) ?? [])];
    disconnect(
      ids.filter((id) => {
        const socket = io.sockets.sockets.get(id) as unknown as
          BazaarSocket | undefined;
        if (socket == null) return false;
        if (appId !== undefined && socket.appId !== appId) return false;
        return sessionId === undefined || socket.sessionId === sessionId;
      }),
    );
  };
  io.on("connection", ioEvents(config) as (socket: unknown) => void);

  return server;
};

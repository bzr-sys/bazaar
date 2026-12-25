import express from "express";
import type { Request } from "express";
import {
  Registry,
  Counter,
  Histogram,
  Gauge,
  collectDefaultMetrics,
} from "prom-client";
import { logger } from "./logger.ts";

export const register = new Registry();

collectDefaultMetrics({ register });

/**
 * A request's route as its template (`/api/v1/apps/:appId`), so IDs don't
 * become labels. Requests no route answered (refused before routing,
 * static files, scanners) share one label.
 */
export function routeLabel(req: Request): string {
  const route = (req.route as { path?: unknown } | undefined)?.path;
  // No baseUrl: the request fell out of every router (a route that matched
  // passed it on with next()), so no route answered it
  if (typeof route !== "string" || req.baseUrl === undefined) {
    return "unmatched";
  }
  // Params of a mount (`/:teamId/permissions`) are in baseUrl as values
  const base = req.baseUrl
    .split("/")
    .map((segment) => {
      const param = Object.entries(req.params ?? {}).find(
        ([, value]) => value === segment,
      );
      return segment !== "" && param != null ? `:${param[0]}` : segment;
    })
    .join("/");
  return base + route;
}

/**
 * `/metrics`, on its own port: the proxy routes only the app's port, so
 * only Prometheus on the internal network reaches it.
 */
export function metricsApp(): express.Express {
  const app = express();
  app.get("/metrics", async (_req, res) => {
    res.set("Content-Type", register.contentType);
    res.end(await register.metrics());
  });
  return app;
}

// HTTP metrics
export const httpRequestDuration = new Histogram({
  name: "http_request_duration_seconds",
  help: "Duration of HTTP requests in seconds",
  labelNames: ["method", "route", "status_code"] as const,
  buckets: [0.01, 0.05, 0.1, 0.25, 0.5, 1, 2.5, 5, 10],
  registers: [register],
});

export const httpRequestsTotal = new Counter({
  name: "http_requests_total",
  help: "Total number of HTTP requests",
  labelNames: ["method", "route", "status_code"] as const,
  registers: [register],
});

// Socket.IO metrics
export const socketConnectionsActive = new Gauge({
  name: "socketio_connections_active",
  help: "Number of active Socket.IO connections",
  registers: [register],
});

export const rateLimitExceededTotal = new Counter({
  name: "rate_limit_exceeded_total",
  help: "Calls over a rate limit, refused in mode enforce and only logged in mode log",
  labelNames: ["limit", "mode"] as const,
  registers: [register],
});

/** Per user, app and owner: the `bytes_served` table */
export const bytesServedTotal = new Counter({
  name: "bytes_served_total",
  help: "File bytes served by downloads",
  registers: [register],
});

export const socketEventsTotal = new Counter({
  name: "socketio_events_total",
  help: "Total number of Socket.IO events processed",
  labelNames: ["event"] as const,
  registers: [register],
});

/** Problems someone should look at, by where they came from. Details in the logs */
export const errorsTotal = new Counter({
  name: "bazaar_errors_total",
  help: "Errors that need a look: 500s and failed background work, by source",
  labelNames: ["source"] as const,
  registers: [register],
});

/**
 * Logs an error of `source` and counts it in `bazaar_errors_total`. The
 * source's count starts at 0 here, so the first error is an increase.
 */
export function errorReporter(
  source: string,
  log: Pick<typeof logger, "error"> = logger,
): (message: string, err?: unknown) => void {
  errorsTotal.inc({ source }, 0);
  return (message, err) => {
    errorsTotal.inc({ source });
    log.error({ source, err }, message);
  };
}

export const usersCreatedTotal = new Counter({
  name: "bazaar_users_created_total",
  help: "Users who signed up",
  registers: [register],
});

export const orgsCreatedTotal = new Counter({
  name: "bazaar_orgs_created_total",
  help: "Organizations created",
  registers: [register],
});

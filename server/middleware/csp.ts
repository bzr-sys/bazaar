import express from "express";
import type { Request, Response } from "express";

import { httpLogger } from "../logger.ts";

/**
 * Report-only until a week passes without reports from real use. Then flip
 * to true: the browser blocks what it now only reports.
 */
export const enforceCsp = false;

export const cspHeader = enforceCsp
  ? "Content-Security-Policy"
  : "Content-Security-Policy-Report-Only";

export const cspReportPath = "/api/v1/csp-report";

/** Sources a deployment adds to the dashboard's policy */
export interface CspSources {
  script?: string[];
  connect?: string[];
  img?: string[];
  frame?: string[];
}

/** SDKs up to 1.5 open these in an iframe; later ones open popups */
const framedPages = ["/m/social", "/m/org"];

/**
 * Whether another site may show this page in a frame, where it could trick
 * the user into clicking Allow or Buy. Refused on every page but those two,
 * not only on the ones with such a button: the router also takes /CONNECT,
 * and moves between pages without asking the server.
 * X-Frame-Options, since browsers ignore a report-only frame-ancestors.
 */
export function mayBeFramed(url: string): boolean {
  return framedPages.includes(url.split("?")[0]!);
}

/** The dashboard's policy, plus what a deployment adds */
export function dashboardCsp(extra: CspSources = {}): string {
  return [
    "default-src 'self'",
    ["script-src 'self'", ...(extra.script ?? [])].join(" "),
    "style-src 'self'",
    ["img-src 'self' data:", ...(extra.img ?? [])].join(" "),
    ["connect-src 'self'", ...(extra.connect ?? [])].join(" "),
    ...(extra.frame != null ? [`frame-src ${extra.frame.join(" ")}`] : []),
    "object-src 'none'",
    "base-uri 'self'",
    `report-uri ${cspReportPath}`,
  ].join("; ");
}

const maxLogged = 2000;

/**
 * POST /api/v1/csp-report — browsers send violations here. No login: logged
 * as received, cut to 2000 characters, bodies over 16 KB refused.
 */
export function cspReportRouter(): express.Router {
  const router = express.Router();
  router.post(
    "/",
    express.json({
      type: ["application/csp-report", "application/json"],
      limit: "16kb",
    }),
    (req: Request, res: Response) => {
      const report = JSON.stringify(req.body ?? null).slice(0, maxLogged);
      httpLogger.warn({ report }, "CSP violation");
      res.status(204).end();
    },
  );
  return router;
}

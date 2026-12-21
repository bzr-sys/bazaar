import type { ToolGrant } from "../bazaar/types.ts";

// Augment Express Request to include user property set by auth middleware
declare global {
  namespace Express {
    interface Request {
      user?: string;
      /** The dashboard login whose token authenticated the request */
      sessionId?: string;
      /** The tool's login whose token authenticated the request */
      tokenId?: string;
      /** That login, as read for this request */
      toolGrant?: ToolGrant;
    }
  }
}

// Express 5 types params as string | string[] to support wildcard routes.
// This codebase only uses named :params (never *wildcards), so narrow to string.
export type { Response, NextFunction } from "express";
export type Request = import("express").Request<Record<string, string>>;

import type { RequestHandler } from "express";
import type { ServerConfig } from "../types/index.ts";

/**
 * A deployment's `atOwner` for the org or team (or a new team's owner) that
 * `id(req)` names. Without one, or without an ID, core goes on.
 */
export function atOwner(
  config: ServerConfig,
  id: (req: Parameters<RequestHandler>[0]) => unknown,
): RequestHandler {
  return (req, res, next) => {
    const hook = config.extensions?.atOwner;
    const ownerId = id(req);
    if (hook == null || typeof ownerId !== "string" || ownerId === "") {
      next();
      return;
    }
    void hook(ownerId, req, res, next);
  };
}

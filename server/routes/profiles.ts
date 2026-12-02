import type { ServerConfig } from "../types/index.ts";
import express from "express";

import { getHandle } from "../controllers/profiles.ts";
import { getListingIcon } from "../controllers/listings.ts";

export const profileRouter = (config: ServerConfig): express.Router => {
  const router = express.Router();
  router.get("/handle/:handle", getHandle(config));
  return router;
};

/** Public files of app listings */
export const listingRouter = (config: ServerConfig): express.Router => {
  const router = express.Router();
  router.get("/:appId/:sha", getListingIcon(config));
  return router;
};

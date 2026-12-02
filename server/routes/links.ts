import type { ServerConfig } from "../types/index.ts";
import express from "express";

import { authenticate } from "../middleware/auth.ts";
import { getLink, activateLink } from "../controllers/links.ts";

export const linkRouter = (config: ServerConfig): express.Router => {
  const router = express.Router();
  router.get("/:linkId", getLink(config));
  router.put("/:linkId", authenticate(config), activateLink(config));
  return router;
};

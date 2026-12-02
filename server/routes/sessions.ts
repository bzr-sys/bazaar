import type { ServerConfig } from "../types/index.ts";
import express from "express";

import { authenticate } from "../middleware/auth.ts";
import { listSessions, deleteSessions } from "../controllers/sessions.ts";

export const sessionRouter = (config: ServerConfig): express.Router => {
  const router = express.Router();
  router.use(authenticate(config));
  router.get("/", listSessions(config));
  router.delete("/:sessionId", deleteSessions(config));
  return router;
};

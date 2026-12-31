import type { ServerConfig } from "../types/index.ts";
import express from "express";

import { authenticate } from "../middleware/auth.ts";
import {
  listConnectionRequests,
  deleteConnectionRequest,
} from "../controllers/connection_requests.ts";

export const connectionRequestRouter = (
  config: ServerConfig,
): express.Router => {
  const router = express.Router();
  router.use(authenticate(config, { atHome: true }));
  router.get("/", listConnectionRequests(config));
  router.delete("/:requestId", deleteConnectionRequest(config));
  return router;
};

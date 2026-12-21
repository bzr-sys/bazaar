import express from "express";

import {
  authorize,
  token,
  getApp,
  getAppAuthorization,
} from "../controllers/oauth2.ts";
import { authenticate } from "../middleware/auth.ts";
import type { ServerConfig } from "../types/index.ts";

export const oauth2Router = (config: ServerConfig): express.Router => {
  const router = express.Router();

  router.get("/app/:appId", getApp(config));
  router.get(
    "/app_authorization/:appId",
    authenticate(config),
    getAppAuthorization(config),
  );
  router.post("/authorize", authenticate(config), authorize(config));
  router.post("/token", token(config)); // Sends back token, used by bazaar-js

  return router;
};

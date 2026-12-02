import express from "express";
import type OAuth2Server from "@node-oauth/oauth2-server";

import {
  authorize,
  token,
  getApp,
  getAppAuthorization,
} from "../controllers/oauth2.ts";
import { authenticate } from "../middleware/auth.ts";
import type { ServerConfig } from "../types/index.ts";

export const oauth2Router = (
  config: ServerConfig,
  server: OAuth2Server,
): express.Router => {
  const router = express.Router();

  router.get("/app/:appId", getApp(config));
  router.get(
    "/app_authorization/:appId",
    authenticate(config),
    getAppAuthorization(config),
  );
  router.post("/authorize", authenticate(config), authorize(config, server));
  router.post("/token", token(config, server)); // Sends back token, used by bazaar-js

  return router;
};

import type { ServerConfig } from "../types/index.ts";
import express from "express";

import { authenticate } from "../middleware/auth.ts";
import {
  listAppAuthorizations,
  deleteAppAuthorizations,
} from "../controllers/app_authorizations.ts";

export const appAuthorizationRouter = (
  config: ServerConfig,
): express.Router => {
  const router = express.Router();
  router.use(authenticate(config));
  router.get("/", listAppAuthorizations(config));
  router.delete("/:authorizationId", deleteAppAuthorizations(config));

  return router;
};

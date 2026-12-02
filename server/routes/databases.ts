import type { ServerConfig } from "../types/index.ts";
import express from "express";

import { authenticate } from "../middleware/auth.ts";
import {
  listDatabases,
  deleteDatabase,
  downloadDatabase,
} from "../controllers/databases.ts";

export const databaseRouter = (config: ServerConfig): express.Router => {
  const router = express.Router();
  router.use(authenticate(config));
  router.get("/", listDatabases(config));
  router.get("/:databaseName", downloadDatabase(config));
  router.delete("/:databaseName", deleteDatabase(config));
  return router;
};

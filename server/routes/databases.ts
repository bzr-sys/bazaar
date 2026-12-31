import type { ServerConfig } from "../types/index.ts";
import express from "express";

import { authenticate } from "../middleware/auth.ts";
import {
  listDatabases,
  deleteDatabase,
  downloadDatabase,
  downloadDatabaseFiles,
  createDownloadLink,
} from "../controllers/databases.ts";

export const databaseRouter = (config: ServerConfig): express.Router => {
  const router = express.Router();
  // Downloads take a download link too (utils/download-link.ts)
  const download = authenticate(config, { link: true });
  router.get("/:databaseName", download, downloadDatabase(config));
  router.get("/:databaseName/files", download, downloadDatabaseFiles(config));
  router.use(authenticate(config));
  router.get("/", listDatabases(config));
  router.delete("/:databaseName", deleteDatabase(config));
  return router;
};

/** Download links for the dashboard's exports */
export const downloadLinkRouter = (config: ServerConfig): express.Router => {
  const router = express.Router();
  router.post("/", authenticate(config), createDownloadLink(config));
  return router;
};

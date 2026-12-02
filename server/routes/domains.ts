import type { ServerConfig } from "../types/index.ts";
import express from "express";

import {
  addDomain,
  checkDomainStatus,
  listDomains,
  removeDomain,
} from "../controllers/domains.ts";

export const domainRouter = (config: ServerConfig): express.Router => {
  const router = express.Router({ mergeParams: true });
  router.get("/", listDomains(config));
  router.post("/", addDomain(config));
  router.get("/:domainId", checkDomainStatus(config));
  router.delete("/:domainId", removeDomain(config));
  return router;
};

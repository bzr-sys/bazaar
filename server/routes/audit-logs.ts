import type { ServerConfig } from "../types/index.ts";
import express from "express";

import { authenticate } from "../middleware/auth.ts";
import { atOwner } from "../middleware/owner.ts";
import { getOrgAuditLogs } from "../controllers/audit-logs.ts";

export const auditLogRouter = (config: ServerConfig): express.Router => {
  const router = express.Router();
  router.use(authenticate(config));
  router.get(
    "/org/:orgId",
    atOwner(config, (req) => req.params.orgId),
    getOrgAuditLogs(config),
  );
  return router;
};

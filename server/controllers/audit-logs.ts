import { limits } from "../limits/hooks.ts";
import type { AuditLogRecord } from "../types/index.ts";
import type { FilterObject } from "@bzr/bazaar-types";
import { OrderByType } from "@bzr/bazaar-types";

import { auditTableNames } from "../db/names.ts";
import { isAdmin } from "../utils/auth-checks.ts";
import { createRestHandler } from "./handler-factory.ts";

/**
 * List audit logs for an organization.
 * GET /audit-logs/org/:orgId
 *
 * Query params: startOffset, endOffset, category, actorId, event
 */
export const getOrgAuditLogs = createRestHandler(
  {},
  async ({ userId, stores, auditDb: auditTableDb, req, res }) => {
    const orgId = req.params.orgId!;

    if (!auditTableDb) {
      res.status(503).json({ message: "Audit logging is not available" });
      return;
    }

    // Verify org exists
    const orgResult = await stores.orgs.getById(orgId);
    if (!orgResult.success) {
      res.status(500).json({ message: orgResult.error.message });
      return;
    }
    if (!orgResult.value) {
      res.status(404).json({ message: "Organization not found" });
      return;
    }

    // Verify user is org admin
    if (!isAdmin(orgResult.value, userId)) {
      res
        .status(403)
        .json({ message: "Only org admins can access audit logs" });
      return;
    }

    if (!limits().orgAuditLogs(orgResult.value)) {
      res
        .status(403)
        .json({ message: "Audit logs require an active org subscription" });
      return;
    }

    // Build filter
    const filter: FilterObject = {
      orgId: orgId,
      sink: "user",
    };

    if (req.query.category != null) {
      filter.category = req.query.category as string;
    }
    if (req.query.actorId != null) {
      filter.actorId = req.query.actorId as string;
    }
    if (req.query.event != null) {
      filter.event = { $startsWith: req.query.event as string };
    }

    const startOffset =
      req.query.startOffset != null ? Number(req.query.startOffset) : undefined;
    const endOffset =
      req.query.endOffset != null ? Number(req.query.endOffset) : undefined;

    const limit =
      endOffset != null ? endOffset - (startOffset ?? 0) : undefined;
    const offset = startOffset;

    const logs = await auditTableDb.query<AuditLogRecord>(
      auditTableNames.audit_logs,
      {
        where: filter,
        orderBy: { ts: OrderByType.DESC },
        limit,
        offset,
      },
    );

    if (!logs.success) {
      res.status(500).json({ message: logs.error.message });
      return;
    }

    res.json({ data: logs.value });
  },
);

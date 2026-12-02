import type { TableDB } from "../db/table/types.ts";
import type { AuditLogConfig } from "../types/config.ts";
import { auditTableNames } from "../db/names.ts";

/**
 * Creates a job that deletes expired audit log rows from the audit CollectionDB.
 * Only deletes rows that have already been offloaded to cold storage.
 */
export function cleanupAuditLogs(
  auditTableDb: TableDB,
  config: AuditLogConfig,
): () => Promise<void> {
  return async () => {
    // Collect known retention tiers
    const retentionTiers = new Set([7, 30, config.internalRetentionDays]);

    for (const days of retentionTiers) {
      const cutoff = new Date(
        Date.now() - days * 24 * 60 * 60 * 1000,
      ).toISOString();

      await auditTableDb.deleteWhere(auditTableNames.audit_logs, {
        where: {
          retentionDays: days,
          offloaded: true,
          ts: { $lt: cutoff },
        },
      });
    }
  };
}

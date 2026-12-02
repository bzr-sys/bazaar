import type { TableDB } from "../db/table/types.ts";
import type { BlobStore } from "../blob/types.ts";
import type { AuditLogRecord } from "../types/db-records.ts";
import { auditTableNames } from "../db/names.ts";

/**
 * Creates a job that offloads audit log rows to cold storage (S3/disk) as JSONL files.
 * Groups logs by entity (orgId or actorId) and date, one file per entity per day.
 */
export function offloadAuditLogs(
  auditTableDb: TableDB,
  blobStore: BlobStore,
): () => Promise<void> {
  return async () => {
    const oneHourAgo = new Date(Date.now() - 60 * 60 * 1000).toISOString();

    // Get rows not yet offloaded and older than 1 hour
    const result = await auditTableDb.query<AuditLogRecord>(
      auditTableNames.audit_logs,
      {
        where: {
          offloaded: false,
          ts: { $le: oneHourAgo },
        },
      },
    );

    if (!result.success || result.value.length === 0) return;

    // Group by entity + date
    const groups = new Map<string, AuditLogRecord[]>();
    for (const row of result.value) {
      const entityId = row.orgId ?? row.actorId;
      const date = row.ts.substring(0, 10); // YYYY-MM-DD
      const key = `${entityId}/${date}`;
      let group = groups.get(key);
      if (!group) {
        group = [];
        groups.set(key, group);
      }
      group.push(row);
    }

    // Append to JSONL files in blob store
    for (const [key, rows] of groups) {
      const blobKey = `audit-logs/${key}.jsonl`;
      const newLines = rows.map((r) => JSON.stringify(r)).join("\n") + "\n";

      // Read existing file if any
      const existing = await blobStore.get(blobKey);
      const content = existing
        ? Buffer.concat([existing.data, Buffer.from(newLines)])
        : Buffer.from(newLines);

      await blobStore.put(blobKey, content, "application/x-ndjson");

      // Mark rows as offloaded
      for (const row of rows) {
        await auditTableDb.update(auditTableNames.audit_logs, row.id, {
          offloaded: true,
        });
      }
    }
  };
}

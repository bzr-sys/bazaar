import type { TableDB } from "../db/table/types.ts";
import type { AuditLogConfig } from "../types/config.ts";
import type { AuditCategory } from "../types/db-records.ts";
import { auditTableNames } from "../db/names.ts";

export interface AuditLogInput {
  actorId: string;
  actorIp?: string;
  appId?: string;
  ownerId?: string;
  orgId?: string;
  source: "socket" | "rest" | "sdk-rest";
  event: string;
  category: AuditCategory;
  collectionName?: string;
  docId?: string;
  success: boolean;
  errorType?: string;
  metadata?: Record<string, unknown>;
}

export interface AuditLogger {
  log(entry: AuditLogInput, userRetentionDays: number): void;
}

export function createAuditLogger(
  auditTableDb: TableDB,
  config: AuditLogConfig,
): AuditLogger {
  return {
    log(entry: AuditLogInput, userRetentionDays: number): void {
      if (!config.categories.includes(entry.category)) return;
      if (!entry.success && !config.logFailures) return;

      void insertLogRows(auditTableDb, config, entry, userRetentionDays).catch(
        () => {},
      );
    },
  };
}

async function insertLogRows(
  tableDb: TableDB,
  config: AuditLogConfig,
  entry: AuditLogInput,
  userRetentionDays: number,
): Promise<void> {
  const now = new Date().toISOString();
  const base = {
    ts: now,
    actorId: entry.actorId,
    actorIp: entry.actorIp ?? null,
    appId: entry.appId ?? null,
    ownerId: entry.ownerId ?? null,
    orgId: entry.orgId ?? null,
    source: entry.source,
    event: entry.event,
    category: entry.category,
    collectionName: entry.collectionName ?? null,
    docId: entry.docId ?? null,
    success: entry.success,
    errorType: entry.errorType ?? null,
    metadata: entry.metadata ?? null,
    offloaded: false,
  };

  // Always insert internal sink record
  await tableDb.insert(auditTableNames.audit_logs, {
    ...base,
    sink: "internal",
    retentionDays: config.internalRetentionDays,
  });

  // Insert user sink record if retention > 0
  if (userRetentionDays > 0) {
    await tableDb.insert(auditTableNames.audit_logs, {
      ...base,
      sink: "user",
      retentionDays: userRetentionDays,
    });
  }
}

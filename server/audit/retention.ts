import type { BazaarStores } from "../bazaar/stores.ts";
import { limits, type AuditRetention } from "../limits/hooks.ts";

export type { AuditRetention };

export type AuditRetentionDeps = BazaarStores;

interface CacheEntry {
  info: AuditRetention;
  expiresAt: number;
}

const CACHE_TTL_MS = 5 * 60 * 1000; // 5 minutes
const cache = new Map<string, CacheEntry>();

function cacheKey(userId: string, ownerId?: string): string {
  return ownerId != null && ownerId !== "" ? `${userId}:${ownerId}` : userId;
}

export async function resolveAuditRetention(
  deps: AuditRetentionDeps,
  userId: string,
  ownerId?: string,
): Promise<AuditRetention> {
  const key = cacheKey(userId, ownerId);
  const now = Date.now();

  const cached = cache.get(key);
  if (cached && cached.expiresAt > now) {
    return cached.info;
  }

  const info = await limits().auditRetention(deps, userId, ownerId);
  cache.set(key, { info, expiresAt: now + CACHE_TTL_MS });
  return info;
}

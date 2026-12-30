import type { UserRecord, Organization } from "../../types/db-records.ts";
import type { Result } from "../../types/result.ts";
import { ok, err } from "../../types/result.ts";
import {
  ErrorTypes,
  noSpaceError,
  dbErrorToApiError,
} from "../../errors/api.ts";
import { limits } from "../../limits/hooks.ts";
import { localStores, type BazaarStores } from "../../bazaar/stores.ts";
import { measureOwner } from "../../utils/space.ts";
import { writtenTo } from "./written.ts";
import type { AppData } from "../../appdata/index.ts";
import { EntityType } from "../collection/types.ts";
import type {
  UserStore,
  TeamStore,
  OrganizationStore,
} from "../../bazaar/types.ts";

export type QuotaDeps = {
  users: UserStore;
  teams: TeamStore;
  orgs: OrganizationStore;
};

/** A write about to happen: what a check counts, and how it can measure */
export type QuotaWrite = { bytes: number; appData: AppData };

/** Which storage a pool holds: app DBs, or files. Not an enum: Node's type stripping refuses those */
const StorageKind = { DB: "db", BLOB: "blob" } as const;
type StorageKind = (typeof StorageKind)[keyof typeof StorageKind];

/** How often a pool that looks full is measured */
const measureIntervalMs = 60 * 1000;

/**
 * Resolve the backing owner entity (user or org) for a given ownerId.
 * Returns the owner record and whether the team is org-owned.
 */
export async function resolveQuotaOwner(
  deps: QuotaDeps,
  userId: string,
  ownerId?: string,
): Promise<
  Result<{
    owner: UserRecord | Organization;
    ownerType: EntityType;
    isOrgTeam: boolean;
    isAppTeam: boolean;
  }>
> {
  if (ownerId == null || ownerId === "" || ownerId === userId) {
    const ownerResult = await deps.users.account(userId);
    if (!ownerResult.success) return err(dbErrorToApiError(ownerResult.error));
    if (!ownerResult.value) {
      return err({
        type: ErrorTypes.BadRequest,
        message: "Owner does not exist",
      });
    }
    return ok({
      owner: ownerResult.value,
      ownerType: EntityType.USER,
      isOrgTeam: false,
      isAppTeam: false,
    });
  }

  const teamResult = await deps.teams.getById(ownerId);
  if (!teamResult.success) return err(dbErrorToApiError(teamResult.error));
  if (!teamResult.value) {
    return err({
      type: ErrorTypes.BadRequest,
      message: "Owner does not exist",
    });
  }

  const team = teamResult.value;
  const isAppTeam = team.kind === "app";
  if (team.ownerType === "org") {
    const orgResult = await deps.orgs.getById(team.ownerId);
    if (!orgResult.success) return err(dbErrorToApiError(orgResult.error));
    if (!orgResult.value) {
      return err({
        type: ErrorTypes.BadRequest,
        message: "Owner does not exist",
      });
    }
    return ok({
      owner: orgResult.value,
      ownerType: EntityType.ORG,
      isOrgTeam: !isAppTeam,
      isAppTeam,
    });
  }

  const userResult = await deps.users.account(team.ownerId);
  if (!userResult.success) return err(dbErrorToApiError(userResult.error));
  if (!userResult.value) {
    return err({
      type: ErrorTypes.BadRequest,
      message: "Owner does not exist",
    });
  }
  return ok({
    owner: userResult.value,
    ownerType: EntityType.USER,
    isOrgTeam: false,
    isAppTeam,
  });
}

/** App storage pool of an owner: what they may keep in their apps' DBs */
export function appStoragePool(
  deps: QuotaDeps,
  owner: UserRecord | Organization,
): Promise<{ db: number; blob: number }> {
  return limits().appStoragePool(deps, owner);
}

/**
 * Whether a pool has room, counting what was written since its usage was read.
 * Writes that look like they fill it are measured first: updates count in full
 * but take little new space, so the count alone would refuse a busy app.
 */
async function hasRoom(
  deps: QuotaDeps,
  pool: {
    kind: StorageKind;
    ownerId: string;
    ownerType: EntityType;
    apps: boolean;
    used: number;
    limit: number;
  },
  write?: QuotaWrite,
): Promise<boolean> {
  if (pool.used >= pool.limit) return false;
  if (!write) return true;

  const key = `${pool.kind}:${pool.apps ? "apps" : "own"}:${pool.ownerId}`;
  const entry = writtenTo(deps, key);
  if (pool.used + entry.bytes + write.bytes < pool.limit) {
    entry.bytes += write.bytes;
    return true;
  }

  if (Date.now() - entry.measuredAt < measureIntervalMs) return false;
  entry.measuredAt = Date.now();
  const stores = localStores(deps as BazaarStores);
  const measured = await measureOwner(
    stores,
    write.appData,
    pool.ownerId,
    pool.apps,
  );
  const bytes = measured[pool.kind];
  // Without a size to go by (mock, in-memory), the count stands until the next check
  if (bytes == null) return false;

  entry.bytes = 0;
  const fields = {
    id: pool.ownerId,
    [pool.apps
      ? `app${pool.kind === StorageKind.DB ? "Db" : "Blob"}StorageUsedBytes`
      : `${pool.kind}StorageUsedBytes`]: bytes,
  };
  await (pool.ownerType === EntityType.ORG
    ? stores.orgs.update(fields)
    : stores.users.update(fields));
  if (bytes + write.bytes >= pool.limit) return false;
  entry.bytes = write.bytes;
  return true;
}

/** The user's own storage, or another user's or an org's */
const whoseStorage = (
  owner: UserRecord | Organization,
  userId: string,
): "yours" | "other" => (owner.id === userId ? "yours" : "other");

/**
 * Check if the CollectionDB owner has storage quota remaining.
 * Returns ok if under quota, err with noSpaceError if over.
 */
export async function checkStorageQuota(
  deps: QuotaDeps,
  userId: string,
  ownerId?: string,
  write?: QuotaWrite,
): Promise<Result<void>> {
  const result = await resolveQuotaOwner(deps, userId, ownerId);
  if (!result.success) return result;
  const { owner, ownerType, isOrgTeam, isAppTeam } = result.value;
  const pool = { kind: StorageKind.DB, ownerId: owner.id, ownerType };
  if (isAppTeam) {
    const { db: limit } = await appStoragePool(deps, owner);
    const used = owner.appDbStorageUsedBytes ?? 0;
    return (await hasRoom(deps, { ...pool, apps: true, used, limit }, write))
      ? ok(undefined)
      : err(noSpaceError("storage", "app").error);
  }
  const limit = limits().storageLimit(owner, StorageKind.DB, isOrgTeam);
  const used = (owner.dbStorageUsedBytes as number) || 0;
  return (await hasRoom(deps, { ...pool, apps: false, used, limit }, write))
    ? ok(undefined)
    : err(noSpaceError("storage", whoseStorage(owner, userId)).error);
}

/**
 * Check if the CollectionDB owner has blob storage quota remaining.
 * Returns ok if under quota, err with noSpaceError if over.
 */
export async function checkBlobStorageQuota(
  deps: QuotaDeps,
  userId: string,
  ownerId?: string,
  write?: QuotaWrite,
): Promise<Result<void>> {
  const result = await resolveQuotaOwner(deps, userId, ownerId);
  if (!result.success) return result;
  const { owner, ownerType, isOrgTeam, isAppTeam } = result.value;
  const pool = { kind: StorageKind.BLOB, ownerId: owner.id, ownerType };
  if (isAppTeam) {
    const { blob: limit } = await appStoragePool(deps, owner);
    const used = owner.appBlobStorageUsedBytes ?? 0;
    return (await hasRoom(deps, { ...pool, apps: true, used, limit }, write))
      ? ok(undefined)
      : err(noSpaceError("files", "app").error);
  }
  const limit = limits().storageLimit(owner, StorageKind.BLOB, isOrgTeam);
  const used = (owner.blobStorageUsedBytes as number) || 0;
  return (await hasRoom(deps, { ...pool, apps: false, used, limit }, write))
    ? ok(undefined)
    : err(noSpaceError("files", whoseStorage(owner, userId)).error);
}

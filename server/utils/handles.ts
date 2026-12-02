/**
 * Users and orgs share one handle namespace. The `handles` table is keyed by
 * handle, so the DB refuses a second claim even when two requests race.
 */
import type { BazaarStores } from "../bazaar/stores.ts";
import type { HandleRecord } from "../types/db-records.ts";
import type { Result } from "../types/result.ts";
import type { DbError } from "../types/db-error.ts";
import { ok, err } from "../types/result.ts";

export async function isHandleFree(
  stores: BazaarStores,
  handle: string,
): Promise<Result<boolean, DbError>> {
  const found = await stores.handles.getById(handle);
  if (!found.success) return err(found.error);
  return ok(found.value == null);
}

/**
 * Take `handle` for its owner. False if someone else has it. Claiming a
 * handle the owner already has succeeds.
 */
export async function claimHandle(
  stores: BazaarStores,
  handle: string,
  ownerId: string,
  ownerType: HandleRecord["ownerType"],
): Promise<Result<boolean, DbError>> {
  const inserted = await stores.handles.insert({
    id: handle,
    ownerId,
    ownerType,
  });
  if (inserted.success) return ok(true);
  if (inserted.error.type !== "DUPLICATE_ID") return err(inserted.error);
  const found = await stores.handles.getById(handle);
  if (!found.success) return err(found.error);
  return ok(found.value?.ownerId === ownerId);
}

/** Give `handle` back, if `ownerId` has it */
export async function releaseHandle(
  stores: BazaarStores,
  handle: string,
  ownerId: string,
): Promise<Result<void, DbError>> {
  const found = await stores.handles.getById(handle);
  if (!found.success) return err(found.error);
  if (found.value?.ownerId !== ownerId) return ok(undefined);
  const deleted = await stores.handles.delete(handle);
  if (!deleted.success) return err(deleted.error);
  return ok(undefined);
}

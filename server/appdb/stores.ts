/**
 * Aggregate factory for per-app reserved collection stores.
 */
import type { CollectionDB } from "../db/collection/types.ts";
import type {
  AppDbStores,
  PermissionStore,
  GroupStore,
  FileMetadataStore,
} from "./types.ts";
import type { PermissionRecord, GroupRecord } from "../types/db-records.ts";
import { collectionNames } from "../db/names.ts";
import { createCollectionStore } from "../bazaar/store.ts";

export function createAppDbStores(db: CollectionDB): AppDbStores {
  const n = collectionNames;
  const s = createCollectionStore;
  return {
    permissions: s<PermissionRecord, keyof PermissionStore>(db, n.permissions, [
      "getById",
      "getAll",
      "insert",
      "delete",
      "deleteAll",
    ]),
    groups: s<GroupRecord, keyof GroupStore>(db, n.groups, [
      "getById",
      "getAll",
      "insert",
      "update",
      "delete",
    ]),
    files: s<Record<string, unknown>, keyof FileMetadataStore>(db, n.files, [
      "getById",
      "getAll",
      "insert",
      "update",
      "delete",
      "subscribeAll",
    ]),
  };
}

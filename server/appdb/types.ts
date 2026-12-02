/**
 * Abstract store interfaces for per-app reserved collections.
 *
 * Each type is a Pick<FullStore<T>, ...> selecting only the methods the
 * store needs. No file in this module may import CollectionDB, TableDB,
 * or collection name constants.
 */
import type { FullStore } from "../bazaar/store.ts";
import type { PermissionRecord, GroupRecord } from "../types/db-records.ts";

export type PermissionStore = Pick<
  FullStore<PermissionRecord>,
  "getById" | "getAll" | "insert" | "delete" | "deleteAll"
>;
export type GroupStore = Pick<
  FullStore<GroupRecord>,
  "getById" | "getAll" | "insert" | "update" | "delete"
>;
export type FileMetadataStore = Pick<
  FullStore<Record<string, unknown>>,
  "getById" | "getAll" | "insert" | "update" | "delete" | "subscribeAll"
>;

// ── Aggregate ────────────────────────────────────────────────

export interface AppDbStores {
  permissions: PermissionStore;
  groups: GroupStore;
  files: FileMetadataStore;
}

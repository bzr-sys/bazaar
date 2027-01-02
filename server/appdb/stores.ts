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

/**
 * `accessWritten`: called after each successful write to `_permissions` or
 * `_groups`, which may change what callers may access
 */
export function createAppDbStores(
  db: CollectionDB,
  accessWritten: () => void = () => undefined,
): AppDbStores {
  const n = collectionNames;
  const s = createCollectionStore;
  const permissions = s<PermissionRecord, keyof PermissionStore>(
    db,
    n.permissions,
    ["getById", "getAll", "insert", "delete", "deleteAll"],
  );
  const groups = s<GroupRecord, keyof GroupStore>(db, n.groups, [
    "getById",
    "getAll",
    "insert",
    "update",
    "delete",
  ]);
  const told =
    <A extends unknown[], R extends { success: boolean }>(
      write: (...args: A) => Promise<R>,
    ) =>
    async (...args: A): Promise<R> => {
      const result = await write(...args);
      if (result.success) accessWritten();
      return result;
    };
  return {
    permissions: {
      ...permissions,
      insert: told(permissions.insert),
      delete: told(permissions.delete),
      deleteAll: told(permissions.deleteAll),
    },
    groups: {
      ...groups,
      insert: told(groups.insert),
      update: told(groups.update),
      delete: told(groups.delete),
    },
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

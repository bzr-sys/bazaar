import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import type { AppData } from "../appdata/index.ts";
import { filesLogger } from "../logger.ts";
import { dbErrorToApiError } from "../errors/api.ts";
import { externalError } from "../types/db-error.ts";
import { err, ok, type Result } from "../types/result.ts";
import { safeTry } from "../utils/safe-try.ts";
import type { BlobStore } from "./types.ts";

/**
 * Deleted files and DBs, kept `TRASH_DAYS` for a restore by hand:
 * `trash/{key}` for a file, `trash/{dbName}.{deletedAt}.db` for a DB
 */
export const TRASH = "trash/";
export const TRASH_DAYS = 30;

/** Moves a blob to `trash/{key}`. False if there's none. */
export async function trashBlob(
  store: BlobStore,
  key: string,
): Promise<boolean> {
  if (!(await store.copy(key, TRASH + key))) return false;
  await store.delete(key);
  return true;
}

/** Moves every blob under `prefix` to the trash; how many */
export async function trashPrefix(
  store: BlobStore,
  prefix: string,
): Promise<number> {
  const keys = (await store.list(prefix)).map((e) => e.key);
  // A few at a time: a DB can have thousands
  for (let i = 0; i < keys.length; i += 16) {
    await Promise.all(keys.slice(i, i + 16).map((k) => trashBlob(store, k)));
  }
  return keys.length;
}

/**
 * Puts a copy of the DB in the trash, as a SQLite file. A server whose DBs
 * can't be copied (Postgres, mock) puts none: logged.
 */
export async function trashDatabase(
  appData: AppData,
  store: BlobStore,
  dbName: string,
): Promise<Result<void>> {
  if (!appData.canBackup) {
    filesLogger.warn({ dbName }, "No copy of a deleted DB: can't copy DBs");
    return ok(undefined);
  }
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), "bazaar-trash-"));
  try {
    const file = path.join(dir, "trash.db");
    const backup = await appData.backup(dbName, file);
    if (!backup.success) return backup;
    const deletedAt = new Date().toISOString().replace(/[:.]/g, "-");
    const [e] = await safeTry(
      store.putFile(
        `${TRASH}${dbName}.${deletedAt}.db`,
        file,
        "application/vnd.sqlite3",
      ),
    );
    if (e) return err(dbErrorToApiError(externalError(e)));
    return ok(undefined);
  } finally {
    await fs.rm(dir, { recursive: true, force: true });
  }
}

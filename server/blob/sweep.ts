import type { AppData } from "../appdata/index.ts";
import { filesLogger } from "../logger.ts";
import { TRASH, TRASH_DAYS, trashBlob } from "./trash.ts";
import type { BlobEntry, BlobStore } from "./types.ts";

/** Younger blobs are kept: an upload puts its blob before its `_files` row */
export const SWEEP_MIN_AGE_MS = 24 * 60 * 60 * 1000;
const DAY_MS = 24 * 60 * 60 * 1000;

/**
 * A file's key, `{ownerId}_{appId}/{fileId}`. Keys of other kinds (`icons/`,
 * `audit-logs/`, in a bucket they share, and `trash/`) never match.
 */
const FILE_KEY = /^([^/_]+_[^/_]+)\/([^/]+)$/;

/**
 * Moves file blobs nothing points to, older than a day, to the trash: those of
 * a DB that's gone, and those its `_files` doesn't name. A DB that can't be
 * opened (locked by a move) is left. Deletes what's been in the trash
 * `TRASH_DAYS`. With `dryRun`, only says what it would do.
 */
export function sweepFiles(
  appData: AppData,
  store: BlobStore,
  { dryRun = false, minAgeMs = SWEEP_MIN_AGE_MS } = {},
) {
  /** The keys moved to the trash, and those deleted from it */
  return async (): Promise<{ trashed: string[]; deleted: string[] }> => {
    const now = Date.now();
    const cutoff = now - minAgeMs;
    const all = await store.list("");

    // A copy is new: the trash's age is the delete's
    const expiry = now - TRASH_DAYS * DAY_MS;
    const deleted = all
      .filter((e) => e.key.startsWith(TRASH))
      .filter((e) => e.lastModified.getTime() < expiry)
      .map((e) => e.key);
    if (deleted.length > 0) {
      filesLogger.info(
        { blobs: deleted.length },
        `${dryRun ? "Would delete" : "Deleting"} from the trash`,
      );
    }
    for (const key of deleted) if (!dryRun) await store.delete(key);

    const byDb = new Map<string, BlobEntry[]>();
    for (const entry of all) {
      const dbName = FILE_KEY.exec(entry.key)?.[1];
      if (dbName == null) continue;
      const list = byDb.get(dbName) ?? [];
      list.push(entry);
      byDb.set(dbName, list);
    }

    const trashed: string[] = [];
    const verb = dryRun ? "Would move to the trash" : "Moving to the trash";
    for (const [dbName, entries] of byDb) {
      const old = entries.filter((e) => e.lastModified.getTime() < cutoff);
      if (old.length === 0) continue;

      let orphans = old;
      let why = "of a DB that's gone";
      if (await appData.exists(dbName)) {
        const opened = await appData.open(dbName);
        if (!opened.success) continue;
        const files = await opened.value.stores.files.getAll();
        if (!files.success) continue;
        const ids = new Set(files.value.map((f) => String(f.id)));
        orphans = old.filter((e) => !ids.has(e.key.slice(dbName.length + 1)));
        why = "no `_files` row names";
      }
      if (orphans.length === 0) continue;
      filesLogger.info(
        { dbName, blobs: orphans.length },
        `${verb} files ${why}`,
      );
      // Only these keys: one put since the listing is kept
      for (const { key } of orphans) {
        trashed.push(key);
        if (!dryRun) await trashBlob(store, key);
      }
    }
    return { trashed, deleted };
  };
}

/**
 * Runs `sweepFiles` 10 minutes after start, then daily. `FILE_SWEEP=dry-run`:
 * it only logs what it would do.
 */
export function scheduleFileSweep(
  appData: AppData,
  store: BlobStore,
  env: NodeJS.ProcessEnv = process.env,
): void {
  const dryRun = env.FILE_SWEEP === "dry-run";
  const sweep = sweepFiles(appData, store, { dryRun });
  const run = () => {
    filesLogger.info({ dryRun }, "File sweep started");
    sweep().then(
      ({ trashed, deleted }) =>
        filesLogger.info(
          { dryRun, trashed: trashed.length, deleted: deleted.length },
          "File sweep done",
        ),
      (e: unknown) => filesLogger.error({ err: e }, "File sweep failed"),
    );
  };
  setTimeout(
    () => {
      run();
      setInterval(run, DAY_MS).unref();
    },
    10 * 60 * 1000,
  ).unref();
}

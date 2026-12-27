import debug from "debug";

import type { AppData } from "../appdata/index.ts";
import { localStores, type BazaarStores } from "../bazaar/stores.ts";
import type { LocalStores } from "../bazaar/local.ts";
import type { AppSite } from "../types/db-records.ts";
import { isDbOwner } from "../db/names.ts";
import { debugPrefix } from "./names.ts";
import { forgetWritten } from "../db/lifecycle/written.ts";

const debugSpace = debug(debugPrefix + "space");

/** Bytes used by an app DB, from `CollectionDB.getStats()` (`{ storageBytes }`). */
export function storageBytes(stats: unknown): number {
  const bytes = (stats as { storageBytes?: unknown } | null)?.storageBytes;
  return typeof bytes === "number" ? bytes : 0;
}

/**
 * What the DBs of an owner's teams hold now: its own teams' plus its apps'
 * sites, or (`apps`) its apps' DBs. `db` is null when a backend can't tell
 * (mock, in-memory).
 */
export async function measureOwner(
  stores: LocalStores,
  appData: AppData,
  ownerId: string,
  apps: boolean,
): Promise<{ db: number | null; blob: number }> {
  const teamsResult = await stores.teams.getAll({ filter: { ownerId } });
  if (!teamsResult.success) return { db: null, blob: 0 };
  const teamIds = teamsResult.value
    .filter((t) => (t.kind === "app") === apps)
    .map((t) => t.id);
  const databases = await appData.list();

  let db: number | null = 0;
  let blob = 0;
  for (const teamId of teamIds) {
    for (const dbName of databases.filter((n) => isDbOwner(n, teamId))) {
      const measured = await measureDb(appData, dbName);
      if (measured === null) continue;
      db = db === null || measured.db === null ? null : db + measured.db;
      blob += measured.blob;
    }
  }
  // Apps' sites count against their owner's own files
  if (!apps) {
    const owned = await stores.apps.getAll({ filter: { ownerId } });
    if (owned.success) {
      for (const app of owned.value) blob += siteBytes(app.site);
    }
  }
  return { db, blob };
}

/**
 * What an app DB holds: its own bytes (null when the backend can't tell) and
 * its files' (`_files` sizes). Null when it can't be opened
 */
export async function measureDb(
  appData: AppData,
  dbName: string,
): Promise<{ db: number | null; blob: number } | null> {
  const appDb = await appData.open(dbName);
  if (!appDb.success) return null;
  const stats = await appDb.value.db.getStats?.();
  const db =
    (stats as { storageBytes?: unknown })?.storageBytes === undefined
      ? null
      : storageBytes(stats);
  let blob = 0;
  const filesResult = await appDb.value.stores.files.getAll();
  if (filesResult.success) {
    for (const file of filesResult.value) {
      blob += ((file as Record<string, unknown>).size as number) ?? 0;
    }
  }
  return { db, blob };
}

/** Bytes of a site's kept deploys */
export function siteBytes(site: AppSite | undefined): number {
  return (site?.deploys ?? []).reduce((sum, d) => sum + d.bytes, 0);
}

/** Whether this server keeps the data of this user or org (default: every one) */
export type Keeps = (owner: { id: string }) => boolean;

/**
 * Sum each owner's app DB and blob usage, for
 * the owners whose data this server keeps
 */
export const checkSpace = function (
  bazaar: BazaarStores,
  appData: AppData,
  keeps: Keeps = () => true,
) {
  return async () => {
    const stores = localStores(bazaar);
    forgetWritten(bazaar);
    const databases = await appData.list();
    const [teamsResult, usersResult, orgsResult] = await Promise.all([
      stores.teams.getAll(),
      stores.users.getAll(),
      stores.orgs.getAll(),
    ]);
    if (!teamsResult.success || !usersResult.success || !orgsResult.success) {
      debugSpace("Failed to read teams, users or orgs");
      return;
    }
    const foreign = (records: { id: string }[]) =>
      new Set(records.filter((r) => !keeps(r)).map((r) => r.id));
    const foreignUsers = foreign(usersResult.value);
    const foreignOrgs = foreign(orgsResult.value);
    const teams = teamsResult.value.filter(
      (t) =>
        !(t.ownerType === "org" ? foreignOrgs : foreignUsers).has(t.ownerId),
    );

    const userSpace: Record<string, number> = {};
    const orgSpace: Record<string, number> = {};
    const userBlobSpace: Record<string, number> = {};
    const orgBlobSpace: Record<string, number> = {};
    const appSpace: Record<
      "user" | "org",
      Record<string, { db: number; blob: number }>
    > = { user: {}, org: {} };
    for (const team of teams) {
      const teamDatabaseNames = databases.filter((dbName: string) =>
        isDbOwner(dbName, team.id),
      );

      let bytes = 0;
      let blobBytes = 0;
      for (const dbName of teamDatabaseNames) {
        const appDbResult = await appData.open(dbName);
        if (!appDbResult.success) continue;
        const appDb = appDbResult.value;
        bytes += storageBytes(await appDb.db.getStats?.());

        // Sum blob file sizes from _files metadata
        const filesResult = await appDb.stores.files.getAll();
        if (filesResult.success) {
          for (const file of filesResult.value) {
            blobBytes +=
              ((file as Record<string, unknown>).size as number) ?? 0;
          }
        }
      }
      const updateTeamResult = await stores.teams.update({
        id: team.id,
        dbStorageUsedBytes: bytes,
        blobStorageUsedBytes: blobBytes,
      });
      if (!updateTeamResult.success) {
        debugSpace(
          "Failed to update team %s storage: %s",
          team.id,
          updateTeamResult.error.message,
        );
      }
      if (team.kind === "app") {
        // App DBs count against the owner's app pool, not their own storage
        const space = appSpace[team.ownerType];
        space[team.ownerId] = space[team.ownerId] ?? { db: 0, blob: 0 };
        space[team.ownerId]!.db += bytes;
        space[team.ownerId]!.blob += blobBytes;
      } else if (team.ownerType === "user") {
        userSpace[team.ownerId as string] =
          (userSpace[team.ownerId as string] ?? 0) + bytes;
        userBlobSpace[team.ownerId as string] =
          (userBlobSpace[team.ownerId as string] ?? 0) + blobBytes;
      } else {
        orgSpace[team.ownerId as string] =
          (orgSpace[team.ownerId as string] ?? 0) + bytes;
        orgBlobSpace[team.ownerId as string] =
          (orgBlobSpace[team.ownerId as string] ?? 0) + blobBytes;
      }
    }

    // Apps' sites count against their owner's own files
    const appsResult = await stores.apps.getAll();
    for (const app of appsResult.success ? appsResult.value : []) {
      const bytes = siteBytes(app.site);
      if (bytes === 0) continue;
      const org = app.ownerType === "org";
      if ((org ? foreignOrgs : foreignUsers).has(app.ownerId)) continue;
      const [space, blobSpace] = org
        ? [orgSpace, orgBlobSpace]
        : [userSpace, userBlobSpace];
      space[app.ownerId] ??= 0;
      blobSpace[app.ownerId] = (blobSpace[app.ownerId] ?? 0) + bytes;
    }

    for (const [userId, bytes] of Object.entries(userSpace)) {
      debugSpace(`User ${userId} uses ${bytes}`);
      const updateResult = await stores.users.update({
        id: userId,
        dbStorageUsedBytes: bytes,
        blobStorageUsedBytes: userBlobSpace[userId] ?? 0,
      });
      if (!updateResult.success) {
        debugSpace(
          "Failed to update user %s storage: %s",
          userId,
          updateResult.error.message,
        );
      }
    }

    for (const [orgId, bytes] of Object.entries(orgSpace)) {
      debugSpace(`Org ${orgId} uses ${bytes}`);
      const updateResult = await stores.orgs.update({
        id: orgId,
        dbStorageUsedBytes: bytes,
        blobStorageUsedBytes: orgBlobSpace[orgId] ?? 0,
      });
      if (!updateResult.success) {
        debugSpace(
          "Failed to update org %s storage: %s",
          orgId,
          updateResult.error.message,
        );
      }
    }

    for (const [type, space] of Object.entries(appSpace)) {
      const store = type === "user" ? stores.users : stores.orgs;
      for (const [id, used] of Object.entries(space)) {
        const updateResult = await store.update({
          id,
          appDbStorageUsedBytes: used.db,
          appBlobStorageUsedBytes: used.blob,
        });
        if (!updateResult.success) {
          debugSpace(
            "Failed to update %s %s app storage: %s",
            type,
            id,
            updateResult.error.message,
          );
        }
      }
    }
  };
};

import fs from "fs/promises";
import { Readable } from "node:stream";
import { pipeline } from "node:stream/promises";
import { ZipFile } from "yazl";
import os from "os";
import path from "path";
import { getAppIdFromDb, getOwnerIdFromDb, isDbOwner } from "../db/names.ts";
import { storageBytes } from "../utils/space.ts";
import {
  createRestHandler,
  sendResult,
  sendResultOr404,
  type RestContext,
} from "./handler-factory.ts";
import { isAdmin } from "../utils/auth-checks.ts";
import type { TeamRecord } from "../types/db-records.ts";
import { ErrorTypes } from "../errors/api.ts";
import { safeTry } from "../utils/safe-try.ts";

/** A DB as the dashboard lists it, null when it can't be opened */
async function describe(
  { stores, appData }: Pick<RestContext<void>, "stores" | "appData">,
  dbName: string,
) {
  const appId = getAppIdFromDb(dbName);

  const appResult = await stores.apps.getById(appId);
  const app = appResult.success ? appResult.value : null;
  const appDbResult = await appData.open(dbName);
  if (!appDbResult.success) return null;
  const appDb = appDbResult.value.db;
  const tmpDB = {
    appId: appId,
    name: dbName,
    bytes: storageBytes(await appDb.getStats?.()),
  };

  if (!app) {
    return {
      ...tmpDB,
      error: "App does not exist",
    };
  }

  return {
    ...tmpDB,
    appName: app.name,
    appUrl: app.url,
    appIconUrl: app.listing?.iconUrl,
    appDeleted: !!app.deletedAt,
  };
}

/**
 * A file's name in the export: `files/{path}{filename}`, without `.` or `..`
 * segments; a name taken (case aside) gets ` (2)`, ` (3)` before its extension
 */
export function exportName(
  file: Record<string, unknown>,
  taken: Set<string>,
): string {
  const clean = (s: string) => s.replace(/[\\\x00-\x1f]/g, "_");
  const dirs = String(file.path ?? "")
    .split("/")
    .filter((d) => d !== "" && d !== "." && d !== "..")
    .map(clean);
  let filename = clean(String(file.filename ?? "").replaceAll("/", "_"));
  if (filename === "" || filename === "." || filename === "..") {
    filename = String(file.id);
  }
  const dir = ["files", ...dirs, ""].join("/");
  const dot = filename.lastIndexOf(".");
  const [base, ext] =
    dot > 0 ? [filename.slice(0, dot), filename.slice(dot)] : [filename, ""];
  let name = dir + filename;
  for (let n = 2; taken.has(name.toLowerCase()); n++) {
    name = `${dir}${base} (${n})${ext}`;
  }
  taken.add(name.toLowerCase());
  return name;
}

/**
 * Sends the DB as a zip, streamed: `{dbName}.db`, one SQLite file, and its
 * files under `files/`
 */
async function sendExport(
  { appData, blobStore }: Pick<RestContext<void>, "appData" | "blobStore">,
  res: RestContext<void>["res"],
  dbName: string,
): Promise<void> {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), "bazaar-export-"));
  try {
    const file = path.join(dir, "export.db");
    const backup = await appData.backup(dbName, file);
    if (!backup.success) {
      const missing = backup.error.type === ErrorTypes.DatabaseDoesNotExist;
      res.status(missing ? 404 : 500).send({ message: backup.error.message });
      return;
    }
    const opened = await appData.open(dbName);
    const files = opened.success
      ? await opened.value.stores.files.getAll()
      : opened;
    if (!files.success) {
      res.status(500).send({ message: files.error.message });
      return;
    }
    // A row whose blob is missing has nothing to send
    const [listError, blobs] = await safeTry(blobStore.list(`${dbName}/`));
    if (listError) {
      res.status(500).send({ message: listError.message });
      return;
    }
    const stored = new Set(blobs.map((b) => b.key));

    const zip = new ZipFile();
    zip.addFile(file, `${dbName}.db`);
    const taken = new Set<string>();
    for (const f of files.value) {
      const key = `${dbName}/${String(f.id)}`;
      if (!stored.has(key)) continue;
      const createdAt = new Date(String(f.createdAt));
      zip.addReadStreamLazy(
        exportName(f, taken),
        {
          // Mostly media, compressed already
          compress: false,
          ...(Number.isNaN(createdAt.getTime()) ? {} : { mtime: createdAt }),
        },
        (cb) => {
          blobStore.getStream(key).then(
            (blob) =>
              // Deleted since the listing: empty
              cb(null, blob?.body ?? Readable.from([])),
            (e: unknown) => cb(e as Error, null as unknown as Readable),
          );
        },
      );
    }
    zip.end();

    res.setHeader("Content-Type", "application/zip");
    res.attachment(`${dbName}.zip`);
    const [e] = await safeTry(pipeline(zip.outputStream, res));
    // Once sending started (a client that went away) there's nothing to answer
    if (e && !res.headersSent) res.status(500).send({ message: e.message });
  } finally {
    await fs.rm(dir, { recursive: true, force: true });
  }
}

export const listDatabases = createRestHandler(
  {},
  async ({ userId, stores, appData, res }) => {
    const databases = await appData.list();
    const usersDatabases = await Promise.all(
      databases
        .filter((dbName) => isDbOwner(dbName, userId))
        .map((dbName) => describe({ stores, appData }, dbName)),
    );

    res.send(usersDatabases.filter(Boolean));
  },
);

export const deleteDatabase = createRestHandler(
  {},
  async ({ userId, appData, req, res }) => {
    const databaseName = req.params.databaseName!;

    // Make sure user is owner before deleting
    if (!isDbOwner(databaseName, userId)) {
      res.status(400).send({ message: "You do not own this database" });
      return;
    }

    await appData.drop(databaseName);

    res.status(200).send({ name: databaseName });
  },
);

export const downloadDatabase = createRestHandler(
  {},
  async ({ userId, appData, blobStore, req, res }) => {
    const databaseName = req.params.databaseName!;

    if (!isDbOwner(databaseName, userId)) {
      res.status(400).send({ message: "You do not own this database" });
      return;
    }

    await sendExport({ appData, blobStore }, res, databaseName);
  },
);

/**
 * The org's teams whose DBs its admins may export: its primary team and
 * sub-teams, not its apps' teams. Null when refused (sent).
 */
async function exportableTeams({
  userId,
  stores,
  req,
  res,
}: RestContext<void>): Promise<Map<string, TeamRecord> | null> {
  const orgId = req.params.orgId!;
  const org = sendResultOr404(
    res,
    await stores.orgs.getById(orgId),
    "Org does not exist",
  );
  if (org === null) return null;
  if (!isAdmin(org, userId)) {
    res.status(403).json({ message: "Not an admin of this organization" });
    return null;
  }
  const teams = sendResult(
    res,
    await stores.teams.ownedBy(orgId, { ownerType: "org" }),
  );
  if (teams === null) return null;
  return new Map(teams.filter((t) => t.kind !== "app").map((t) => [t.id, t]));
}

/** The org's DBs, for its admins */
export const listOrgDatabases = createRestHandler({}, async (ctx) => {
  const teams = await exportableTeams(ctx);
  if (teams === null) return;
  const databases = await ctx.appData.list();
  const orgDatabases = await Promise.all(
    databases
      .filter((dbName) => teams.has(getOwnerIdFromDb(dbName)))
      .map(async (dbName) => {
        const db = await describe(ctx, dbName);
        const team = teams.get(getOwnerIdFromDb(dbName))!;
        return db && { ...db, teamId: team.id, teamName: team.name };
      }),
  );
  ctx.res.send(orgDatabases.filter(Boolean));
});

/** One of the org's DBs as a SQLite file, for its admins */
export const downloadOrgDatabase = createRestHandler({}, async (ctx) => {
  const teams = await exportableTeams(ctx);
  if (teams === null) return;
  const databaseName = ctx.req.params.databaseName!;
  if (!teams.has(getOwnerIdFromDb(databaseName))) {
    ctx.res
      .status(400)
      .send({ message: "This database isn't the organization's" });
    return;
  }
  await sendExport(ctx, ctx.res, databaseName);
});

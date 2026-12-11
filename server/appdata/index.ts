/**
 * App DBs: opens them, keeps one instance of each while in use, creates
 * them for their owner on the first write (a blank answers reads before
 * that), and checks a caller's
 * permissions. Callers acting for a user use `openFor`, which returns the
 * DB, stores and tables already scoped; permission filters stay inside.
 */
import type { DBFactory } from "../db/factory/types.ts";
import type { TableDB } from "../db/table/types.ts";
import type { BazaarStores } from "../bazaar/stores.ts";
import type { Result } from "../types/result.ts";
import { ok, err } from "../types/result.ts";
import { ErrorTypes, dbErrorToApiError } from "../errors/api.ts";
import { matchFilter, setIds } from "../db/filter/filter.ts";
import { createAppDbStores } from "../appdb/stores.ts";
import { migrateAppDB } from "../db/lifecycle/migrate.ts";
import { getMockDbFactory } from "../db/factory/mock.ts";
import { resolvePermissions, type PermissionTarget } from "./permissions.ts";
import { scopeCollectionDB, scopeTableDB } from "./scoped-db.ts";
import { scopeAppDbStores } from "./scoped-stores.ts";
import { getDbName } from "../db/names.ts";
import type { DbError } from "../types/db-error.ts";
import { externalError } from "../types/db-error.ts";
import { safeTry } from "../utils/safe-try.ts";
import type { PermissionRecord } from "../types/db-records.ts";
import type {
  AppDb,
  CallerContext,
  OpenOptions,
  ScopedAppDb,
} from "./types.ts";

export type { PermissionTarget } from "./permissions.ts";
export type * from "./types.ts";

/** A permission in an app DB */
export interface PermissionRef {
  ownerId: string;
  appId: string;
  permissionId: string;
}

export interface AppDataRequest {
  caller: CallerContext;
  /** Create the DB if it doesn't exist; otherwise a blank stands in */
  create?: boolean;
  userId: string;
  appId: string;
  ownerId?: string;
  target: PermissionTarget;
  type: string;
}

interface Entry {
  appDb: AppDb;
  tables: Promise<TableDB> | null;
  /** Sockets holding the DB; it closes when the last one releases it. */
  sockets: Set<string>;
}

export class AppData {
  private factory: DBFactory;
  protected bazaar: BazaarStores;
  private entries = new Map<string, Entry>();
  private loading = new Map<string, Promise<Result<Entry>>>();
  /** DBs a job holds: not opened until unlocked */
  private locked = new Set<string>();

  constructor(factory: DBFactory, bazaar: BazaarStores) {
    this.factory = factory;
    this.bazaar = bazaar;
  }

  /** Check the caller's permissions and open the DB as they may see it. */
  async openFor(req: AppDataRequest): Promise<Result<ScopedAppDb>> {
    const { caller, userId } = req;
    const open = (dbName: string, opts: OpenOptions) =>
      caller.type === "socket"
        ? this.acquire(dbName, caller.socketId, opts)
        : this.open(dbName, opts);

    const result = await resolvePermissions(this.bazaar, open, req);
    if (!result.success) return result;
    const { appDb, permissionFilter, teamIds, groupIds } = result.value;

    return ok({
      name: appDb.name,
      blank: appDb.blank,
      db: scopeCollectionDB(appDb.db, permissionFilter, userId),
      stores: scopeAppDbStores(appDb.stores, permissionFilter, userId),
      tableDb: async () =>
        scopeTableDB(await appDb.tableDb(), permissionFilter, userId),
      resolveTokens: (filter) => {
        setIds(filter, userId, teamIds, groupIds);
      },
      allowsNew: (doc) => matchFilter(doc, permissionFilter),
    });
  }

  /** Open a DB unscoped, for code that checked access itself. */
  async open(dbName: string, opts: OpenOptions = {}): Promise<Result<AppDb>> {
    const blank = await this.blankIfMissing(dbName, opts);
    if (blank != null) return blank;
    const entry = await this.entry(dbName, opts);
    return entry.success ? ok(entry.value.appDb) : entry;
  }

  /** Open a DB and hold it for a socket until released. */
  /**
   * The permission in an app DB on this server, or null. Through
   * `grantedPermissions.permission`, which runs it by the owner.
   */
  async localPermission(
    ref: PermissionRef,
  ): Promise<Result<PermissionRecord | null, DbError>> {
    const db = await this.open(getDbName(ref.ownerId, ref.appId));
    if (!db.success) return ok(null);
    return db.value.stores.permissions.getById(ref.permissionId);
  }

  async acquire(
    dbName: string,
    socketId: string,
    opts: OpenOptions = {},
  ): Promise<Result<AppDb>> {
    // A blank isn't held: it's made anew each time
    const blank = await this.blankIfMissing(dbName, opts);
    if (blank != null) return blank;
    const entry = await this.entry(dbName, opts);
    if (!entry.success) return entry;
    entry.value.sockets.add(socketId);
    return ok(entry.value.appDb);
  }

  /** Release a socket's hold. Closes the DB if no more holders. */
  async release(dbName: string, socketId: string): Promise<void> {
    const entry = this.entries.get(dbName);
    if (!entry || !entry.sockets.delete(socketId)) return;
    if (entry.sockets.size === 0) await this.closeEntry(dbName, entry);
  }

  /** Release all DBs held by a socket (called on disconnect). */
  async releaseAll(socketId: string): Promise<void> {
    for (const dbName of [...this.entries.keys()]) {
      await this.release(dbName, socketId);
    }
  }

  /** The sockets holding these DBs. */
  holders(dbNames: string[]): string[] {
    return dbNames.flatMap((dbName) => [
      ...(this.entries.get(dbName)?.sockets ?? []),
    ]);
  }

  /** Refuse these DBs to everyone until unlocked. */
  async lock(dbNames: string[]): Promise<void> {
    for (const dbName of dbNames) {
      this.locked.add(dbName);
      await this.loading.get(dbName);
    }
  }

  unlock(dbNames: string[]): void {
    for (const dbName of dbNames) this.locked.delete(dbName);
  }

  /** Open a locked DB, for the move holding the lock. */
  async openLocked(dbName: string): Promise<Result<AppDb>> {
    const entry = await this.entry(dbName, {}, true);
    return entry.success ? ok(entry.value.appDb) : entry;
  }

  /** Names of all app DBs on this server. */
  async list(): Promise<string[]> {
    return this.factory.list();
  }

  /** Copy a DB into a standalone SQLite file at `dest`. */
  async backup(dbName: string, dest: string): Promise<Result<void>> {
    const backup = this.factory.backup;
    if (backup == null) {
      return err({
        type: ErrorTypes.Unspecified,
        message: "This server can't export databases",
      });
    }
    // Refuses a missing or locked DB
    const open = await this.open(dbName);
    if (!open.success) return open;
    const [e] = await safeTry(backup(dbName, dest));
    if (e) return err(dbErrorToApiError(externalError(e)));
    return ok(undefined);
  }

  async drop(dbName: string): Promise<void> {
    const entry = this.entries.get(dbName);
    if (entry) await this.closeEntry(dbName, entry);
    await this.factory.drop(dbName);
  }

  /** Close every open DB. */
  async close(): Promise<void> {
    for (const [dbName, entry] of [...this.entries]) {
      await this.closeEntry(dbName, entry);
    }
  }

  /** Drop every open DB. For tests. */
  async reset(): Promise<void> {
    for (const dbName of [...this.entries.keys()]) {
      try {
        await this.drop(dbName);
      } catch {
        // Ignore errors (e.g. system databases that can't be dropped)
      }
    }
  }

  /**
   * A blank for `opts.blankFor` when the DB doesn't exist (and may be created
   * here); null to open it as usual. Empty, with the default permissions, kept
   * in memory: reads find what a new DB would hold, nothing is stored.
   */
  private async blankIfMissing(
    dbName: string,
    { blankFor }: OpenOptions,
  ): Promise<Result<AppDb> | null> {
    if (blankFor == null || this.locked.has(dbName)) return null;
    if (this.entries.has(dbName) || this.loading.has(dbName)) return null;
    if (await this.factory.exists(dbName)) return null;
    const refused = await this.createRefusal(dbName, blankFor);
    if (refused != null) {
      return err({ type: ErrorTypes.DatabaseDoesNotExist, message: refused });
    }
    const memory = getMockDbFactory();
    const db = await memory.openCollection(dbName);
    const migrated = await migrateAppDB(db, blankFor);
    if (!migrated.success) return err(dbErrorToApiError(migrated.error));
    return ok({
      name: dbName,
      db,
      stores: createAppDbStores(db),
      tableDb: () => memory.openTable(dbName),
      blank: true,
    });
  }

  private entry(
    dbName: string,
    opts: OpenOptions,
    unlocked = false,
  ): Promise<Result<Entry>> {
    if (this.locked.has(dbName) && !unlocked) {
      return Promise.resolve(
        err({
          type: ErrorTypes.DatabaseDoesNotExist,
          message: this.lockedMessage(dbName),
        }),
      );
    }
    const open = this.entries.get(dbName);
    if (open) return Promise.resolve(ok(open));
    // Concurrent opens share one instance
    let loading = this.loading.get(dbName);
    if (!loading) {
      loading = this.load(dbName, opts).finally(() =>
        this.loading.delete(dbName),
      );
      this.loading.set(dbName, loading);
    }
    return loading;
  }

  /** The refusal of a locked DB */
  protected lockedMessage(dbName: string): string {
    return `Database \`${dbName}\` is locked, try again soon`;
  }

  /** Why a DB for `ownerId` isn't created on this server; undefined: it is */
  protected async createRefusal(
    _dbName: string,
    _ownerId: string,
  ): Promise<string | undefined> {
    return undefined;
  }

  private async load(
    dbName: string,
    { createFor }: OpenOptions,
  ): Promise<Result<Entry>> {
    const exists = await this.factory.exists(dbName);
    if (!exists) {
      if (createFor == null) {
        return err({
          type: ErrorTypes.DatabaseDoesNotExist,
          message: `Database \`${dbName}\` does not exist`,
        });
      }
      const refused = await this.createRefusal(dbName, createFor);
      if (refused != null) {
        return err({ type: ErrorTypes.DatabaseDoesNotExist, message: refused });
      }
    }

    const db = await this.factory.openCollection(dbName);
    if (!exists) {
      const migrated = await migrateAppDB(db, createFor!);
      if (!migrated.success) {
        await db.close();
        return err(dbErrorToApiError(migrated.error));
      }
    }

    const entry: Entry = {
      appDb: {
        name: dbName,
        db,
        stores: createAppDbStores(db),
        tableDb: () => (entry.tables ??= this.factory.openTable(dbName)),
      },
      tables: null,
      sockets: new Set(),
    };
    this.entries.set(dbName, entry);
    return ok(entry);
  }

  private async closeEntry(dbName: string, entry: Entry): Promise<void> {
    this.entries.delete(dbName);
    if (entry.tables) await (await entry.tables).close();
    await entry.appDb.db.close();
  }
}

import type { CollectionDB } from "../db/collection/types.ts";
import type { TableDB } from "../db/table/types.ts";
import type { AppDbStores } from "../appdb/types.ts";

export type CallerContext =
  { type: "socket"; socketId: string } | { type: "rest" };

export interface OpenOptions {
  /** Create the DB for this owner (team ID) if it doesn't exist. */
  createFor?: string;
}

/** An open app DB. Unscoped unless it came from `AppData.openFor`. */
export interface AppDb {
  name: string;
  db: CollectionDB;
  stores: AppDbStores;
  /** The DB's tables, opened on first use. */
  tableDb: () => Promise<TableDB>;
}

/** An app DB as a caller may see it: permission filter applied. */
export interface ScopedAppDb extends AppDb {
  /** Replace `$user`, `$teams` and `$groups` in a caller's filter, in place. */
  resolveTokens: (filter: Record<string, unknown> | undefined) => void;
  /** Whether the caller's permission lets a new doc like this in */
  allowsNew: (doc: Record<string, unknown>) => boolean;
  /**
   * What the caller sees through `filter` (unresolved), as a string: it
   * differs once their grants, teams, groups or purchases change it
   */
  scopeOf: (filter: Record<string, unknown> | undefined) => string;
}

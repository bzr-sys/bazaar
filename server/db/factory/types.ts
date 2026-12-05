import type { CollectionDB } from "../collection/types.ts";
import type { TableDB } from "../table/types.ts";

/**
 * Factory for creating per-database CollectionDB and TableDB instances.
 * Each implementation (mock, sqlite, postgres) exports a factory.
 * It doesn't cache: each open returns a new instance, which the caller
 * closes. The app DB pool (`appdata/`) keeps one per open app DB.
 */
export interface DBFactory {
  /** Open (creating if needed) a CollectionDB for the given name. */
  openCollection: (name: string) => Promise<CollectionDB>;
  /** Open (creating if needed) a TableDB for the given name. */
  openTable: (name: string) => Promise<TableDB>;
  /** Release backend resources (connection pool, file handles). */
  closeAll: () => Promise<void>;
  /** Check if a database exists. */
  exists: (name: string) => Promise<boolean>;
  /** List all existing database names. */
  list: () => Promise<string[]>;
  /** Drop a database entirely. */
  drop: (name: string) => Promise<void>;
  /**
   * Copy an existing database, consistently while in use, into one standalone
   * SQLite file at `dest` that plain SQLite tools open and write. Only
   * backends that keep a database as a SQLite file have it.
   */
  backup?: (name: string, dest: string) => Promise<void>;
}

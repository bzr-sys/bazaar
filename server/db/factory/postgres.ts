import pg from "pg";

import type { SubEntry } from "../collection/types.ts";
import type { DBFactory } from "./types.ts";
import { COLLECTION_PREFIX } from "../names.ts";
import { createPostgresCollectionDb } from "../collection/postgres.ts";
import { createPostgresTableDb } from "../table/postgres.ts";
import { notifySubscribers as notifySubscribersShared } from "../sql-shared.ts";

// ── Identifier quoting ──────────────────────────────────────────
const q = (name: string) => `"${name.replace(/"/g, '""')}"`;
const MAX_IDENTIFIER_LENGTH = 63;

// ── Factory ─────────────────────────────────────────────────────

export function getPostgresDbFactory(opts: {
  host?: string;
  port?: number;
  database?: string;
  user?: string;
  password?: string;
  namespaceMode?: "prefix" | "schema";
}): DBFactory {
  const namespaceMode = opts.namespaceMode ?? "prefix";

  const poolOpts = {
    host: opts.host ?? "localhost",
    port: opts.port ?? 5432,
    database: opts.database ?? "bazaar",
    user: opts.user ?? "bazaar",
    password: opts.password ?? "bazaar",
  };

  let pool: pg.Pool | null = null;

  function getPool(): pg.Pool {
    if (!pool) {
      pool = new pg.Pool(poolOpts);
    }
    return pool;
  }

  const knownSchemas: Set<string> = new Set();

  // Shared subscription state keyed by schema name
  const allSubscriptions: Record<
    string,
    Record<string, Record<string, SubEntry>>
  > = {};

  // ── Namespace helpers ───────────────────────────────────────

  // Postgres truncates identifiers over 63 bytes; app DB names are 73.
  function prefixSchemaName(dbName: string): string {
    return dbName.slice(0, MAX_IDENTIFIER_LENGTH);
  }

  function collectionsSchemaName(dbName: string): string {
    return namespaceMode === "schema"
      ? "collections"
      : prefixSchemaName(dbName);
  }

  function tablesSchemaName(dbName: string): string {
    return namespaceMode === "schema" ? "tables" : prefixSchemaName(dbName);
  }

  async function ensureSchema(schema: string) {
    if (knownSchemas.has(schema)) return;
    await getPool().query(`CREATE SCHEMA IF NOT EXISTS ${q(schema)}`);
    knownSchemas.add(schema);
  }

  // ── Prefix migration ─────────────────────────────────────────

  async function migrateSchemaPrefix(schema: string) {
    const res = await getPool().query(
      `SELECT table_name FROM information_schema.tables WHERE table_schema = $1`,
      [schema],
    );
    const allTables = res.rows.map((r: { table_name: string }) => r.table_name);
    const hasPrefixed = allTables.some((n: string) =>
      n.startsWith(COLLECTION_PREFIX),
    );
    if (hasPrefixed) return;

    const userTables = allTables.filter(
      (n: string) => !n.startsWith("_") && !n.startsWith(COLLECTION_PREFIX),
    );
    for (const t of userTables) {
      const newName = COLLECTION_PREFIX + t;
      await getPool().query(
        `ALTER TABLE ${q(schema)}.${q(t)} RENAME TO ${q(newName)}`,
      );
    }
  }

  // ── Subscription dispatch ───────────────────────────────────

  function notifySubscribers(
    schema: string,
    col: string,
    oldDoc: Record<string, unknown> | null,
    newDoc: Record<string, unknown> | null,
  ) {
    notifySubscribersShared(allSubscriptions[schema]?.[col], oldDoc, newDoc);
  }

  // ── DBFactory ─────────────────────────────────────────────────

  return {
    openCollection: async (name) => {
      const colSchema = collectionsSchemaName(name);
      await ensureSchema(colSchema);
      if (namespaceMode === "prefix") {
        // Keep the full name for list()
        if (colSchema !== name) {
          await getPool().query(
            `COMMENT ON SCHEMA ${q(colSchema)} IS ${pg.escapeLiteral(name)}`,
          );
        }
        await migrateSchemaPrefix(colSchema);
      }
      return createPostgresCollectionDb({
        schema: colSchema,
        logicalName: name,
        getPool,
        namespaceMode,
        subscriptions: allSubscriptions,
        dispatchChange: notifySubscribers,
        ensureSchema,
        knownSchemas,
      });
    },
    openTable: async (name) => {
      const tableSchema = tablesSchemaName(name);
      await ensureSchema(tableSchema);
      const usePrefix = namespaceMode === "prefix";
      return createPostgresTableDb(tableSchema, getPool, usePrefix);
    },
    drop: async (name) => {
      if (namespaceMode === "schema") {
        const colSchema = collectionsSchemaName(name);
        const tabSchema = tablesSchemaName(name);
        await getPool().query(`DROP SCHEMA IF EXISTS ${q(colSchema)} CASCADE`);
        await getPool().query(`DROP SCHEMA IF EXISTS ${q(tabSchema)} CASCADE`);
        delete allSubscriptions[colSchema];
        delete allSubscriptions[tabSchema];
        knownSchemas.delete(colSchema);
        knownSchemas.delete(tabSchema);
      } else {
        const schema = prefixSchemaName(name);
        await getPool().query(`DROP SCHEMA IF EXISTS ${q(schema)} CASCADE`);
        delete allSubscriptions[schema];
        knownSchemas.delete(schema);
      }
    },
    closeAll: async () => {
      if (pool) {
        await pool.end();
        pool = null;
      }
      knownSchemas.clear();
    },
    exists: async (name) => {
      const schemaToCheck = collectionsSchemaName(name);
      const res = await getPool().query(
        `SELECT schema_name FROM information_schema.schemata WHERE schema_name = $1`,
        [schemaToCheck],
      );
      return res.rows.length > 0;
    },
    list: async () => {
      if (namespaceMode === "schema") {
        // Schema mode is single-DB-per-factory (bazaar DB); list is not meaningful
        return [];
      }
      const res = await getPool().query(
        `SELECT schema_name,
                obj_description(to_regnamespace(quote_ident(schema_name))::oid, 'pg_namespace') AS db_name
         FROM information_schema.schemata
         WHERE schema_name NOT IN ('pg_catalog', 'information_schema', 'public', 'pg_toast')`,
      );
      return res.rows.map(
        (r: { schema_name: string; db_name: string | null }) =>
          r.db_name ?? r.schema_name,
      );
    },
  };
}

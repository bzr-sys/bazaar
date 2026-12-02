// @ts-expect-error no declaration file for better-sqlite3
import Database from "better-sqlite3";
import { uuidv4, uuidv7 } from "uuidv7";
import _ from "lodash";
import { mergeDoc } from "./merge.ts";

import type {
  CollectionGetAllOptions,
  CollectionQueryOptions,
  OrderBy,
} from "@bzr/bazaar-types";
import { getFilter } from "../filter/filter.ts";
import { fieldPath } from "../fields.ts";
import { createSqliteFilter } from "../filter/sqlite-filter.ts";
import type { CollectionDB, SubEntry, IndexDef } from "../names.ts";
import { COLLECTION_PREFIX } from "../names.ts";
import type { SubscriptionChange } from "../../types/api.ts";
import { ok, err } from "../../types/result.ts";
import type { Result } from "../../types/result.ts";
import type { DbError } from "../../types/db-error.ts";
import {
  collectionNotFound,
  duplicateId,
  keyGenFailed,
  externalError,
  invalidQuery,
} from "../../types/db-error.ts";
import { safeTrySync } from "../../utils/safe-try.ts";
import { q, buildJsPredicate } from "../sql-shared.ts";
import { collectionQueryError } from "../query.ts";
import { compareStrings } from "../order.ts";

// ── Module-level filter parsers ─────────────────────────────────

/**
 * A document field's JSON path. Each name is quoted, so a caller's key
 * can't change the SQL.
 */
function jsonPath(key: string): string {
  const path = fieldPath(key)
    .map((p) =>
      typeof p === "number" ? `[${p}]` : `."${p.replace(/[\\"]/g, "\\$&")}"`,
    )
    .join("");
  return `'$${path.replace(/'/g, "''")}'`;
}

/** A document field as SQL. */
const jsonField = (key: string) => `JSON_EXTRACT(data, ${jsonPath(key)})`;

const parseSqlFilter = getFilter(
  createSqliteFilter({
    value: jsonField,
    json: (key) => `data, ${jsonPath(key)}`,
    typed: true,
  }),
);

/** ORDER BY in the shared order (db/order.ts): type rank, then value, then id. */
function orderByClause(orderBy: OrderBy | undefined): string {
  const terms = Object.entries(orderBy ?? {}).flatMap(([key, dir]) => {
    const d = dir === "desc" ? "DESC" : "ASC";
    const type = `JSON_TYPE(data, ${jsonPath(key)})`;
    return [
      `CASE ${type} WHEN 'integer' THEN 1 WHEN 'real' THEN 1 WHEN 'text' THEN 2 WHEN 'true' THEN 3 WHEN 'false' THEN 3 WHEN 'array' THEN 4 WHEN 'object' THEN 5 ELSE 0 END ${d}`,
      `CASE WHEN ${type} IN ('integer', 'real', 'text', 'true', 'false') THEN ${jsonField(key)} END ${d}`,
    ];
  });
  return `ORDER BY ${[...terms, "id ASC"].join(", ")}`;
}

// ── Prefix helpers ──────────────────────────────────────────────

/** Map logical collection name → SQL table name. Reserved names (prefixed _) are unchanged. */
export function sqlCollectionTable(collectionName: string): string {
  if (collectionName.startsWith("_")) return collectionName;
  return COLLECTION_PREFIX + collectionName;
}

/** Strip prefix from SQL table name to get logical collection name. */
export function fromSqlCollectionTable(sqlName: string): string {
  if (sqlName.startsWith(COLLECTION_PREFIX))
    return sqlName.slice(COLLECTION_PREFIX.length);
  return sqlName;
}

// ── CollectionDB creator ────────────────────────────────────────

/** Prepared statements an instance keeps, at most */
const MAX_STATEMENTS = 500;

/**
 * Creates a CollectionDB instance bound to a specific SQLite database.
 *
 * @param dbName - Logical database name
 * @param db - Raw better-sqlite3 Database handle (owned by caller)
 * @param onClose - Optional callback invoked when this CollectionDB is closed
 */
export function createSqliteCollectionDb(
  dbName: string,
  db: InstanceType<typeof Database>,
  onClose?: () => void,
): CollectionDB {
  // ── Lazy prefix migration ────────────────────────────────
  // If this is a legacy CollectionDB (no c$ prefixed tables, but has unprefixed user tables),
  // rename them to use the c$ prefix.
  {
    const allTables = (
      db.prepare("SELECT name FROM sqlite_master WHERE type='table'").all() as {
        name: string;
      }[]
    ).map((r) => r.name);

    const hasPrefixed = allTables.some((n) => n.startsWith(COLLECTION_PREFIX));
    if (!hasPrefixed) {
      const userTables = allTables.filter(
        (n) => !n.startsWith("_") && !n.startsWith(COLLECTION_PREFIX),
      );
      for (const t of userTables) {
        const newName = COLLECTION_PREFIX + t;
        db.exec(`ALTER TABLE ${q(t)} RENAME TO ${q(newName)}`);
        // Triggers are auto-renamed by SQLite on table rename — but their
        // body still references the old notify string. Recreate them.
        const triggerPrefix = t.replace(/"/g, "");
        db.exec(
          `DROP TRIGGER IF EXISTS ${q(triggerPrefix + "__after_insert")}`,
        );
        db.exec(
          `DROP TRIGGER IF EXISTS ${q(triggerPrefix + "__after_update")}`,
        );
        db.exec(
          `DROP TRIGGER IF EXISTS ${q(triggerPrefix + "__after_delete")}`,
        );
        // Recreate triggers with the new SQL table name
        const nq = newName.replace(/'/g, "''");
        db.exec(`
          CREATE TRIGGER IF NOT EXISTS ${q(newName.replace(/"/g, "") + "__after_insert")} AFTER INSERT ON ${q(newName)}
          BEGIN SELECT _bzr_notify('${nq}', 'insert', NULL, NEW.data); END;
        `);
        db.exec(`
          CREATE TRIGGER IF NOT EXISTS ${q(newName.replace(/"/g, "") + "__after_update")} AFTER UPDATE ON ${q(newName)}
          BEGIN SELECT _bzr_notify('${nq}', 'update', OLD.data, NEW.data); END;
        `);
        db.exec(`
          CREATE TRIGGER IF NOT EXISTS ${q(newName.replace(/"/g, "") + "__after_delete")} AFTER DELETE ON ${q(newName)}
          BEGIN SELECT _bzr_notify('${nq}', 'delete', OLD.data, NULL); END;
        `);
        // Also rename indices
        const indices = (
          db
            .prepare(
              "SELECT name FROM sqlite_master WHERE type='index' AND tbl_name=?",
            )
            .all(newName) as { name: string }[]
        ).filter((r) => r.name.startsWith("idx_" + t + "_"));
        for (const idx of indices) {
          const newIdxName = idx.name.replace(
            "idx_" + t + "_",
            "idx_" + newName + "_",
          );
          // SQLite doesn't support ALTER INDEX RENAME, so we skip — indices still work
          // after table rename, they just have the old name. This is acceptable.
          void newIdxName;
        }
      }
    }
  }

  // Per-instance state
  const subscriptions: Record<string, Record<string, SubEntry>> = {};

  // Register the notification function for triggers.
  // Must NOT use directOnly so triggers can call it.
  db.function(
    "_bzr_notify",
    { deterministic: false },
    (
      tableName: unknown,
      changeType: unknown,
      oldData: unknown,
      newData: unknown,
    ) => {
      const col = tableName as string;
      const subs = subscriptions[col];
      if (subs == null) return 0;

      const oldDoc = oldData != null ? JSON.parse(oldData as string) : null;
      const newDoc = newData != null ? JSON.parse(newData as string) : null;
      const docId = newDoc?.id ?? oldDoc?.id;

      for (const sId in subs) {
        const sub = subs[sId]!;
        if (!sub.onChange) continue;

        if (sub.docId !== undefined) {
          // subscribeOne
          if (docId !== sub.docId) continue;
          // A write that changed nothing isn't a change
          if (_.isEqual(oldDoc, newDoc)) continue;
          sub.onChange(null, { oldDoc, newDoc });
          continue;
        }

        if (sub.jsPredicate) {
          // subscribeAll
          const oldMatches = oldDoc != null ? sub.jsPredicate(oldDoc) : false;
          const newMatches = newDoc != null ? sub.jsPredicate(newDoc) : false;

          if (!oldMatches && !newMatches) continue;

          if (oldMatches && newMatches) {
            if (!_.isEqual(oldDoc, newDoc)) {
              sub.onChange(null, { oldDoc, newDoc });
            }
          } else if (oldMatches && !newMatches) {
            sub.onChange(null, { oldDoc, newDoc: null });
          } else {
            // !oldMatches && newMatches
            sub.onChange(null, { oldDoc: null, newDoc });
          }
        }
      }
      return 0;
    },
  );

  // ── Internal helpers ──────────────────────────────────────

  // Preparing costs more than running a simple statement: keep them, by SQL.
  // Filters put field names into SQL, so the set is bounded.
  const statements = new Map<string, Database.Statement>();
  function prepare(sql: string): Database.Statement {
    let statement = statements.get(sql);
    if (statement == null) {
      if (statements.size >= MAX_STATEMENTS) statements.clear();
      statement = db.prepare(sql);
      statements.set(sql, statement);
    }
    return statement;
  }

  function validateCollection(collectionName: string): Result<void, DbError> {
    const sqlName = sqlCollectionTable(collectionName);
    const row = prepare(
      "SELECT name FROM sqlite_master WHERE type='table' AND name=?",
    ).get(sqlName);
    if (row == null) {
      return err(collectionNotFound(collectionName));
    }
    return ok(undefined);
  }

  /** Create the SQL table + triggers. `sqlName` is the actual SQL table name (already prefixed). */
  function createTableWithTriggers(sqlName: string) {
    db.exec(
      `CREATE TABLE IF NOT EXISTS ${q(sqlName)} (id TEXT PRIMARY KEY, data TEXT NOT NULL)`,
    );

    // Create triggers for subscription notifications
    const triggerPrefix = sqlName.replace(/"/g, "");
    const escaped = sqlName.replace(/'/g, "''");
    db.exec(`
      CREATE TRIGGER IF NOT EXISTS ${q(triggerPrefix + "__after_insert")} AFTER INSERT ON ${q(sqlName)}
      BEGIN SELECT _bzr_notify('${escaped}', 'insert', NULL, NEW.data); END;
    `);
    db.exec(`
      CREATE TRIGGER IF NOT EXISTS ${q(triggerPrefix + "__after_update")} AFTER UPDATE ON ${q(sqlName)}
      BEGIN SELECT _bzr_notify('${escaped}', 'update', OLD.data, NEW.data); END;
    `);
    db.exec(`
      CREATE TRIGGER IF NOT EXISTS ${q(triggerPrefix + "__after_delete")} AFTER DELETE ON ${q(sqlName)}
      BEGIN SELECT _bzr_notify('${escaped}', 'delete', OLD.data, NULL); END;
    `);

    if (subscriptions[sqlName] == null) subscriptions[sqlName] = {};
  }

  function tableExists(collectionName: string): boolean {
    const sqlName = sqlCollectionTable(collectionName);
    return (
      prepare(
        "SELECT name FROM sqlite_master WHERE type='table' AND name=?",
      ).get(sqlName) != null
    );
  }

  /** Build WHERE clause from filter queryOptions. */
  function buildWhereClause(queryOptions: {
    filter?: Record<string, unknown>;
  }): { where: string; params: unknown[] } {
    if (queryOptions.filter) {
      const filterResult = parseSqlFilter(
        queryOptions.filter as Record<string, unknown>,
      );
      if (filterResult.sql && filterResult.sql !== "1") {
        return {
          where: `WHERE ${filterResult.sql}`,
          params: filterResult.params,
        };
      }
    }
    return { where: "", params: [] };
  }

  function buildLimitClause(
    startOffset?: number,
    endOffset?: number,
  ): { clause: string; params: unknown[] } {
    if (endOffset != null) {
      const offset = startOffset ?? 0;
      const limit = Math.max(0, endOffset - offset);
      return { clause: `LIMIT ? OFFSET ?`, params: [limit, offset] };
    }
    if (startOffset != null) {
      // No end → read to the end, use a very large limit
      return { clause: `LIMIT -1 OFFSET ?`, params: [startOffset] };
    }
    return { clause: "", params: [] };
  }

  // ── CollectionDB instance ──────────────────────────────────────────

  return {
    name: dbName,

    close: async function (): Promise<void> {
      onClose?.();
      // Clear per-instance state
      statements.clear();
      for (const k of Object.keys(subscriptions)) delete subscriptions[k];
    },

    getOne: async function <T>(collectionName: string, docId: string) {
      const v = validateCollection(collectionName);
      if (!v.success) return v;
      const t = q(sqlCollectionTable(collectionName));
      const row = prepare(`SELECT data FROM ${t} WHERE id = ?`).get(docId) as
        | { data: string }
        | undefined;
      if (!row) return ok(null as T | null);
      return ok(JSON.parse(row.data) as T);
    },

    getMany: async function <T>(collectionName: string, docIds: string[]) {
      const v = validateCollection(collectionName);
      if (!v.success) return v;
      if (docIds.length === 0) return ok([] as T[]);
      const t = q(sqlCollectionTable(collectionName));
      const placeholders = docIds.map(() => "?").join(",");
      const rows = prepare(
        `SELECT id, data FROM ${t} WHERE id IN (${placeholders})`,
      ).all(...docIds) as { id: string; data: string }[];
      // In the order asked for
      const byId = new Map(rows.map((r) => [r.id, JSON.parse(r.data) as T]));
      return ok(docIds.flatMap((id) => (byId.has(id) ? [byId.get(id)!] : [])));
    },

    getAll: async function <T>(
      collectionName: string,
      queryOptions: CollectionGetAllOptions = {},
    ) {
      const v = validateCollection(collectionName);
      if (!v.success) return v;

      const e = collectionQueryError(queryOptions);
      if (e != null) return err(invalidQuery(e));

      const { startOffset, endOffset, orderBy, filter } = queryOptions;
      const { where, params: whereParams } = buildWhereClause({ filter });
      const { clause: limitClause, params: limitParams } = buildLimitClause(
        startOffset,
        endOffset,
      );

      const t = q(sqlCollectionTable(collectionName));
      const sql = `SELECT data FROM ${t} ${where} ${orderByClause(orderBy)} ${limitClause}`;
      const allParams = [...whereParams, ...limitParams];

      const rows = prepare(sql).all(...allParams) as { data: string }[];
      return ok(rows.map((r) => JSON.parse(r.data) as T));
    },

    insertOne: async function (
      collectionName: string,
      doc: Record<string, unknown>,
      options: { genId?: () => string; conflict?: string } = {},
    ) {
      const v = validateCollection(collectionName);
      if (!v.success) return v;

      const t = q(sqlCollectionTable(collectionName));
      let genId = uuidv7;
      if (options.genId) {
        genId = options.genId;
        delete options.genId;
      }
      let generated = false;
      if (doc.id == null) {
        doc.id = genId();
        generated = true;
      }

      for (let failsafe = 0; failsafe < 10; failsafe++) {
        const [runErr] = safeTrySync(() => {
          if (options.conflict === "replace") {
            prepare(
              `INSERT INTO ${t} (id, data) VALUES (?, ?)
               ON CONFLICT(id) DO UPDATE SET data = excluded.data`,
            ).run(doc.id, JSON.stringify(doc));
          } else {
            prepare(`INSERT INTO ${t} (id, data) VALUES (?, ?)`).run(
              doc.id,
              JSON.stringify(doc),
            );
          }
        });

        if (runErr == null) {
          return ok(doc.id as string);
        }

        if (
          runErr instanceof Error &&
          runErr.message.includes("UNIQUE constraint failed")
        ) {
          if (!generated) {
            return err(duplicateId());
          }
          doc.id = genId();
          continue;
        }
        return err(externalError(runErr));
      }
      return err(keyGenFailed());
    },

    updateOne: async function (
      collectionName: string,
      doc: Record<string, unknown>,
    ) {
      const v = validateCollection(collectionName);
      if (!v.success) return v;

      const t = q(sqlCollectionTable(collectionName));
      const row = prepare(`SELECT data FROM ${t} WHERE id = ?`).get(doc.id) as
        | { data: string }
        | undefined;
      if (!row) return ok(undefined);

      const existing = JSON.parse(row.data);
      mergeDoc(existing, doc);

      prepare(`UPDATE ${t} SET data = ? WHERE id = ?`).run(
        JSON.stringify(existing),
        doc.id,
      );
      return ok(undefined);
    },

    replaceOne: async function (
      collectionName: string,
      doc: Record<string, unknown>,
    ) {
      const v = validateCollection(collectionName);
      if (!v.success) return v;

      const t = q(sqlCollectionTable(collectionName));
      const row = prepare(`SELECT id FROM ${t} WHERE id = ?`).get(doc.id);
      if (row == null) return ok(undefined);

      prepare(`UPDATE ${t} SET data = ? WHERE id = ?`).run(
        JSON.stringify(doc),
        doc.id,
      );
      return ok(undefined);
    },

    deleteOne: async function (collectionName: string, docId: string) {
      const v = validateCollection(collectionName);
      if (!v.success) return v;
      const t = q(sqlCollectionTable(collectionName));
      prepare(`DELETE FROM ${t} WHERE id = ?`).run(docId);
      return ok(undefined);
    },

    deleteAll: async function (
      collectionName: string,
      queryOptions: CollectionQueryOptions = {},
    ) {
      const v = validateCollection(collectionName);
      if (!v.success) return v;

      const { filter } = queryOptions;
      const e = collectionQueryError({ filter });
      if (e != null) return err(invalidQuery(e));
      const { where, params } = buildWhereClause({ filter });
      const t = q(sqlCollectionTable(collectionName));

      // One by one in id order, so subscribers get the changes in that order
      const ids = prepare(`SELECT id FROM ${t} ${where} ORDER BY id`).all(
        ...params,
      ) as { id: string }[];
      const del = prepare(`DELETE FROM ${t} WHERE id = ?`);
      db.transaction(() => ids.forEach(({ id }) => del.run(id)))();
      return ok(undefined);
    },

    subscribeOne: async function (collectionName: string, docId: string) {
      const v = validateCollection(collectionName);
      if (!v.success) return v;

      const sqlName = sqlCollectionTable(collectionName);
      const sId = uuidv4();

      if (subscriptions[sqlName] == null) subscriptions[sqlName] = {};
      subscriptions[sqlName][sId] = {
        docId,
      };

      const close = function () {
        if (subscriptions[sqlName]?.[sId] != null) {
          delete subscriptions[sqlName][sId];
        }
      };
      const each = function (
        onChange: (err: Error | null, change: SubscriptionChange) => void,
      ) {
        if (subscriptions[sqlName]?.[sId] != null) {
          subscriptions[sqlName]![sId]!.onChange = onChange;
        }
      };
      return ok({ close, each });
    },

    subscribeAll: async function (
      collectionName: string,
      queryOptions: CollectionGetAllOptions = {},
    ) {
      const v = validateCollection(collectionName);
      if (!v.success) return v;
      const e = collectionQueryError({ filter: queryOptions.filter });
      if (e != null) return err(invalidQuery(e));

      const sqlName = sqlCollectionTable(collectionName);
      const sId = uuidv4();

      // Build JS predicate for matching changes
      const jsPredicate = buildJsPredicate(queryOptions);

      if (subscriptions[sqlName] == null) subscriptions[sqlName] = {};
      subscriptions[sqlName][sId] = {
        jsPredicate,
      };

      const close = function () {
        if (subscriptions[sqlName]?.[sId] != null) {
          delete subscriptions[sqlName][sId];
        }
      };
      const each = function (
        onChange: (err: Error | null, change: SubscriptionChange) => void,
      ) {
        if (subscriptions[sqlName]?.[sId] != null) {
          subscriptions[sqlName]![sId]!.onChange = onChange;
        }
      };
      return ok({ close, each });
    },

    schema: {
      createCollection: async function (collectionName: string) {
        if (tableExists(collectionName)) return ok(false);

        createTableWithTriggers(sqlCollectionTable(collectionName));
        return ok(true);
      },

      dropCollection: async function (collectionName: string) {
        const sqlName = sqlCollectionTable(collectionName);
        db.exec(`DROP TABLE IF EXISTS ${q(sqlName)}`);
        // Triggers and indices are auto-dropped with the table
        delete subscriptions[sqlName];
        return ok(undefined as void);
      },

      listCollections: async function () {
        const rows = prepare(
          "SELECT name FROM sqlite_master WHERE type='table'",
        ).all() as { name: string }[];
        // Return logical names: strip c$ prefix for user collections,
        // keep reserved names (starting with _) as-is
        return ok(
          rows
            .map((r) => r.name)
            .filter((n) => n.startsWith(COLLECTION_PREFIX) || n.startsWith("_"))
            .map(fromSqlCollectionTable)
            .sort(compareStrings),
        );
      },
    },

    getStats: async function (): Promise<unknown> {
      // Stats require file-level info; caller can check file size externally
      return [];
    },

    setIndices: async function (
      collectionName: string,
      indexDefs: IndexDef,
    ): Promise<void> {
      const sqlName = sqlCollectionTable(collectionName);
      for (const [name, def] of Object.entries(indexDefs)) {
        const fields = Array.isArray(def) ? def : [def];
        const cols = fields.map(jsonField).join(", ");
        db.exec(
          `CREATE INDEX IF NOT EXISTS ${q(`idx_${sqlName}_${name}`)} ON ${q(sqlName)} (${cols})`,
        );
      }
    },
  };
}

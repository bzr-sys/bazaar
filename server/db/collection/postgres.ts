import pg from "pg";
import { uuidv4, uuidv7 } from "uuidv7";
import _ from "lodash";
import { mergeDoc } from "./merge.ts";

import type {
  CollectionGetAllOptions,
  CollectionQueryOptions,
  OrderBy,
} from "@bzr/bazaar-types";
import { getFilter } from "../filter/filter.ts";
import type { CollectionDB, SubEntry, IndexDef } from "../names.ts";
import { COLLECTION_PREFIX } from "../names.ts";
import type { SubscriptionChange } from "../../types/api.ts";
import { jsonbField, pgFilter } from "../filter/pg-filter.ts";
import { ok, err } from "../../types/result.ts";
import type { Result } from "../../types/result.ts";
import type { DbError } from "../../types/db-error.ts";
import {
  collectionNotFound,
  databaseNotFound,
  duplicateId,
  keyGenFailed,
  externalError,
  invalidQuery,
} from "../../types/db-error.ts";
import { collectionQueryError } from "../query.ts";
import { compareStrings } from "../order.ts";
import { safeTry } from "../../utils/safe-try.ts";
import { q, fqt, renumberParams, buildJsPredicate } from "../sql-shared.ts";

// ── Module-level filter parsers ─────────────────────────────────
const parsePgFilter = getFilter(pgFilter);

/** ORDER BY in the shared order (db/order.ts): type rank, then value, then id. */
function orderByClause(orderBy: OrderBy | undefined): string {
  const terms = Object.entries(orderBy ?? {}).flatMap(([key, dir]) => {
    const d = dir === "desc" ? "DESC" : "ASC";
    const { json, text } = jsonbField(key);
    const type = `jsonb_typeof(${json})`;
    return [
      `CASE ${type} WHEN 'number' THEN 1 WHEN 'string' THEN 2 WHEN 'boolean' THEN 3 WHEN 'array' THEN 4 WHEN 'object' THEN 5 ELSE 0 END ${d}`,
      `CASE WHEN ${type} = 'number' THEN ${text}::numeric END ${d}`,
      `CASE WHEN ${type} = 'string' THEN ${text} END COLLATE "C" ${d}`,
      `CASE WHEN ${type} = 'boolean' THEN ${text}::boolean END ${d}`,
    ];
  });
  return `ORDER BY ${[...terms, 'id COLLATE "C" ASC'].join(", ")}`;
}

// ── Module-level query builder helpers ──────────────────────────

function buildWhereClause(queryOptions: { filter?: Record<string, unknown> }): {
  where: string;
  params: unknown[];
  paramCount: number;
} {
  if (queryOptions.filter) {
    const filterResult = parsePgFilter(queryOptions.filter);
    if (filterResult.sql && filterResult.sql !== "1=1") {
      const renumbered = renumberParams(filterResult.sql, 1);
      return {
        where: `WHERE ${renumbered}`,
        params: filterResult.params,
        paramCount: filterResult.params.length,
      };
    }
  }
  return { where: "", params: [], paramCount: 0 };
}

function buildLimitClause(
  startOffset: number | undefined,
  endOffset: number | undefined,
  paramStartIdx: number,
): { clause: string; params: unknown[] } {
  if (endOffset != null) {
    const offset = startOffset ?? 0;
    const limit = Math.max(0, endOffset - offset);
    return {
      clause: `LIMIT $${paramStartIdx} OFFSET $${paramStartIdx + 1}`,
      params: [limit, offset],
    };
  }
  if (startOffset != null) {
    return { clause: `OFFSET $${paramStartIdx}`, params: [startOffset] };
  }
  return { clause: "", params: [] };
}

// ── Context type for factory-provided dependencies ──────────────

export interface PostgresCollectionCtx {
  schema: string;
  logicalName: string;
  getPool: () => pg.Pool;
  namespaceMode: "prefix" | "schema";
  subscriptions: Record<string, Record<string, Record<string, SubEntry>>>;
  dispatchChange: (
    schema: string,
    col: string,
    oldDoc: Record<string, unknown> | null,
    newDoc: Record<string, unknown> | null,
  ) => void;
  ensureSchema: (schema: string) => Promise<void>;
  knownSchemas: Set<string>;
}

// ── CollectionDB creator ────────────────────────────────────────

export function createPostgresCollectionDb(
  ctx: PostgresCollectionCtx,
): CollectionDB {
  const {
    schema,
    logicalName,
    getPool,
    namespaceMode,
    subscriptions,
    dispatchChange,
    ensureSchema,
    knownSchemas,
  } = ctx;

  // ── Prefix helpers (depend on namespaceMode) ────────────────

  function sqlCollectionTable(collectionName: string): string {
    if (collectionName.startsWith("_")) return collectionName;
    if (namespaceMode === "schema") return collectionName;
    return COLLECTION_PREFIX + collectionName;
  }

  function fromSqlCollectionTable(sqlName: string): string {
    if (namespaceMode === "schema") return sqlName;
    if (sqlName.startsWith(COLLECTION_PREFIX))
      return sqlName.slice(COLLECTION_PREFIX.length);
    return sqlName;
  }

  // ── Internal helpers ──────────────────────────────────────

  async function validateSchema_(): Promise<Result<void, DbError>> {
    const [e, res] = await safeTry(
      getPool().query(
        `SELECT schema_name FROM information_schema.schemata WHERE schema_name = $1`,
        [schema],
      ),
    );
    if (e) return err(externalError(e));
    if (res.rows.length === 0) {
      return err(databaseNotFound(schema));
    }
    return ok(undefined);
  }

  async function validateCollection(
    col: string,
  ): Promise<Result<void, DbError>> {
    const schemaResult = await validateSchema_();
    if (!schemaResult.success) return schemaResult;
    const [e, res] = await safeTry(
      getPool().query(
        `SELECT table_name FROM information_schema.tables WHERE table_schema = $1 AND table_name = $2`,
        [schema, col],
      ),
    );
    if (e) return err(externalError(e));
    if (res.rows.length === 0) {
      return err(collectionNotFound(fromSqlCollectionTable(col)));
    }
    return ok(undefined);
  }

  async function tableExists(col: string): Promise<boolean> {
    const res = await getPool().query(
      `SELECT table_name FROM information_schema.tables WHERE table_schema = $1 AND table_name = $2`,
      [schema, col],
    );
    return res.rows.length > 0;
  }

  async function createTable(col: string) {
    await getPool().query(
      `CREATE TABLE IF NOT EXISTS ${fqt(schema, col)} (id TEXT PRIMARY KEY, data JSONB NOT NULL)`,
    );
    if (subscriptions[schema] == null) subscriptions[schema] = {};
    if (subscriptions[schema][col] == null) subscriptions[schema][col] = {};
  }

  // ── CollectionDB instance ─────────────────────────────────

  return {
    name: logicalName ?? schema,

    close: async function (): Promise<void> {
      delete subscriptions[schema];
      knownSchemas.delete(schema);
    },

    getOne: async function <T>(collectionName: string, docId: string) {
      const s = sqlCollectionTable(collectionName);
      const v = await validateCollection(s);
      if (!v.success) return v;
      const [e, res] = await safeTry(
        getPool().query(`SELECT data FROM ${fqt(schema, s)} WHERE id = $1`, [
          docId,
        ]),
      );
      if (e) return err(externalError(e));
      if (res.rows.length === 0) return ok(null as T | null);
      return ok(res.rows[0].data as T | null);
    },

    getMany: async function <T>(collectionName: string, docIds: string[]) {
      const s = sqlCollectionTable(collectionName);
      const v = await validateCollection(s);
      if (!v.success) return v;
      if (docIds.length === 0) return ok([] as T[]);
      const [e, res] = await safeTry(
        getPool().query(
          `SELECT data FROM ${fqt(schema, s)} WHERE id = ANY($1)`,
          [docIds],
        ),
      );
      if (e) return err(externalError(e));
      // In the order asked for
      const byId = new Map(
        res.rows.map((r: { data: Record<string, unknown> }) => [
          String(r.data.id),
          r.data,
        ]),
      );
      return ok(
        docIds.flatMap((id) => (byId.has(id) ? [byId.get(id)] : [])) as T[],
      );
    },

    getAll: async function <T>(
      collectionName: string,
      queryOptions: CollectionGetAllOptions = {},
    ) {
      const s = sqlCollectionTable(collectionName);
      const v = await validateCollection(s);
      if (!v.success) return v;

      const qe = collectionQueryError(queryOptions);
      if (qe != null) return err(invalidQuery(qe));

      const { startOffset, endOffset, orderBy, filter } = queryOptions;
      const {
        where,
        params: whereParams,
        paramCount,
      } = buildWhereClause({ filter });
      const { clause: limitClause, params: limitParams } = buildLimitClause(
        startOffset,
        endOffset,
        paramCount + 1,
      );

      const sql = `SELECT data FROM ${fqt(schema, s)} ${where} ${orderByClause(orderBy)} ${limitClause}`;
      const allParams = [...whereParams, ...limitParams];

      const [e, res] = await safeTry(getPool().query(sql, allParams));
      if (e) return err(externalError(e));
      return ok(
        res.rows.map((r: { data: Record<string, unknown> }) => r.data) as T[],
      );
    },

    insertOne: async function (
      collectionName: string,
      doc: Record<string, unknown>,
      options: { genId?: () => string; conflict?: string } = {},
    ) {
      const s = sqlCollectionTable(collectionName);
      const v = await validateCollection(s);
      if (!v.success) return v;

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
        if (options.conflict === "replace") {
          const [e, res] = await safeTry(
            getPool().query(
              `INSERT INTO ${fqt(schema, s)} (id, data) VALUES ($1, $2)
             ON CONFLICT(id) DO UPDATE SET data = EXCLUDED.data
             RETURNING (SELECT data FROM ${fqt(schema, s)} WHERE id = $1) AS old_data, data AS new_data`,
              [doc.id, JSON.stringify(doc)],
            ),
          );
          if (e) {
            if ((e as { code?: string }).code === "23505") {
              if (!generated) return err(duplicateId());
              doc.id = genId();
              continue;
            }
            return err(externalError(e));
          }
          const row = res.rows[0];
          const oldDoc = row.old_data ?? null;
          const newDoc = row.new_data;
          dispatchChange(schema, s, oldDoc, newDoc);
        } else {
          const [e] = await safeTry(
            getPool().query(
              `INSERT INTO ${fqt(schema, s)} (id, data) VALUES ($1, $2)`,
              [doc.id, JSON.stringify(doc)],
            ),
          );
          if (e) {
            if ((e as { code?: string }).code === "23505") {
              if (!generated) return err(duplicateId());
              doc.id = genId();
              continue;
            }
            return err(externalError(e));
          }
          // As stored, not the caller's object
          dispatchChange(schema, s, null, JSON.parse(JSON.stringify(doc)));
        }
        return ok(doc.id as string);
      }
      return err(keyGenFailed());
    },

    updateOne: async function (
      collectionName: string,
      doc: Record<string, unknown>,
    ) {
      const s = sqlCollectionTable(collectionName);
      const v = await validateCollection(s);
      if (!v.success) return v;

      const [fetchErr, fetchRes] = await safeTry(
        getPool().query(`SELECT data FROM ${fqt(schema, s)} WHERE id = $1`, [
          doc.id,
        ]),
      );
      if (fetchErr) return err(externalError(fetchErr));
      if (fetchRes.rows.length === 0) return ok(undefined);

      const existing = fetchRes.rows[0].data;
      const _oldDoc = _.cloneDeep(existing);
      mergeDoc(existing, doc);

      const [e, res] = await safeTry(
        getPool().query(
          `UPDATE ${fqt(schema, s)} SET data = $1 WHERE id = $2
         RETURNING old.data AS old_data, new.data AS new_data`,
          [JSON.stringify(existing), doc.id],
        ),
      );
      if (e) return err(externalError(e));
      if (res.rows.length > 0) {
        dispatchChange(schema, s, res.rows[0].old_data, res.rows[0].new_data);
      }
      return ok(undefined);
    },

    replaceOne: async function (
      collectionName: string,
      doc: Record<string, unknown>,
    ) {
      const s = sqlCollectionTable(collectionName);
      const v = await validateCollection(s);
      if (!v.success) return v;

      const [e, res] = await safeTry(
        getPool().query(
          `UPDATE ${fqt(schema, s)} SET data = $1 WHERE id = $2
         RETURNING old.data AS old_data, new.data AS new_data`,
          [JSON.stringify(doc), doc.id],
        ),
      );
      if (e) return err(externalError(e));
      if (res.rows.length > 0) {
        dispatchChange(schema, s, res.rows[0].old_data, res.rows[0].new_data);
      }
      return ok(undefined);
    },

    deleteOne: async function (collectionName: string, docId: string) {
      const s = sqlCollectionTable(collectionName);
      const v = await validateCollection(s);
      if (!v.success) return v;

      const [e, res] = await safeTry(
        getPool().query(
          `DELETE FROM ${fqt(schema, s)} WHERE id = $1
         RETURNING old.data AS old_data`,
          [docId],
        ),
      );
      if (e) return err(externalError(e));
      if (res.rows.length > 0) {
        dispatchChange(schema, s, res.rows[0].old_data, null);
      }
      return ok(undefined);
    },

    deleteAll: async function (
      collectionName: string,
      queryOptions: CollectionQueryOptions = {},
    ) {
      const s = sqlCollectionTable(collectionName);
      const v = await validateCollection(s);
      if (!v.success) return v;

      const { filter } = queryOptions;
      const qe = collectionQueryError({ filter });
      if (qe != null) return err(invalidQuery(qe));
      const { where, params } = buildWhereClause({ filter });

      const [e, res] = await safeTry(
        getPool().query(
          `DELETE FROM ${fqt(schema, s)} ${where} RETURNING old.data AS old_data`,
          params,
        ),
      );
      if (e) return err(externalError(e));

      // Changes of one write go out in id order
      const rows = (res.rows as { old_data: Record<string, unknown> }[]).sort(
        (a, b) => compareStrings(String(a.old_data.id), String(b.old_data.id)),
      );
      for (const row of rows) dispatchChange(schema, s, row.old_data, null);
      return ok(undefined);
    },

    subscribeOne: async function (collectionName: string, docId: string) {
      const s = sqlCollectionTable(collectionName);
      const v = await validateCollection(s);
      if (!v.success) return v;

      const sId = uuidv4();

      if (subscriptions[schema] == null) subscriptions[schema] = {};
      if (subscriptions[schema][s] == null) subscriptions[schema][s] = {};
      subscriptions[schema][s][sId] = {
        docId,
      };

      return ok({
        close: function () {
          if (subscriptions[schema]?.[s]?.[sId] != null) {
            delete subscriptions[schema][s][sId];
          }
        },
        each: function (
          onChange: (err: Error | null, change: SubscriptionChange) => void,
        ) {
          if (subscriptions[schema]?.[s]?.[sId] != null) {
            subscriptions[schema]![s]![sId]!.onChange = onChange;
          }
        },
      });
    },

    subscribeAll: async function (
      collectionName: string,
      queryOptions: CollectionGetAllOptions = {},
    ) {
      const s = sqlCollectionTable(collectionName);
      const v = await validateCollection(s);
      if (!v.success) return v;
      const qe = collectionQueryError({ filter: queryOptions.filter });
      if (qe != null) return err(invalidQuery(qe));

      const sId = uuidv4();

      const jsPredicate = buildJsPredicate(queryOptions);

      if (subscriptions[schema] == null) subscriptions[schema] = {};
      if (subscriptions[schema][s] == null) subscriptions[schema][s] = {};
      subscriptions[schema][s][sId] = {
        jsPredicate,
      };

      return ok({
        close: function () {
          if (subscriptions[schema]?.[s]?.[sId] != null) {
            delete subscriptions[schema][s][sId];
          }
        },
        each: function (
          onChange: (err: Error | null, change: SubscriptionChange) => void,
        ) {
          if (subscriptions[schema]?.[s]?.[sId] != null) {
            subscriptions[schema]![s]![sId]!.onChange = onChange;
          }
        },
      });
    },

    schema: {
      createCollection: async function (collectionName: string) {
        await ensureSchema(schema);
        const s = sqlCollectionTable(collectionName);

        if (await tableExists(s)) return ok(false);

        // Created at once elsewhere: Postgres may refuse the second
        // `CREATE TABLE IF NOT EXISTS` with a duplicate key
        const [e] = await safeTry(createTable(s));
        if (e == null) return ok(true);
        if (await tableExists(s)) return ok(false);
        return err(externalError(e));
      },

      dropCollection: async function (collectionName: string) {
        const sv = await validateSchema_();
        if (!sv.success) return sv;
        const s = sqlCollectionTable(collectionName);
        const [e] = await safeTry(
          getPool().query(`DROP TABLE IF EXISTS ${fqt(schema, s)}`),
        );
        if (e) return err(externalError(e));
        if (subscriptions[schema] != null) {
          delete subscriptions[schema][s];
        }
        return ok(undefined);
      },

      listCollections: async function () {
        const sv = await validateSchema_();
        if (!sv.success) return sv;
        const [e, res] = await safeTry(
          getPool().query(
            `SELECT table_name FROM information_schema.tables WHERE table_schema = $1`,
            [schema],
          ),
        );
        if (e) return err(externalError(e));
        if (namespaceMode === "schema") {
          return ok(
            res.rows
              .map((r: { table_name: string }) => r.table_name)
              .sort(compareStrings),
          );
        }
        return ok(
          res.rows
            .map((r: { table_name: string }) => r.table_name)
            .filter(
              (n: string) =>
                n.startsWith(COLLECTION_PREFIX) || n.startsWith("_"),
            )
            .map(fromSqlCollectionTable)
            .sort(compareStrings),
        );
      },
    },

    getStats: async function (): Promise<unknown> {
      try {
        const res = await getPool().query(
          `SELECT SUM(pg_total_relation_size(quote_ident(table_schema) || '.' || quote_ident(table_name)))::bigint AS size_bytes
           FROM information_schema.tables WHERE table_schema = $1`,
          [schema],
        );
        return { storageBytes: Number(res.rows[0]?.size_bytes ?? 0) };
      } catch {
        return [];
      }
    },

    setIndices: async function (
      collectionName: string,
      indexDefs: IndexDef,
    ): Promise<void> {
      const s = sqlCollectionTable(collectionName);
      for (const [name, def] of Object.entries(indexDefs)) {
        const fields = Array.isArray(def) ? def : [def];
        const cols = fields.map((f) => jsonbField(f).json).join(", ");
        await getPool().query(
          `CREATE INDEX IF NOT EXISTS ${q(`idx_${s}_${name}`)} ON ${fqt(schema, s)} (${cols})`,
        );
      }
    },
  };
}

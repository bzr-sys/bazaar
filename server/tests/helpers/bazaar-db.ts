/**
 * Raw access to the bazaar tables for test setup and assertions, with the
 * document-style calls tests use. Rows come back as documents (null columns
 * left out), like the stores return them.
 */
import type { AnyDoc, FilterObject, OrderBy } from "@bzr/bazaar-types";
import type { TableDB } from "../../db/table/types.ts";
import type { Result } from "../../types/result.ts";
import type { DbError } from "../../types/db-error.ts";
import { ok } from "../../types/result.ts";

function toDoc<T>(row: Record<string, unknown>): T {
  const doc: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(row)) if (v !== null) doc[k] = v;
  return doc as T;
}

export type BazaarTestDb = ReturnType<typeof bazaarTables>;

export function bazaarDb(dbs: { bazaar: TableDB }): BazaarTestDb {
  return bazaarTables(dbs.bazaar);
}

export function bazaarTables(db: TableDB) {
  return {
    insertOne: (
      table: string,
      doc: Record<string, unknown>,
      opts?: { conflict?: "replace" },
    ): Promise<Result<string, DbError>> =>
      opts?.conflict === "replace"
        ? db.upsert(table, { ...doc })
        : db.insert(table, { ...doc }),
    getOne: async <T = AnyDoc>(
      table: string,
      id: string,
    ): Promise<Result<T | null, DbError>> => {
      const r = await db.getById<Record<string, unknown>>(table, id);
      return r.success ? ok(r.value ? toDoc<T>(r.value) : null) : r;
    },
    getAll: async <T = AnyDoc>(
      table: string,
      opts?: { filter?: FilterObject; orderBy?: OrderBy },
    ): Promise<Result<T[], DbError>> => {
      const r = await db.query<Record<string, unknown>>(table, {
        where: opts?.filter,
        orderBy: opts?.orderBy,
      });
      return r.success ? ok(r.value.map((row) => toDoc<T>(row))) : r;
    },
    getMany: async <T = AnyDoc>(
      table: string,
      ids: string[],
    ): Promise<Result<T[], DbError>> => {
      const r = await db.query<Record<string, unknown>>(table, {
        where: { id: { $in: ids } },
      });
      return r.success ? ok(r.value.map((row) => toDoc<T>(row))) : r;
    },
    updateOne: (
      table: string,
      doc: Record<string, unknown>,
    ): Promise<Result<void, DbError>> =>
      db.update(table, doc.id as string, doc),
    deleteOne: (table: string, id: string): Promise<Result<void, DbError>> =>
      db.delete(table, id),
  };
}

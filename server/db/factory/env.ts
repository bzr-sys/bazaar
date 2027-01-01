import { getSqliteDbFactory } from "./sqlite.ts";
import { getPostgresDbFactory } from "./postgres.ts";
import type { DBFactory } from "./types.ts";
import { err, ok, type Result } from "../../types/result.ts";

/** The DB factory `dbType` names, configured from the env */
export function dbFactoryFromEnv(
  env: NodeJS.ProcessEnv,
  dbType: string,
  usage: "bazaar" | "app",
): Result<DBFactory, string> {
  switch (dbType) {
    case "sqlite":
      return ok(getSqliteDbFactory({ path: env.SQLITE_PATH ?? ".db/sqlite/" }));
    case "postgres":
      return ok(
        getPostgresDbFactory({
          host: env.POSTGRES_HOST ?? "localhost",
          port: Number(env.POSTGRES_PORT) || 5432,
          database: env.POSTGRES_DB ?? "bazaar",
          user: env.POSTGRES_USER ?? "bazaar",
          password: env.POSTGRES_PASSWORD ?? "bazaar",
          namespaceMode: usage === "bazaar" ? "schema" : "prefix",
        }),
      );
    default:
      return err(
        `Unknown CollectionDB type "${dbType}". Supported: sqlite, postgres`,
      );
  }
}

#!/usr/bin/env node
/** Core: one server, no limits and no payments */
import "dotenv/config";
import parseArgs from "minimist";

import { server } from "./server.ts";
import { metricsApp } from "./metrics.ts";
import { getSqliteDbFactory } from "./db/factory/sqlite.ts";
import { getPostgresDbFactory } from "./db/factory/postgres.ts";
import { AppData } from "./appdata/index.ts";
import { createBazaarStores } from "./bazaar/stores.ts";
import { createLocalStores } from "./bazaar/local.ts";
import type { DBFactory } from "./db/factory/types.ts";
import { checkSpace } from "./utils/space.ts";
import { devSecretSettings, isProductionMode } from "./utils/dev-secrets.ts";
import { serverKey } from "./oauth2/signed.ts";
import { nodeLink, SIZES_EVERY_MS } from "./node/node.ts";
import { envType } from "./utils/names.ts";
import {
  logger,
  httpLogger,
  spaceLogger,
  migrationLogger,
  auditSysLogger,
} from "./logger.ts";

const startupLogger = logger.child({ module: "startup" });
import { dashboardUrl } from "./utils/dashboard-url.ts";
import { emailHandlerFromEnv } from "./email/env.ts";
import { pushFromEnv } from "./push/env.ts";
import { rateLimitWatchdog } from "./utils/watchdog.ts";
import { createBytesServed } from "./utils/bytes-served.ts";
import { createApiUsage } from "./utils/api-usage.ts";
import { migrateBazaar, migrateAuditDb } from "./db/lifecycle/migrate.ts";
import { blobStoresFromEnv } from "./blob/from-env.ts";
import { scheduleFileSweep } from "./blob/sweep.ts";
import { createAuditLogger } from "./audit/logger.ts";
import { offloadAuditLogs } from "./audit/offload.ts";
import { cleanupAuditLogs } from "./audit/cleanup.ts";
import type { AuditLogConfig, ServerConfig } from "./types/config.ts";
import { fillClaims } from "./bazaar/fill.ts";
import { fillSlugs } from "./controllers/sites.ts";

const env = process.env.NODE_ENV === "development" ? envType.dev : envType.prod;

// Get command line args
const args = parseArgs(process.argv.slice(2), {
  boolean: "h",
  default: {
    f: "../frontend/dist",
    h: false,
  },
});

if (args.h === true) {
  console.log("bazaar-server [-f path]");
  console.log(
    " -i specify the path to the frontend. It is optional and defaults to '../frontend/dist'.",
  );
  process.exit(0);
}

// Get environment
const port = process.env.PORT ?? 3377;
// Unset: no /metrics. Deployments set it; Prometheus scrapes it internally.
const metricsPort = process.env.METRICS_PORT;

// Signs file URLs; every server of a deployment has the same
const fileUrlSecret = process.env.FILE_URL_SECRET ?? "";
if (fileUrlSecret.length < 32) {
  startupLogger.fatal("Please set FILE_URL_SECRET, 32 or more characters");
  process.exit(1);
}

// Signs server tokens (oauth2/signed.ts). Unset: a new key per start
const signingKey = serverKey(process.env.TOKEN_SIGNING_KEY);
if (!signingKey.success) {
  startupLogger.fatal(`TOKEN_SIGNING_KEY: ${signingKey.error.message}`);
  process.exit(1);
}

const envValue = (name: string) => {
  const value = process.env[name];
  return value != null && value !== "" ? value : undefined;
};
// This server's own URL: issuer and audience of server tokens. None without it
const publicUrl = envValue("PUBLIC_URL");
// Set: this server is a data node of that main server (node/node.ts)
const mainServerUrl = envValue("MAIN_SERVER_URL");
if (mainServerUrl != null && publicUrl == null) {
  startupLogger.fatal("MAIN_SERVER_URL: a data node needs its PUBLIC_URL");
  process.exit(1);
}
const node =
  mainServerUrl != null
    ? nodeLink({
        main: mainServerUrl,
        self: () => publicUrl,
        key: signingKey.value,
      })
    : undefined;

if (isProductionMode(process.env)) {
  const published = devSecretSettings(process.env, { fileUrlSecret });
  if (published.length > 0) {
    startupLogger.fatal(
      `${published.join(", ")}: value published in the repo, refused in production mode. Set your own`,
    );
    process.exit(1);
  }
}

const emailHandlerResult = emailHandlerFromEnv(process.env);
if (!emailHandlerResult.success) {
  startupLogger.fatal(emailHandlerResult.error);
  process.exit(1);
}
const emailHandler = emailHandlerResult.value;
if (process.env.EMAIL_PROVIDER === "mock") {
  startupLogger.info("Using mock email (EMAIL_PROVIDER=mock)");
}

const pushResult = pushFromEnv(process.env);
if (!pushResult.success) {
  startupLogger.fatal(pushResult.error);
  process.exit(1);
}

function getDbFactory(dbType: string, usage: "bazaar" | "app"): DBFactory {
  switch (dbType) {
    case "sqlite":
      return getSqliteDbFactory({
        path: process.env.SQLITE_PATH ?? ".db/sqlite/",
      });
    case "postgres":
      return getPostgresDbFactory({
        host: process.env.POSTGRES_HOST ?? "localhost",
        port: Number(process.env.POSTGRES_PORT) || 5432,
        database: process.env.POSTGRES_DB ?? "bazaar",
        user: process.env.POSTGRES_USER ?? "bazaar",
        password: process.env.POSTGRES_PASSWORD ?? "bazaar",
        namespaceMode: usage === "bazaar" ? "schema" : "prefix",
      });
    default:
      startupLogger.fatal(
        `Unknown CollectionDB type "${dbType}". Supported: sqlite, postgres`,
      );
      process.exit(1);
  }
}

const bazaarDbType = process.env.BAZAAR_DB_TYPE ?? "sqlite";
const appDbType = process.env.APP_DB_TYPE ?? "sqlite";
const bazaarFactory = getDbFactory(bazaarDbType, "bazaar");
const appFactory = getDbFactory(appDbType, "app");

// WorkOS (optional, production only)
const workosApiKey = process.env.WORKOS_API_KEY;
const workosClientId = process.env.WORKOS_CLIENT_ID;
const workosRedirectUri = process.env.WORKOS_REDIRECT_URI;
const workosConfig =
  workosApiKey !== undefined &&
  workosApiKey !== "" &&
  workosClientId !== undefined &&
  workosClientId !== "" &&
  workosRedirectUri !== undefined &&
  workosRedirectUri !== ""
    ? {
        apiKey: workosApiKey,
        clientId: workosClientId,
        redirectUri: workosRedirectUri,
      }
    : undefined;

// Or any OpenID Connect provider (optional)
const oidcIssuer = process.env.OIDC_ISSUER;
const oidcClientId = process.env.OIDC_CLIENT_ID;
const oidcRedirectUri = process.env.OIDC_REDIRECT_URI;
const oidcConfig =
  oidcIssuer != null &&
  oidcIssuer !== "" &&
  oidcClientId != null &&
  oidcClientId !== "" &&
  oidcRedirectUri != null &&
  oidcRedirectUri !== ""
    ? {
        issuer: oidcIssuer,
        clientId: oidcClientId,
        clientSecret:
          process.env.OIDC_CLIENT_SECRET === ""
            ? undefined
            : process.env.OIDC_CLIENT_SECRET,
        redirectUri: oidcRedirectUri,
      }
    : undefined;
const oidcSet = [oidcIssuer, oidcClientId, oidcRedirectUri].filter(
  (v) => v != null && v !== "",
).length;
if (oidcSet > 0 && oidcConfig == null) {
  startupLogger.fatal(
    "Set all of OIDC_ISSUER, OIDC_CLIENT_ID and OIDC_REDIRECT_URI, or none",
  );
  process.exit(1);
}
if (oidcConfig != null && workosConfig != null) {
  startupLogger.fatal("Set either WORKOS_* or OIDC_*, not both");
  process.exit(1);
}

const devLoginSecret =
  process.env.DEV_LOGIN_SECRET !== undefined &&
  process.env.DEV_LOGIN_SECRET !== ""
    ? process.env.DEV_LOGIN_SECRET
    : undefined;

// Audit log configuration
const auditLogConfig: AuditLogConfig = {
  categories: ["mutation"],
  logFailures: true,
  internalRetentionDays: 90,
  cleanupIntervalMs: 6 * 60 * 60 * 1000,
  offloadIntervalMs: 60 * 60 * 1000,
  auditDbName: process.env.AUDIT_DB_NAME ?? "audit",
};

// Initialize and start
process.on("uncaughtException", (err) => {
  startupLogger.fatal(err, "Uncaught exception");
  process.exit(1);
});

process.on("unhandledRejection", (reason) => {
  const err = reason instanceof Error ? reason : new Error(String(reason));
  startupLogger.fatal(err, "Unhandled rejection");
  process.exit(1);
});

void (async () => {
  const bazaarDbName = process.env.BAZAAR_DB_NAME ?? "bazaar";
  const bazaar = await bazaarFactory.openTable(bazaarDbName);
  const auditDb = await bazaarFactory.openTable(auditLogConfig.auditDbName);

  const bazaarMigrateResult = await migrateBazaar(bazaar);
  if (!bazaarMigrateResult.success) {
    migrationLogger.error(
      { error: bazaarMigrateResult.error },
      "Bazaar migrate error",
    );
    // Retry once. Serving without every table and column would fail requests: stop.
    const retryResult = await migrateBazaar(bazaar);
    if (!retryResult.success) {
      migrationLogger.fatal(
        { error: retryResult.error },
        "Bazaar migrate retry error",
      );
      process.exit(1);
    }
  }

  const local = createLocalStores(bazaar);
  // Links open app DBs through `appData`, made from the stores below
  // A data node asks its main server what that keeps
  const stores = createBazaarStores(local, () => appData, node?.route);
  const filled = await fillClaims(local);
  if (!filled.success) {
    migrationLogger.fatal({ error: filled.error }, "Claims fill error");
    process.exit(1);
  }
  // Apps from before slugs get one
  const slugged = await fillSlugs(local);
  if (!slugged.success) {
    migrationLogger.fatal({ error: slugged.error }, "Slugs fill error");
    process.exit(1);
  }
  const appData = new AppData(appFactory, stores);

  // Audit DB migration
  const auditResult = await migrateAuditDb(auditDb);
  if (!auditResult.success) {
    migrationLogger.error(
      { error: auditResult.error },
      "Audit DB migrate error",
    );
  }

  // Workers. A data node tells its main server what its owners' data takes
  if (node != null) {
    setInterval(() => {
      void node.reportSizes(appData).then((sent) => {
        if (!sent.success) {
          spaceLogger.error({ error: sent.error }, "Sizes report failed");
        }
      });
    }, SIZES_EVERY_MS);
  } else {
    const checkDbSpace = checkSpace(stores, appData);
    setInterval(
      () => {
        spaceLogger.info("Check space started");
        void checkDbSpace().then(() => spaceLogger.info("Check space done"));
      },
      60 * 60 * 1000,
    ); // Every hour
  }

  // Blob storage
  const blobStores = blobStoresFromEnv();
  scheduleFileSweep(appData, blobStores.files);

  // Audit logging setup
  const auditLogger = createAuditLogger(auditDb, auditLogConfig);

  // Offload job (hourly)
  const runOffload = offloadAuditLogs(auditDb, blobStores.audit);
  setInterval(() => {
    auditSysLogger.info("Audit log offload started");
    void runOffload().then(() => auditSysLogger.info("Audit log offload done"));
  }, auditLogConfig.offloadIntervalMs);

  // Cleanup job (every 6 hours)
  const runCleanup = cleanupAuditLogs(auditDb, auditLogConfig);
  setInterval(() => {
    auditSysLogger.info("Audit log cleanup started");
    void runCleanup().then(() => auditSysLogger.info("Audit log cleanup done"));
  }, auditLogConfig.cleanupIntervalMs);

  // Limits only log until RATE_LIMITS=enforce
  const rateLimitMode =
    process.env.RATE_LIMITS === "enforce" ? "enforce" : "log";

  // Counted calls and bytes are saved every minute, and on shutdown
  // Not on a data node: its main server keeps no counts of it
  const apiUsage = node == null ? createApiUsage(stores) : undefined;
  const bytesServed = node == null ? createBytesServed(stores) : undefined;
  process.once("SIGTERM", () => {
    void Promise.all([apiUsage?.flush(), bytesServed?.flush()]).finally(() =>
      process.exit(0),
    );
  });

  // Start server
  const serverConfig: ServerConfig = {
    env: env,
    stores,
    appData,
    auditDb,
    watchdog: rateLimitWatchdog(rateLimitMode),
    email: emailHandler,
    push: pushResult.value,
    dashboardUrl: dashboardUrl(),
    supportEmail:
      process.env.SUPPORT_EMAIL != null && process.env.SUPPORT_EMAIL !== ""
        ? process.env.SUPPORT_EMAIL
        : undefined,
    fileUrlSecret,
    frontendDir: args.f,
    // Empty when the image was built without it
    version:
      process.env.APP_VERSION != null && process.env.APP_VERSION !== ""
        ? process.env.APP_VERSION
        : "VERSION_PLACEHOLDER",
    workos: workosConfig,
    oidc: oidcConfig,
    serverAdmins: (process.env.SERVER_ADMINS ?? "")
      .split(",")
      .map((email) => email.trim().toLowerCase())
      .filter((email) => email !== ""),
    devLoginSecret: devLoginSecret,
    blobStore: blobStores.files,
    publicBlobStore: blobStores.public,
    sitesDomain:
      process.env.SITES_DOMAIN != null && process.env.SITES_DOMAIN !== ""
        ? process.env.SITES_DOMAIN
        : undefined,
    auditLog: auditLogConfig,
    auditBlobStore: blobStores.audit,
    auditLogger: auditLogger,
    apiUsage,
    bytesServed,
    getDataLocation: async () => undefined,
    ...(publicUrl != null && { publicUrl: () => publicUrl }),
    serverKey: signingKey.value,
    node,
  };
  server(serverConfig).listen(port, () => {
    httpLogger.info({ port }, "Bazaar server running");
  });

  if (metricsPort != null && metricsPort !== "") {
    metricsApp().listen(metricsPort, () => {
      httpLogger.info({ port: metricsPort }, "Metrics on /metrics");
    });
  }
})();

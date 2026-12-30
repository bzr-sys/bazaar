import pino from "pino";

const usePretty =
  process.env.LOG_FORMAT != null && process.env.LOG_FORMAT !== ""
    ? process.env.LOG_FORMAT === "pretty"
    : process.env.NODE_ENV === "development";

/** Redacted log fields. A file URL's token is in the query of its request. */
export const logRedact = {
  paths: [
    "req.headers.authorization",
    "req.headers.cookie",
    'req.headers["x-dev-login-secret"]',
    "req.query.token",
    "password",
    "token",
  ],
  censor: "[REDACTED]",
};

/** For pino-http: a request's URL as logged, without a file URL's token */
export const httpLogSerializers = {
  req: <R extends { url?: string }>(req: R): R => {
    req.url = req.url?.replace(/([?&]token=)[^&]*/, `$1${logRedact.censor}`);
    return req;
  },
};

/** Fields every log line carries besides `service`: a JSON object in `LOG_BASE` */
function logBase(json: string | undefined): Record<string, unknown> {
  if (json == null || json === "") return {};
  try {
    const parsed: unknown = JSON.parse(json);
    return parsed != null &&
      typeof parsed === "object" &&
      !Array.isArray(parsed)
      ? (parsed as Record<string, unknown>)
      : {};
  } catch {
    return {};
  }
}

export const logger = pino({
  level:
    process.env.VITEST != null && process.env.VITEST !== ""
      ? "silent"
      : (process.env.LOG_LEVEL ?? "info"),
  transport: usePretty
    ? { target: "pino-pretty", options: { colorize: true } }
    : undefined,
  redact: logRedact,
  serializers: pino.stdSerializers,
  base: { service: "bazaar-server", ...logBase(process.env.LOG_BASE) },
});

// Child loggers replacing debug channels
export const httpLogger = logger.child({ module: "http" });
export const dbLogger = logger.child({ module: "db" });
export const apiLogger = logger.child({ module: "api" });
export const authLogger = logger.child({ module: "auth" });
export const spaceLogger = logger.child({ module: "space" });
export const migrationLogger = logger.child({ module: "migration" });
export const auditSysLogger = logger.child({ module: "audit" });
export const watchdogLogger = logger.child({ module: "watchdog" });
export const emailLogger = logger.child({ module: "email" });
export const oauthLogger = logger.child({ module: "oauth" });
export const filesLogger = logger.child({ module: "files" });

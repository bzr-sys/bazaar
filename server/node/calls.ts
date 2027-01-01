/**
 * Calls between a data node and its main server (node/main.ts, node/node.ts),
 * and between peers (peer/): `api` says which.
 * A call is a POST to `/node/v1/<name>` (`/peer/v1/<name>`) whose body is one JWT, signed by the
 * caller with its server key (published at its `/.well-known/jwks.json`):
 * `iss` the caller's URL, `aud` the callee's, `htu` the call's path, `args`
 * its arguments, for a minute. No shared secret: each side knows the other
 * by its URL and finds its keys there.
 */
import jwt from "jsonwebtoken";
import type express from "express";
import type Joi from "joi";
import type { ServerConfig } from "../types/config.ts";
import type { KeyObject } from "node:crypto";
import { err, ok, type Result } from "../types/result.ts";
import { safeTry } from "../utils/safe-try.ts";
import { serverId, type IssuerKeys, type ServerKey } from "../oauth2/signed.ts";

export const nodeApiPath = "/node/v1";
/** The JWT header's `typ`: no server token can pass for a call, nor a call for one */
export const nodeCallType = "node-call+jwt";

/** Where a kind of call goes, and its `typ`: a node's call is no peer's */
export interface CallApi {
  path: string;
  typ: string;
  /** The rate limit of each caller's calls, by call (none: unlimited) */
  rateLimit?: string;
}
export const nodeApi: CallApi = { path: nodeApiPath, typ: nodeCallType };
const CALL_TTL_S = 60;
const CALL_TIMEOUT_MS = 10_000;

export type CallArgs = Record<string, unknown>;

export interface CallRefusal {
  status: number;
  message: string;
}

export const invalidCallMessage = "Invalid call: bad signature or expired";
export const callNotAllowedMessage = "This server takes no such call from you";

/** The signed body of a call from `from` to `to` */
export function signCall(
  key: ServerKey,
  from: string,
  to: string,
  name: string,
  args: CallArgs,
  api: CallApi = nodeApi,
): string {
  return jwt.sign({ htu: `${api.path}/${name}`, args }, key.privateKey, {
    algorithm: "ES256",
    expiresIn: CALL_TTL_S,
    issuer: serverId(from),
    audience: serverId(to),
    header: { alg: "ES256", kid: key.kid, typ: api.typ },
  });
}

/**
 * A call's caller and arguments, or why not. `allowed` is asked before the
 * caller's keys are fetched, with the claims as sent: keys are only fetched
 * from servers it names, and the signature is checked after.
 */
export async function verifyCall(
  body: unknown,
  opts: {
    self: string;
    name: string;
    keys: IssuerKeys;
    allowed: (iss: string, args: CallArgs) => Promise<boolean>;
    api?: CallApi;
  },
): Promise<Result<{ iss: string; args: CallArgs }, CallRefusal>> {
  const api = opts.api ?? nodeApi;
  const token = (body as { call?: unknown } | null)?.call;
  if (typeof token !== "string") {
    return err({ status: 400, message: "Send { call }: a signed call" });
  }
  const decoded = jwt.decode(token, { complete: true });
  const claims = decoded?.payload;
  if (
    decoded == null ||
    claims == null ||
    typeof claims !== "object" ||
    decoded.header.typ !== api.typ ||
    decoded.header.alg !== "ES256" ||
    typeof decoded.header.kid !== "string" ||
    typeof claims.iss !== "string" ||
    typeof claims.args !== "object" ||
    claims.args == null
  ) {
    return err({ status: 401, message: invalidCallMessage });
  }
  const self = serverId(opts.self);
  if (
    claims.aud !== self ||
    (claims as { htu?: unknown }).htu !== `${api.path}/${opts.name}`
  ) {
    return err({ status: 401, message: invalidCallMessage });
  }
  const iss = serverId(claims.iss);
  const args = claims.args as CallArgs;
  if (!(await opts.allowed(iss, args))) {
    return err({ status: 403, message: callNotAllowedMessage });
  }
  let key: KeyObject | undefined;
  try {
    key = await opts.keys(iss, decoded.header.kid);
  } catch (e) {
    return err({
      status: 503,
      message: `Caller's keys unavailable: ${(e as Error).message}`,
    });
  }
  if (key == null) return err({ status: 401, message: invalidCallMessage });
  try {
    jwt.verify(token, key, {
      algorithms: ["ES256"],
      audience: self,
      issuer: claims.iss,
    });
  } catch {
    return err({ status: 401, message: invalidCallMessage });
  }
  return ok({ iss, args });
}

/** Make a call; the answer, or the refusal with its status (0: no answer) */
export async function sendCall<T>(
  key: ServerKey,
  from: string,
  to: string,
  name: string,
  args: CallArgs,
  api: CallApi = nodeApi,
): Promise<Result<T, CallRefusal>> {
  const [e, res] = await safeTry(
    fetch(`${serverId(to)}${api.path}/${name}`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ call: signCall(key, from, to, name, args, api) }),
      signal: AbortSignal.timeout(CALL_TIMEOUT_MS),
    }),
  );
  if (e) return err({ status: 0, message: `${to}: ${e.message}` });
  const [, body] = await safeTry(res.json() as Promise<unknown>);
  if (!res.ok) {
    const message = (body as { error?: unknown } | undefined)?.error;
    return err({
      status: res.status,
      message: typeof message === "string" ? message : `${to}: ${res.status}`,
    });
  }
  return ok(body as T);
}

export type Answer = { status: number; body: object };

/**
 * Takes calls on `router`: each with arguments as `schema` says, the caller
 * allowed by `allowed` (asked before its keys are fetched), answered by
 * `answer`
 */
export function takeCalls(
  router: express.Router,
  config: Pick<ServerConfig, "publicUrl" | "issuerKeys" | "watchdog">,
  api: CallApi = nodeApi,
) {
  return <A>(
    name: string,
    schema: Joi.ObjectSchema,
    allowed: (caller: string, args: A) => Promise<boolean>,
    answer: (caller: string, args: A) => Promise<Answer>,
  ) => {
    router.post(`/${name}`, (req, res, next) => {
      void (async () => {
        const self = config.publicUrl?.();
        if (self == null || config.issuerKeys == null) {
          res.status(404).json({ error: "This server takes no calls" });
          return;
        }
        let args: A | undefined;
        const call = await verifyCall(req.body, {
          self,
          name,
          keys: config.issuerKeys,
          api,
          allowed: async (iss: string, raw: CallArgs) => {
            const checked = schema.validate(raw);
            if (checked.error) return false;
            args = checked.value as A;
            return allowed(iss, args);
          },
        });
        if (!call.success) {
          res.status(call.error.status).json({ error: call.error.message });
          return;
        }
        // Counted once signed: no one spends a caller's limit for it
        const refusal =
          api.rateLimit == null
            ? null
            : config.watchdog.inc(api.rateLimit, call.value.iss, name);
        if (refusal != null) {
          res.set("Retry-After", String(refusal.retryAfterSeconds));
          res.status(429).json({ error: refusal.message });
          return;
        }
        const { status, body } = await answer(call.value.iss, args!);
        res.status(status).json(body);
      })().catch(next);
    });
  };
}

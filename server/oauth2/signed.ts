/**
 * Server tokens: short-lived JWTs (ES256) a server issues for one other
 * server (`aud`), so that server never sees the app's login token. The app
 * swaps its login token for one at the issuer (controllers/oauth2.ts, token
 * exchange) and again before it runs out. Verified with the issuer's public
 * keys, published at `/.well-known/jwks.json`; a server takes only those for
 * itself, from issuers it trusts (`ServerConfig.trustsIssuer`).
 */
import {
  createHash,
  createPrivateKey,
  createPublicKey,
  generateKeyPairSync,
  type KeyObject,
  type webcrypto,
} from "node:crypto";
import jwt from "jsonwebtoken";
import { err, ok, type Result } from "../types/result.ts";
import type { RevokedSockets, ServerConfig } from "../types/config.ts";

type JsonWebKey = webcrypto.JsonWebKey;
import type { ApiCallback, BazaarSocket } from "../types/api.ts";
import { ErrorTypes } from "../errors/api.ts";
import { localStores } from "../bazaar/stores.ts";

/** How long a server token holds */
export const SERVER_TOKEN_TTL_S = 10 * 60;

/** The scope of an app's server token: its user's data, read and write */
export const appTokenScope = "data:read data:write";

/** RFC 8693 */
export const tokenExchangeGrant =
  "urn:ietf:params:oauth:grant-type:token-exchange";
export const accessTokenType = "urn:ietf:params:oauth:token-type:access_token";
export const jwtTokenType = "urn:ietf:params:oauth:token-type:jwt";

export const jwksPath = "/.well-known/jwks.json";

/** A server's signing key, and its public half as a JWK */
export interface ServerKey {
  kid: string;
  privateKey: KeyObject;
  jwk: JsonWebKey & { kid: string; alg: "ES256"; use: "sig" };
}

/** RFC 7638 thumbprint of an EC public key */
function thumbprint(jwk: JsonWebKey): string {
  const canonical = JSON.stringify({
    crv: jwk.crv,
    kty: jwk.kty,
    x: jwk.x,
    y: jwk.y,
  });
  return createHash("sha256").update(canonical).digest("base64url");
}

/**
 * A P-256 key from a PKCS#8 PEM (`SERVER_PRIVATE_KEY`), or a new one. A new
 * key ends the tokens issued before: apps swap for new ones.
 */
export function serverKey(pem?: string): Result<ServerKey, Error> {
  let privateKey: KeyObject;
  try {
    privateKey =
      pem != null && pem !== ""
        ? createPrivateKey(pem)
        : generateKeyPairSync("ec", { namedCurve: "P-256" }).privateKey;
  } catch (e) {
    return err(new Error(`Signing key unreadable: ${(e as Error).message}`));
  }
  if (privateKey.asymmetricKeyDetails?.namedCurve !== "prime256v1") {
    return err(new Error("Signing key must be an EC P-256 key"));
  }
  const pub = createPublicKey(privateKey).export({ format: "jwk" });
  const kid = thumbprint(pub);
  return ok({
    kid,
    privateKey,
    jwk: { ...pub, kid, alg: "ES256", use: "sig" },
  });
}

/** What `/.well-known/jwks.json` answers */
export function jwks(key: ServerKey) {
  return { keys: [key.jwk] };
}

/** A URL as `iss` and `aud` name it: no trailing slash */
export function serverId(url: string): string {
  return url.replace(/\/+$/, "");
}

export interface ServerTokenClaims {
  /** The issuer's URL */
  iss: string;
  /** The user */
  sub: string;
  /** The server the token is for */
  aud: string;
  app: string;
  scope: string;
  /** The login at the issuer it was swapped for */
  sid: string;
  iat: number;
  exp: number;
}

export function issueServerToken(
  key: ServerKey,
  claims: Omit<ServerTokenClaims, "iat" | "exp">,
  ttlS = SERVER_TOKEN_TTL_S,
): { token: string; expiresIn: number } {
  const token = jwt.sign(claims, key.privateKey, {
    algorithm: "ES256",
    expiresIn: ttlS,
    header: { alg: "ES256", kid: key.kid, typ: "at+jwt" },
  });
  return { token, expiresIn: ttlS };
}

/**
 * A server token, by its header: not an opaque token, nor another JWT
 * (file URLs' are HS256)
 */
export function isServerToken(token: string): boolean {
  if (token.split(".").length !== 3) return false;
  const header = jwt.decode(token, { complete: true })?.header;
  return header?.alg === "ES256" && header.typ === "at+jwt";
}

/** How a verifier finds a trusted issuer's key */
export type IssuerKeys = (
  iss: string,
  kid: string,
) => Promise<KeyObject | undefined>;

export const untrustedIssuerMessage =
  "Token from an issuer this server doesn't trust";
export const wrongAudienceMessage = "Token is for another server";
export const invalidServerTokenMessage =
  "Invalid token: bad signature or expired";

/**
 * The claims of a server token for `self`, signed by a trusted issuer, or
 * why not. A failed key fetch is an error of its own (`unavailable`): the
 * token may be fine.
 */
export async function verifyServerToken(
  token: string,
  opts: {
    self: string;
    trusts: (iss: string) => boolean | Promise<boolean>;
    keys: IssuerKeys;
  },
): Promise<
  Result<ServerTokenClaims, { message: string; unavailable?: boolean }>
> {
  const decoded = jwt.decode(token, { complete: true });
  if (decoded == null || typeof decoded.payload !== "object") {
    return err({ message: invalidServerTokenMessage });
  }
  const { iss, aud } = decoded.payload;
  const kid = decoded.header.kid;
  if (typeof iss !== "string" || typeof kid !== "string") {
    return err({ message: invalidServerTokenMessage });
  }
  if (!(await opts.trusts(serverId(iss)))) {
    return err({ message: untrustedIssuerMessage });
  }
  if (aud !== serverId(opts.self)) {
    return err({ message: wrongAudienceMessage });
  }
  let key: KeyObject | undefined;
  try {
    key = await opts.keys(serverId(iss), kid);
  } catch (e) {
    return err({
      message: `Issuer's keys unavailable: ${(e as Error).message}`,
      unavailable: true,
    });
  }
  if (key == null) return err({ message: invalidServerTokenMessage });
  let payload: jwt.JwtPayload | string;
  try {
    payload = jwt.verify(token, key, {
      algorithms: ["ES256"],
      audience: serverId(opts.self),
      issuer: iss,
    });
  } catch {
    return err({ message: invalidServerTokenMessage });
  }
  if (
    typeof payload !== "object" ||
    typeof payload.sub !== "string" ||
    typeof payload.app !== "string" ||
    typeof payload.scope !== "string" ||
    typeof payload.sid !== "string" ||
    typeof payload.iat !== "number" ||
    typeof payload.exp !== "number" ||
    // No longer than ended logins are kept (`endedLogins`)
    payload.exp - payload.iat > SERVER_TOKEN_TTL_S
  ) {
    return err({ message: invalidServerTokenMessage });
  }
  return ok({
    iss: serverId(iss),
    sub: payload.sub,
    aud: serverId(opts.self),
    app: payload.app as string,
    scope: payload.scope as string,
    sid: payload.sid as string,
    iat: payload.iat,
    exp: payload.exp,
  });
}

export const endedLoginMessage = "Token of a login that has ended";

/**
 * Logins that ended, as this server heard (`disconnectRevoked`: here, or from
 * another server through the deployment), kept while tokens issued before may
 * hold: a closed socket can't come back with its token, nor REST or
 * `v1:refreshToken` take it. Told only of a user or an app, a token counts as
 * of an ended login when issued (`iat`, in seconds) before this server heard.
 * In memory: a restart forgets.
 */
export function endedLogins() {
  let ended: (RevokedSockets & { at: number })[] = [];
  return {
    add(revoked: RevokedSockets): void {
      const now = Date.now();
      ended = ended.filter((e) => now - e.at <= SERVER_TOKEN_TTL_S * 1000);
      ended.push({ ...revoked, at: now });
    },
    has(claims: Pick<ServerTokenClaims, "sub" | "app" | "sid" | "iat">) {
      return ended.some(
        (e) =>
          e.userId === claims.sub &&
          (e.appId === undefined || e.appId === claims.app) &&
          (e.sessionId === undefined
            ? claims.iat * 1000 <= e.at
            : e.sessionId === claims.sid),
      );
    },
  };
}

export type EndedLogins = ReturnType<typeof endedLogins>;

/** Keys held this long before asked again */
const KEYS_TTL_MS = 60 * 60_000;
/** An unknown `kid` asks again, but not more often than this */
const REFETCH_MS = 30_000;
const FETCH_TIMEOUT_MS = 5_000;

/**
 * Issuers' public keys, fetched from their `/.well-known/jwks.json` and kept
 * for an hour; this server's own without asking.
 */
export function issuerKeys(
  own: () => { iss: string | undefined; key: ServerKey },
  fetchFn: typeof fetch = fetch,
): IssuerKeys {
  /** Per issuer: its keys when last fetched, and a failed or running ask */
  const cache = new Map<
    string,
    {
      keys?: Map<string, KeyObject>;
      /** When last asked, answered or not */
      askedAt: number;
      error?: Error;
      asking?: Promise<void>;
    }
  >();
  const load = async (iss: string) => {
    const res = await fetchFn(iss + jwksPath, {
      signal: AbortSignal.timeout(FETCH_TIMEOUT_MS),
    });
    if (!res.ok) throw new Error(`${iss}${jwksPath}: ${res.status}`);
    const body = (await res.json()) as { keys?: unknown };
    const keys = new Map<string, KeyObject>();
    for (const jwk of Array.isArray(body.keys) ? body.keys : []) {
      const k = jwk as JsonWebKey & { kid?: unknown };
      if (typeof k.kid !== "string" || k.kty !== "EC" || k.crv !== "P-256") {
        continue;
      }
      // One bad key doesn't spoil the others
      try {
        keys.set(k.kid, createPublicKey({ key: k, format: "jwk" }));
      } catch {
        continue;
      }
    }
    return keys;
  };
  return async (iss, kid) => {
    const self = own();
    if (self.iss != null && serverId(self.iss) === iss) {
      return self.key.kid === kid
        ? createPublicKey(self.key.privateKey)
        : undefined;
    }
    let entry = cache.get(iss);
    if (entry == null) {
      entry = { askedAt: -Infinity };
      cache.set(iss, entry);
    }
    const age = Date.now() - entry.askedAt;
    const due =
      entry.keys == null
        ? age > REFETCH_MS || entry.error == null
        : age > KEYS_TTL_MS || (!entry.keys.has(kid) && age > REFETCH_MS);
    if (due && entry.asking == null) {
      const e = entry;
      e.askedAt = Date.now();
      e.asking = load(iss).then(
        (keys) => {
          e.keys = keys;
          e.error = undefined;
        },
        (error: unknown) => {
          // Keys held stay in use while the issuer can't be reached
          e.error = error as Error;
        },
      );
    }
    if (entry.asking != null) {
      await entry.asking;
      entry.asking = undefined;
    }
    if (entry.keys == null) throw entry.error!;
    return entry.keys.get(kid);
  };
}

export const noServerTokensMessage =
  "This server takes no server tokens: it has no public URL";

export const notIssuersUserMessage =
  "Token for a user whose account isn't on its issuer";

/** A server token's login at this server */
export interface ServerLogin {
  userId: string;
  appId: string;
  /** The login at the issuer it was swapped for */
  sessionId: string;
  issuer: string;
  expiresAt: Date;
}

/**
 * The login of a server token for this server (`publicUrl`), from itself or
 * an issuer it trusts (`trustsIssuer`), or why not.
 */
export async function serverTokenLogin(
  config: Pick<
    ServerConfig,
    | "publicUrl"
    | "trustsIssuer"
    | "issuerKeys"
    | "acceptsPeer"
    | "stores"
    | "endedLogins"
  >,
  token: string,
): Promise<Result<ServerLogin, { message: string; unavailable?: boolean }>> {
  const self = config.publicUrl?.();
  if (self == null || config.issuerKeys == null) {
    return err({ message: noServerTokensMessage });
  }
  const own = serverId(self);
  const verified = await verifyServerToken(token, {
    self: own,
    trusts: async (iss) =>
      iss === own || (await config.trustsIssuer?.(iss)) === true,
    keys: config.issuerKeys,
  });
  if (!verified.success) return verified;
  const claims = verified.value;
  if (config.endedLogins?.has(claims) === true) {
    return err({ message: endedLoginMessage });
  }
  // An app's: its user's data. No other kind is issued yet
  const scopes = claims.scope.split(" ");
  if (!scopes.includes("data:read") || !scopes.includes("data:write")) {
    return err({ message: "Token lacks the data:read and data:write scopes" });
  }
  // A peer's: one of its own users (peer/)
  if (
    claims.iss !== own &&
    config.acceptsPeer != null &&
    (await config.acceptsPeer(claims.iss)) === true
  ) {
    const user = await localStores(config.stores).users.getById(claims.sub);
    if (!user.success) {
      return err({ message: user.error.message, unavailable: true });
    }
    if (user.value?.home !== claims.iss) {
      return err({ message: notIssuersUserMessage });
    }
  }
  return ok({
    userId: claims.sub,
    appId: claims.app,
    sessionId: claims.sid,
    issuer: claims.iss,
    expiresAt: new Date(claims.exp * 1000),
  });
}

export const refreshTokenSchemaMessage = "Send { token }: a server token";

/**
 * `v1:refreshToken`: a new server token for a socket that connected with one,
 * before the old one runs out. Same user, app and login; the socket then
 * ends at the new token's expiry (server.ts `closeAtExpiry`).
 */
export const refreshToken = function (
  config: Pick<
    ServerConfig,
    | "publicUrl"
    | "trustsIssuer"
    | "issuerKeys"
    | "node"
    | "acceptsPeer"
    | "stores"
    | "endedLogins"
  >,
) {
  return async function (
    this: BazaarSocket,
    payload: unknown,
    callback: ApiCallback,
  ) {
    const socket = this;
    const refuse = (message: string, type = ErrorTypes.NoPermission) =>
      callback({ error: { type, message } });
    const token = (payload as { token?: unknown } | null)?.token;
    if (typeof token !== "string" || !isServerToken(token)) {
      return refuse(refreshTokenSchemaMessage, ErrorTypes.BadRequest);
    }
    if (socket.serverToken !== true) {
      return refuse(
        "This socket connected with a login token: it has no expiry to move",
      );
    }
    const found = await serverTokenLogin(config, token);
    if (!found.success) {
      return refuse(
        found.error.message,
        found.error.unavailable === true
          ? ErrorTypes.Unspecified
          : ErrorTypes.NoPermission,
      );
    }
    const login = found.value;
    if (
      login.userId !== socket.userId ||
      login.appId !== socket.appId ||
      login.sessionId !== socket.sessionId
    ) {
      return refuse("Token is of another login");
    }
    socket.accessTokenExpiresAt = login.expiresAt;
    config.node?.remember({ ...login, token });
    callback({ data: { expiresAt: login.expiresAt.toISOString() } });
  };
};

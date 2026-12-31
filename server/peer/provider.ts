/**
 * This server as an OpenID provider for its own users, to its peers: a peer
 * logs one of them in as `name@host` (peer/login.ts). The peer is the
 * client, its URL the client ID; it authenticates with a JWT signed by its
 * server key (`private_key_jwt`), checked with its published keys. Codes
 * need PKCE (S256), last a minute and work once; the ID token is signed
 * with this server's key and names the user by ID, handle and name, no
 * email.
 */
import express from "express";
import jwt from "jsonwebtoken";
import { createHash, createPublicKey, randomUUID } from "node:crypto";
import type { Request, Response, ServerConfig } from "../types/index.ts";
import { serverId, jwksPath } from "../oauth2/signed.ts";
import { authenticate } from "../middleware/auth.ts";
import { pkcePattern } from "../tools/index.ts";
import { isPeer } from "./peer.ts";
import { vouched } from "./home.ts";
import { federates, listUsers } from "./registry.ts";

export const peerLoginPath = "/peer-login";
const CODE_TTL_S = 60;
const ID_TOKEN_TTL_S = 5 * 60;
/** A client assertion may be signed this long before it's used */
const ASSERTION_MAX_S = 5 * 60;
const codeType = "peer-code+jwt";
const jwtBearer = "urn:ietf:params:oauth:client-assertion-type:jwt-bearer";

export const notOwnUserMessage =
  "This server vouches only for its own users: log in at your own server";

const str = (v: unknown): string | undefined =>
  typeof v === "string" && v !== "" ? v : undefined;

/** Where a peer may have this server send its users back: its own origin */
export function redirectAllowed(clientId: string, redirectUri: string) {
  return (
    URL.canParse(redirectUri) &&
    new URL(redirectUri).origin === new URL(clientId).origin
  );
}

/** `/.well-known/openid-configuration`, when this server has peers */
export function providerMetadata(config: ServerConfig) {
  return async (_req: Request, res: Response) => {
    const self = config.publicUrl?.();
    if (self == null || !(await federates(config))) {
      res.status(404).json({ error: "No OpenID provider here" });
      return;
    }
    const iss = serverId(self);
    const dashboard = (config.dashboardUrl ?? iss).replace(/\/+$/, "");
    res.json({
      issuer: iss,
      authorization_endpoint: `${dashboard}${peerLoginPath}`,
      token_endpoint: `${iss}/api/v1/peer-login/token`,
      jwks_uri: `${iss}${jwksPath}`,
      response_types_supported: ["code"],
      subject_types_supported: ["public"],
      id_token_signing_alg_values_supported: ["ES256"],
      token_endpoint_auth_methods_supported: ["private_key_jwt"],
      token_endpoint_auth_signing_alg_values_supported: ["ES256"],
      code_challenge_methods_supported: ["S256"],
      scopes_supported: ["openid", "profile"],
      claims_supported: ["sub", "preferred_username", "name"],
    });
  };
}

/** Codes swapped, until they run out */
const used = new Map<string, number>();
function useOnce(jti: string, exp: number): boolean {
  const now = Date.now() / 1000;
  for (const [id, until] of used) if (until < now) used.delete(id);
  if (used.has(jti)) return false;
  used.set(jti, exp);
  return true;
}

const oauthError = (
  res: Response,
  status: number,
  error: string,
  description: string,
) => {
  res.status(status).json({ error, error_description: description });
};

export function peerLoginRouter(config: ServerConfig): express.Router {
  const router = express.Router();

  /**
   * The consent page's answer for a peer asking who the user is. Always
   * `{ redirectURL }` once the client and redirect URI check out: a code,
   * or `access_denied`.
   */
  router.post("/authorize", authenticate(config), (req, res, next) => {
    void (async () => {
      const body = (req.body ?? {}) as Record<string, unknown>;
      const clientId = str(body.client_id);
      const redirectUri = str(body.redirect_uri);
      const self = config.publicUrl?.();
      // Never send a code where the peer doesn't receive it
      if (
        self == null ||
        clientId == null ||
        redirectUri == null ||
        !(await isPeer(config, clientId)) ||
        !redirectAllowed(clientId, redirectUri)
      ) {
        res.status(400).json({ message: "No such server asks here" });
        return;
      }
      const user = await config.stores.users.account(req.user!);
      if (!user.success || user.value == null) {
        res.status(500).json({ message: "Your account can't be read" });
        return;
      }
      if (user.value.home != null) {
        res.status(403).json({ message: notOwnUserMessage });
        return;
      }
      const redirect = new URL(redirectUri);
      const state = str(body.state);
      if (state != null) redirect.searchParams.set("state", state);
      redirect.searchParams.set("iss", serverId(self));
      const back = (params: Record<string, string>) => {
        for (const [k, v] of Object.entries(params)) {
          redirect.searchParams.set(k, v);
        }
        res.json({ redirectURL: redirect.href });
      };
      if (body.deny === true) return back({ error: "access_denied" });
      const challenge = str(body.code_challenge);
      if (
        body.code_challenge_method !== "S256" ||
        challenge == null ||
        !pkcePattern.test(challenge)
      ) {
        return back({
          error: "invalid_request",
          error_description: "PKCE with S256 is required",
        });
      }
      const code = jwt.sign(
        {
          redirect_uri: redirectUri,
          code_challenge: challenge,
          ...(str(body.nonce) != null && { nonce: str(body.nonce) }),
        },
        config.serverKey!.privateKey,
        {
          algorithm: "ES256",
          expiresIn: CODE_TTL_S,
          issuer: serverId(self),
          audience: serverId(clientId),
          subject: user.value.id,
          jwtid: randomUUID(),
          header: { alg: "ES256", kid: config.serverKey!.kid, typ: codeType },
        },
      );
      back({ code });
    })().catch(next);
  });

  /** The token endpoint: a code, the peer's assertion and the PKCE verifier for an ID token */
  router.post(
    "/token",
    express.urlencoded({ extended: false }),
    (req, res, next) => {
      void (async () => {
        const body = (req.body ?? {}) as Record<string, unknown>;
        const self = config.publicUrl?.();
        if (
          self == null ||
          config.serverKey == null ||
          config.issuerKeys == null
        ) {
          return oauthError(
            res,
            404,
            "invalid_request",
            "No OpenID provider here",
          );
        }
        const iss = serverId(self);
        if (body.grant_type !== "authorization_code") {
          return oauthError(
            res,
            400,
            "unsupported_grant_type",
            "authorization_code only",
          );
        }
        // The client: a peer, proven by its key
        const clientId = str(body.client_id);
        const assertion = str(body.client_assertion);
        if (
          clientId == null ||
          assertion == null ||
          body.client_assertion_type !== jwtBearer ||
          !(await isPeer(config, clientId))
        ) {
          return oauthError(
            res,
            401,
            "invalid_client",
            "Not a peer of this server",
          );
        }
        const client = serverId(clientId);
        const header = jwt.decode(assertion, { complete: true })?.header;
        let key;
        try {
          key =
            header?.kid == null
              ? undefined
              : await config.issuerKeys(client, header.kid);
        } catch {
          key = undefined;
        }
        if (key == null) {
          return oauthError(res, 401, "invalid_client", "Bad client assertion");
        }
        try {
          jwt.verify(assertion, key, {
            algorithms: ["ES256"],
            issuer: client,
            subject: client,
            audience: [`${iss}/api/v1/peer-login/token`, iss],
            maxAge: ASSERTION_MAX_S,
          });
        } catch {
          return oauthError(res, 401, "invalid_client", "Bad client assertion");
        }

        // The code: this server's, for this client, once
        const code = str(body.code);
        let grant: jwt.JwtPayload;
        try {
          if (code == null) throw new Error("no code");
          if (jwt.decode(code, { complete: true })?.header.typ !== codeType) {
            throw new Error("not a code");
          }
          grant = jwt.verify(
            code,
            createPublicKey(config.serverKey.privateKey),
            {
              algorithms: ["ES256"],
              issuer: iss,
              audience: client,
            },
          ) as jwt.JwtPayload;
        } catch {
          return oauthError(
            res,
            400,
            "invalid_grant",
            "Code invalid or expired",
          );
        }
        const verifier = str(body.code_verifier);
        if (
          grant.redirect_uri !== body.redirect_uri ||
          verifier == null ||
          createHash("sha256").update(verifier).digest("base64url") !==
            grant.code_challenge
        ) {
          return oauthError(
            res,
            400,
            "invalid_grant",
            "Code invalid or expired",
          );
        }
        if (!useOnce(grant.jti!, grant.exp!)) {
          return oauthError(res, 400, "invalid_grant", "Code already used");
        }

        const user = await config.stores.users.account(grant.sub!);
        if (!user.success || user.value == null || user.value.home != null) {
          return oauthError(res, 400, "invalid_grant", "No such user here");
        }
        // Listed, so the peer finds them at the registry (a listing that
        // failed before is made again)
        await listUsers(config, [user.value]);
        const idToken = jwt.sign(
          {
            preferred_username: user.value.handle,
            name: user.value.name,
            ...(grant.nonce != null && { nonce: grant.nonce }),
          },
          config.serverKey.privateKey,
          {
            algorithm: "ES256",
            expiresIn: ID_TOKEN_TTL_S,
            issuer: iss,
            audience: client,
            subject: user.value.id,
            header: { alg: "ES256", kid: config.serverKey.kid, typ: "JWT" },
          },
        );
        await vouched(config, user.value.id, client);
        res.set("Cache-Control", "no-store");
        res.json({
          token_type: "Bearer",
          id_token: idToken,
          expires_in: ID_TOKEN_TTL_S,
        });
      })().catch(next);
    },
  );

  return router;
}

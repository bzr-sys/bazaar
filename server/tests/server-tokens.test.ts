/**
 * Server tokens (oauth2/signed.ts): an app swaps its login token at its
 * issuer for a token good only at one server, for minutes, and that server
 * checks it with the issuer's published keys.
 */
import request from "supertest";
import type http from "http";
import type { AddressInfo } from "net";
import jwt from "jsonwebtoken";
import { io, type Socket } from "socket.io-client";
import type { Server as SocketServer } from "socket.io";

import { server } from "../server.ts";
import {
  accessTokenType,
  endedLoginMessage,
  invalidServerTokenMessage,
  issuerKeys,
  issueServerToken,
  noServerTokensMessage,
  SERVER_TOKEN_TTL_S,
  serverKey,
  tokenExchangeGrant,
  untrustedIssuerMessage,
  wrongAudienceMessage,
  type ServerKey,
} from "../oauth2/signed.ts";
import { audienceMessage } from "../controllers/oauth2.ts";
import { profileIncompleteMessage } from "../middleware/profile-gate.ts";
import type { ServerConfig } from "../types/config.ts";
import { collectionNames } from "../db/names.ts";
import { unwrap } from "../types/result.ts";
import { hashSecret } from "../utils/secret-hash.ts";
import { getDbCases } from "./helpers/db-cases.ts";
import { useTestContextOnce } from "./helpers/context.ts";
import { seedUser } from "./helpers/seed.ts";
import { loginToken } from "./helpers/login.ts";

const user = "st-user";
const other = "st-other";
const unfinished = "st-unfinished";
const leaver = "st-leaver";
const appId = "st-app";

const listen = (s: http.Server) =>
  new Promise<string>((resolve) =>
    s.listen(0, () =>
      resolve(`http://localhost:${(s.address() as AddressInfo).port}`),
    ),
  );

for (const { factory, name } of getDbCases()) {
  describe(`Server tokens - ${name}`, () => {
    const ctx = useTestContextOnce({ factory });
    // A issues; B trusts A; C trusts nobody else; D has no public URL
    const urls: Record<"a" | "b" | "c" | "d", string> = {
      a: "",
      b: "",
      c: "",
      d: "",
    };
    const servers: Record<string, http.Server> = {};
    const configs: Record<string, ServerConfig> = {};
    const sockets: Socket[] = [];
    let keyA: ServerKey;
    /** Runs at B as a socket connects, after core's authentication */
    let whileConnecting = async () => {};

    /** An app login's ID */
    const appLogin = async (userId: string, token: string) => {
      const { stores } = ctx();
      unwrap(
        await stores.sessions.insert({
          userId,
          appId,
          accessTokenHash: hashSecret(token),
          accessTokenExpiresAt: new Date(Date.now() + 86_400_000),
          created: new Date(),
        }),
      );
      return unwrap(await stores.sessions.byAccessTokenHash(hashSecret(token)))!
        .id;
    };
    const appToken = async (userId: string, token: string) => {
      await appLogin(userId, token);
      return token;
    };

    beforeAll(async () => {
      const { db, serverConfig } = ctx();
      await seedUser(db, user);
      await seedUser(db, other);
      await seedUser(db, unfinished, { handle: null });
      await seedUser(db, leaver);
      keyA = unwrap(serverKey());
      for (const n of ["a", "b", "c", "d"] as const) {
        const config = {
          ...serverConfig,
          frontendDir: "./",
          getDataLocation: async () => undefined,
          ...(n !== "d" && { publicUrl: () => urls[n] }),
          ...(n === "a" && { serverKey: keyA }),
          ...(n === "b" && {
            trustsIssuer: (iss: string) => iss === urls.a,
            extensions: {
              socket: (io: SocketServer) =>
                io.use((_, next) => void whileConnecting().then(() => next())),
            },
          }),
        } as ServerConfig;
        configs[n] = config;
        servers[n] = server(config);
        urls[n] = await listen(servers[n]);
      }
    });

    afterAll(() => {
      for (const s of sockets) s.close();
      for (const s of Object.values(servers)) s.close();
    });

    const exchange = (at: string, body: Record<string, unknown>) =>
      request(at)
        .post("/api/v1/oauth2/token")
        .send({
          grant_type: tokenExchangeGrant,
          subject_token_type: accessTokenType,
          ...body,
        });

    /** A server token from A for `aud` */
    const tokenFor = async (aud: string, subject: string) => {
      const res = await exchange(urls.a, {
        subject_token: subject,
        audience: aud,
      });
      expect(res.status).toBe(200);
      return res.body.access_token as string;
    };

    /** Connects; the refusal's message, or the socket */
    const connect = (at: string, token: string) =>
      new Promise<Socket | string>((resolve) => {
        const socket = io(at, {
          auth: { token },
          reconnection: false,
          transports: ["websocket"],
        });
        sockets.push(socket);
        socket.on("connect", () => resolve(socket));
        socket.on("connect_error", (e) => resolve(e.message));
      });

    const call = (socket: Socket, event: string, payload: unknown) =>
      new Promise<Record<string, unknown>>((resolve) =>
        socket.emit(event, payload, resolve),
      );

    it("publishes its public key, and nothing private", async () => {
      const res = await request(urls.a).get("/.well-known/jwks.json");
      expect(res.status).toBe(200);
      expect(res.body.keys).toHaveLength(1);
      const [key] = res.body.keys;
      expect(key).toMatchObject({
        kty: "EC",
        crv: "P-256",
        alg: "ES256",
        use: "sig",
        kid: keyA.kid,
      });
      expect(key.d).toBeUndefined();
    });

    it("swaps an app's login token for one bound to a server", async () => {
      const subject = await appToken(user, "st-login-1");
      const res = await exchange(urls.a, {
        subject_token: subject,
        audience: urls.b + "/",
      });
      expect(res.status).toBe(200);
      expect(res.headers["cache-control"]).toBe("no-store");
      expect(res.body).toMatchObject({
        issued_token_type: "urn:ietf:params:oauth:token-type:jwt",
        token_type: "Bearer",
        expires_in: 600,
      });
      const decoded = jwt.decode(res.body.access_token, { complete: true })!;
      expect(decoded.header).toMatchObject({ alg: "ES256", kid: keyA.kid });
      const claims = decoded.payload as jwt.JwtPayload;
      expect(claims).toMatchObject({
        iss: urls.a,
        aud: urls.b,
        sub: user,
        app: appId,
        scope: "data:read data:write",
      });
      expect(claims.exp! - claims.iat!).toBe(600);
      const session = unwrap(
        await ctx().stores.sessions.byAccessTokenHash(hashSecret(subject)),
      );
      expect(claims.sid).toBe(session!.id);
    });

    it("refuses to swap anything but a live app login", async () => {
      const dashboard = await loginToken(ctx().stores, user);
      for (const subject of [dashboard, "no-such-token"]) {
        const res = await exchange(urls.a, {
          subject_token: subject,
          audience: urls.b,
        });
        expect([res.status, res.body.error.message]).toEqual([
          401,
          "Invalid grant: subject token is unknown or expired",
        ]);
      }
      const unfinishedToken = await appToken(unfinished, "st-unfinished");
      const res = await exchange(urls.a, {
        subject_token: unfinishedToken,
        audience: urls.b,
      });
      expect([res.status, res.body.error.message]).toEqual([
        403,
        profileIncompleteMessage,
      ]);
    });

    it("refuses a swap without a server to bind to", async () => {
      const subject = await appToken(user, "st-login-2");
      for (const audience of [undefined, "not a url", "ftp://b.example"]) {
        const res = await exchange(urls.a, {
          subject_token: subject,
          audience,
        });
        expect([res.status, res.body.error.message]).toEqual([
          400,
          audienceMessage,
        ]);
      }
      const typeless = await request(urls.a).post("/api/v1/oauth2/token").send({
        grant_type: tokenExchangeGrant,
        subject_token: subject,
        audience: urls.b,
      });
      expect(typeless.status).toBe(400);
      expect(typeless.body.error.message).toMatch(/subject_token_type|of type/);
      // D doesn't know its own URL: it can't name itself the issuer
      const noUrl = await exchange(urls.d, {
        subject_token: subject,
        audience: urls.b,
      });
      expect([noUrl.status, noUrl.body.error.message]).toEqual([
        400,
        noServerTokensMessage,
      ]);
    });

    it("a server takes a token for itself from an issuer it trusts", async () => {
      const subject = await appToken(user, "st-login-3");
      const socket = await connect(urls.b, await tokenFor(urls.b, subject));
      expect(typeof socket).not.toBe("string");
      const own = await call(socket as Socket, "v1:createContext", {
        ownerId: user,
      });
      expect(own).toMatchObject({ message: "Own user context exists" });
      // A takes its own tokens too
      const atA = await connect(urls.a, await tokenFor(urls.a, subject));
      expect(typeof atA).not.toBe("string");
    });

    it("refuses a token for another server, from an untrusted issuer, forged or run out", async () => {
      const subject = await appToken(user, "st-login-4");
      expect(await connect(urls.b, await tokenFor(urls.a, subject))).toBe(
        wrongAudienceMessage,
      );
      expect(await connect(urls.c, await tokenFor(urls.c, subject))).toBe(
        untrustedIssuerMessage,
      );
      // D can't tell which server it is: no token is for it
      expect(await connect(urls.d, await tokenFor(urls.d, subject))).toBe(
        noServerTokensMessage,
      );

      const good = await tokenFor(urls.b, subject);
      const [h, p] = good.split(".");
      const claims = JSON.parse(Buffer.from(p!, "base64url").toString());
      const { iss, aud, sub, app, scope, sid } = claims;
      const bare = { iss, aud, sub, app, scope, sid };
      const forged = `${h}.${Buffer.from(
        JSON.stringify({ ...claims, sub: other }),
      ).toString("base64url")}.${good.split(".")[2]}`;
      expect(await connect(urls.b, forged)).toBe(invalidServerTokenMessage);

      // Signed by a key that isn't A's, naming A's key
      const stranger = unwrap(serverKey());
      const imposter = jwt.sign(bare, stranger.privateKey, {
        algorithm: "ES256",
        expiresIn: 600,
        header: { alg: "ES256", kid: keyA.kid, typ: "at+jwt" },
      });
      expect(await connect(urls.b, imposter)).toBe(invalidServerTokenMessage);

      const ran = issueServerToken(keyA, bare, -1).token;
      expect(await connect(urls.b, ran)).toBe(invalidServerTokenMessage);

      // Issued by A, for B, but only to read
      const reader = issueServerToken(keyA, { ...bare, scope: "data:read" });
      expect(await connect(urls.b, reader.token)).toBe(
        "Token lacks the data:read and data:write scopes",
      );
    });

    it("the login token still works where it was issued", async () => {
      const subject = await appToken(user, "st-login-5");
      const socket = await connect(urls.a, subject);
      expect(typeof socket).not.toBe("string");
      // and nowhere a server token is needed for: B looks it up like A
      expect(typeof (await connect(urls.b, subject))).not.toBe("string");
    });

    it("a socket takes a newer token of its login, and only that", async () => {
      const subject = await appToken(user, "st-login-6");
      const socket = (await connect(
        urls.b,
        await tokenFor(urls.b, subject),
      )) as Socket;
      const newer = await tokenFor(urls.b, subject);
      const moved = await call(socket, "v1:serverToken:renew", {
        token: newer,
      });
      const exp = (jwt.decode(newer) as jwt.JwtPayload).exp!;
      expect(moved).toEqual({
        data: { expiresAt: new Date(exp * 1000).toISOString() },
      });

      // Another login of the same user, another user's, another server's
      const second = await tokenFor(
        urls.b,
        await appToken(user, "st-login-6b"),
      );
      const theirs = await tokenFor(
        urls.b,
        await appToken(other, "st-login-6c"),
      );
      for (const token of [second, theirs]) {
        expect(
          await call(socket, "v1:serverToken:renew", { token }),
        ).toMatchObject({
          error: { message: "Token is of another login" },
        });
      }
      expect(
        await call(socket, "v1:serverToken:renew", {
          token: await tokenFor(urls.a, subject),
        }),
      ).toMatchObject({ error: { message: wrongAudienceMessage } });
      expect(
        await call(socket, "v1:serverToken:renew", { token: "opaque" }),
      ).toMatchObject({ error: { type: 0 } });

      // A socket of a login token has nothing to move
      const plain = (await connect(urls.a, subject)) as Socket;
      expect(
        await call(plain, "v1:serverToken:renew", {
          token: await tokenFor(urls.a, subject),
        }),
      ).toMatchObject({ error: { message: /login token/ } });
    });

    it("the SDK's REST API takes a server token for itself", async () => {
      const subject = await appToken(user, "st-login-7");
      const get = (at: string, token: string) =>
        request(at)
          .get(`/sdk-api/v1/files/no-such-file?ownerId=${user}`)
          .set("Authorization", `Bearer ${token}`);
      const here = await get(urls.b, await tokenFor(urls.b, subject));
      expect(here.status).toBe(404);
      const elsewhere = await get(urls.b, await tokenFor(urls.a, subject));
      expect([elsewhere.status, elsewhere.body.message]).toEqual([
        401,
        wrongAudienceMessage,
      ]);
    });

    it("refuses server tokens of a login that ended, on a socket, REST and a refresh", async () => {
      const sid = await appLogin(leaver, "st-login-8");
      const token = await tokenFor(urls.b, "st-login-8");
      const socket = (await connect(urls.b, token)) as Socket;
      const kept = await tokenFor(
        urls.b,
        await appToken(leaver, "st-login-8b"),
      );

      // B hears the login ended (from A, through the deployment), while a
      // refresh is on its way
      configs.b.endedLogins!.add({ userId: leaver, appId, sessionId: sid });
      expect(
        await call(socket, "v1:serverToken:renew", {
          token: await tokenFor(urls.b, "st-login-8"),
        }),
      ).toMatchObject({ error: { message: endedLoginMessage } });
      await configs.b.disconnectRevoked!({
        userId: leaver,
        appId,
        sessionId: sid,
      });
      await vi.waitFor(() => expect(socket.connected).toBe(false));

      // The SDK comes back with the token it holds
      expect(await connect(urls.b, token)).toBe(endedLoginMessage);
      const rest = await request(urls.b)
        .get(`/sdk-api/v1/files/no-such-file?ownerId=${leaver}`)
        .set("Authorization", `Bearer ${token}`);
      expect([rest.status, rest.body.message]).toEqual([
        401,
        endedLoginMessage,
      ]);
      // The user's other login is another
      expect(typeof (await connect(urls.b, kept))).not.toBe("string");
    });

    it("closes a socket whose login ended while it connected", async () => {
      const sid = await appLogin(leaver, "st-login-10");
      whileConnecting = async () => {
        await configs.b.disconnectRevoked!({
          userId: leaver,
          appId,
          sessionId: sid,
        });
      };
      const socket = await connect(
        urls.b,
        await tokenFor(urls.b, "st-login-10"),
      );
      whileConnecting = async () => {};
      expect(typeof socket).not.toBe("string");
      await vi.waitFor(() => expect((socket as Socket).connected).toBe(false));
    });

    it("after logging out everywhere, tokens from before are refused, new logins' taken", async () => {
      const { stores } = ctx();
      const subject = await appToken(leaver, "st-login-9");
      const atA = await tokenFor(urls.a, subject);
      const atB = await tokenFor(urls.b, subject);
      const others = await tokenFor(
        urls.b,
        await appToken(other, "st-login-9b"),
      );

      const out = await request(urls.a)
        .post("/api/v1/users/logout-everywhere")
        .set("Authorization", `Bearer ${await loginToken(stores, leaver)}`);
      expect(out.status).toBe(204);
      // The issuer itself, then B as the deployment tells it
      expect(await connect(urls.a, atA)).toBe(endedLoginMessage);
      await configs.b.disconnectRevoked!({ userId: leaver });
      // Then of another user's other app: theirs holds, and B still knows
      await configs.b.disconnectRevoked!({
        userId: other,
        appId: "st-other-app",
      });
      expect(typeof (await connect(urls.b, others))).not.toBe("string");
      expect(await connect(urls.b, atB)).toBe(endedLoginMessage);

      // Logging in again (next second: tokens say when in seconds)
      await new Promise((r) => setTimeout(r, 1005 - (Date.now() % 1000)));
      const again = await tokenFor(
        urls.b,
        await appToken(leaver, "st-login-9c"),
      );
      expect(typeof (await connect(urls.b, again))).not.toBe("string");
    });

    it("refuses a token meant to hold longer than server tokens do", async () => {
      const long = issueServerToken(
        keyA,
        {
          iss: urls.a,
          aud: urls.b,
          sub: user,
          app: appId,
          scope: "data:read data:write",
          sid: "s",
        },
        SERVER_TOKEN_TTL_S + 60,
      ).token;
      expect(await connect(urls.b, long)).toBe(invalidServerTokenMessage);
    });

    it("users table is where the user still has to be", async () => {
      // A token of a user B doesn't know (deleted since) is refused
      const ghost = issueServerToken(keyA, {
        iss: urls.a,
        aud: urls.b,
        sub: "st-ghost",
        app: appId,
        scope: "data:read data:write",
        sid: "s",
      }).token;
      expect(await connect(urls.b, ghost)).toBe("User does not exist");
      unwrap(
        await ctx().db.insertOne(collectionNames.users, {
          id: "st-ghost",
          handle: "stghost",
          name: "Ghost",
          email: "ghost@bazaar.test",
        }),
      );
      expect(typeof (await connect(urls.b, ghost))).not.toBe("string");
    });
  });
}

describe("issuer keys", () => {
  beforeEach(() => vi.useFakeTimers());
  afterEach(() => vi.useRealTimers());

  const issuer = "https://issuer.example";
  /** A fake issuer: its JWKS, and how often it was asked */
  const fakeIssuer = () => {
    const state = { keys: [unwrap(serverKey())], asked: 0 };
    const fetchFn = (async (url: string) => {
      expect(url).toBe(`${issuer}/.well-known/jwks.json`);
      state.asked++;
      return new Response(
        JSON.stringify({ keys: state.keys.map((k) => k.jwk) }),
      );
    }) as unknown as typeof fetch;
    return { state, fetchFn };
  };
  const own = () => ({ iss: "https://me.example", key: unwrap(serverKey()) });

  it("are fetched once, kept for an hour", async () => {
    const { state, fetchFn } = fakeIssuer();
    const keys = issuerKeys(own, fetchFn);
    const kid = state.keys[0]!.kid;
    expect(await keys(issuer, kid)).toBeDefined();
    expect(await keys(issuer, kid)).toBeDefined();
    expect(state.asked).toBe(1);
    await vi.advanceTimersByTimeAsync(61 * 60_000);
    await keys(issuer, kid);
    expect(state.asked).toBe(2);
  });

  it("an unknown key asks again, at most every 30 seconds", async () => {
    const { state, fetchFn } = fakeIssuer();
    const keys = issuerKeys(own, fetchFn);
    await keys(issuer, state.keys[0]!.kid);
    // The issuer moved to a new key
    state.keys = [unwrap(serverKey())];
    const kid = state.keys[0]!.kid;
    expect(await keys(issuer, kid)).toBeUndefined();
    expect(await keys(issuer, "made-up")).toBeUndefined();
    expect(state.asked).toBe(1);
    await vi.advanceTimersByTimeAsync(31_000);
    expect(await keys(issuer, kid)).toBeDefined();
    expect(state.asked).toBe(2);
  });

  it("held keys stay in use while the issuer can't be reached", async () => {
    const { state, fetchFn } = fakeIssuer();
    let down = false;
    const keys = issuerKeys(own, (async (url: string) => {
      if (down) throw new Error("connect ECONNREFUSED");
      return fetchFn(url);
    }) as typeof fetch);
    const kid = state.keys[0]!.kid;
    await keys(issuer, kid);
    down = true;
    await vi.advanceTimersByTimeAsync(61 * 60_000);
    expect(await keys(issuer, kid)).toBeDefined();
  });

  it("asks once for many callers, and not again soon after failing", async () => {
    const { state, fetchFn } = fakeIssuer();
    const kid = state.keys[0]!.kid;
    const keys = issuerKeys(own, fetchFn);
    const found = await Promise.all(
      Array.from({ length: 10 }, () => keys(issuer, kid)),
    );
    expect(found.every((k) => k != null)).toBe(true);
    expect(state.asked).toBe(1);

    let asked = 0;
    const failing = issuerKeys(own, (async () => {
      asked++;
      throw new Error("connect ECONNREFUSED");
    }) as unknown as typeof fetch);
    for (let i = 0; i < 5; i++) {
      await expect(failing(issuer, kid)).rejects.toThrow("ECONNREFUSED");
    }
    expect(asked).toBe(1);
    await vi.advanceTimersByTimeAsync(31_000);
    await expect(failing(issuer, kid)).rejects.toThrow();
    expect(asked).toBe(2);
  });

  it("a malformed key doesn't spoil the others", async () => {
    const good = unwrap(serverKey());
    const keys = issuerKeys(
      own,
      (async () =>
        new Response(
          JSON.stringify({
            keys: [
              { kty: "EC", crv: "P-256", kid: "bad", x: "AA", y: "AA" },
              good.jwk,
            ],
          }),
        )) as unknown as typeof fetch,
    );
    expect(await keys(issuer, "bad")).toBeUndefined();
    expect(await keys(issuer, good.kid)).toBeDefined();
  });

  it("this server's own key is never fetched", async () => {
    const { state, fetchFn } = fakeIssuer();
    const me = own();
    const keys = issuerKeys(() => me, fetchFn);
    expect(await keys(me.iss, me.key.kid)).toBeDefined();
    expect(await keys(me.iss, "other")).toBeUndefined();
    expect(state.asked).toBe(0);
  });
});

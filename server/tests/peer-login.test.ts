import request from "supertest";
import { vi } from "vitest";
import http from "node:http";
import type { AddressInfo } from "node:net";
import { randomUUID } from "node:crypto";
import jwt from "jsonwebtoken";
import express from "express";
import { io } from "socket.io-client";
import { hashSecret } from "../utils/secret-hash.ts";

import { server } from "../server.ts";
import type { ServerConfig } from "../types/config.ts";
import type { Organization } from "../types/db-records.ts";
import { AppData } from "../appdata/index.ts";
import { createBazaarStores, type BazaarStores } from "../bazaar/stores.ts";
import { createLocalStores } from "../bazaar/local.ts";
import { migrateBazaar } from "../db/lifecycle/migrate.ts";
import { getMockDbFactory } from "../db/factory/mock.ts";
import { unwrap } from "../types/result.ts";
import { serverKey, type ServerKey } from "../oauth2/signed.ts";
import {
  callNotAllowedMessage,
  invalidCallMessage,
  sendCall,
} from "../node/calls.ts";
import { notAPeerMessage, notYourUserMessage, peerApi } from "../peer/peer.ts";
import { CACHE_MS, endFormerPeersLogins } from "../peer/registry.ts";
import { fakeRegistry, type FakeRegistry } from "./helpers/fake-registry.ts";
import { notOwnUserMessage } from "../peer/provider.ts";
import {
  notListedMessage,
  peerAccount,
  peerLoginFailedMessage,
  takenAccountMessage,
} from "../peer/login.ts";
import { loginState, staleLoginMessage } from "../controllers/workos-auth.ts";
import { dashboardToken } from "../controllers/login.ts";
import { nameAtHomeMessage } from "../controllers/users.ts";
import { retryCloses } from "../peer/home.ts";
import { rateLimitNames } from "../limits/constants.ts";
import { localStores } from "../bazaar/stores.ts";
import { createRemoteUser } from "../utils/users.ts";
import { getDbCases } from "./helpers/db-cases.ts";
import { useTestContextOnce } from "./helpers/context.ts";

const listen = (s: http.Server) =>
  new Promise<string>((resolve) =>
    s.listen(0, () =>
      resolve(`http://localhost:${(s.address() as AddressInfo).port}`),
    ),
  );

/** What the fake peer answers its token endpoint with */
let fakeIdToken = "";

const jwtBearer = "urn:ietf:params:oauth:client-assertion-type:jwt-bearer";

for (const { factory, name } of getDbCases()) {
  describe(`Peer login - ${name}`, () => {
    const ctx = useTestContextOnce({ factory });
    /** home: the users' own server; peer: where they log in; other: another peer of both */
    const urls = { home: "", peer: "", other: "", fake: "" };
    const keys = {} as Record<keyof typeof urls, ServerKey>;
    const stores = {} as Record<keyof typeof urls, BazaarStores>;
    const servers: http.Server[] = [];

    /** The registry all of them joined: each sees the peers `accepts` names */
    let registry: FakeRegistry;
    const accepts: Record<string, (keyof typeof urls)[]> = {
      home: ["peer", "other"],
      peer: ["home", "other", "fake"],
      other: ["home", "peer"],
    };

    /** A server with stores of its own (but `home`: the backend under test) */
    async function start(which: keyof typeof urls) {
      let s: BazaarStores = ctx().stores;
      let appData = ctx().appData;
      if (which !== "home") {
        const f = getMockDbFactory();
        const bazaar = await f.openTable("bazaar");
        unwrap(await migrateBazaar(bazaar));
        const own = createBazaarStores(createLocalStores(bazaar), () => data);
        const data: AppData = new AppData(f, own);
        s = own;
        appData = data;
      }
      keys[which] = unwrap(serverKey());
      stores[which] = s;
      const srv = server({
        ...ctx().serverConfig,
        stores: s,
        appData,
        frontendDir: "./",
        publicUrl: () => urls[which],
        serverKey: keys[which],
        issuerKeys: undefined,
        // The peer's limit: `other` has used up its renames
        ...(which === "peer" && {
          watchdog: {
            inc: (limit: string, caller: string, call: string) =>
              limit === rateLimitNames.peerCall &&
              caller === urls.other &&
              call === "users.update"
                ? { message: "Over", retryAfterSeconds: 7, limit: "rate" }
                : null,
            dec: () => {},
          },
        }),
      } as ServerConfig);
      servers.push(srv);
      urls[which] = await listen(srv);
      unwrap(
        await s.registry.insert({ id: registry.url, joinedAt: new Date() }),
      );
      registry.servers.set(urls[which], { active: true, tier: "backend" });
    }

    /** A server no one here federates with */
    const stranger = "http://localhost:1";

    beforeAll(async () => {
      registry = await fakeRegistry();
      registry.view = (caller, url) => {
        const which = (Object.keys(urls) as (keyof typeof urls)[]).find(
          (k) => urls[k] === caller,
        );
        const seen = (accepts[which!] ?? []).some((a) => urls[a] === url);
        return seen ? { active: true, tier: "backend" } : undefined;
      };
      await start("home");
      await start("peer");
      await start("other");

      // A peer of the peer's that answers with the ID token a test chose
      keys.fake = unwrap(serverKey());
      const fake = express();
      fake.get("/.well-known/openid-configuration", (_req, res) => {
        res.json({
          issuer: urls.fake,
          authorization_endpoint: `${urls.fake}/peer-login`,
          token_endpoint: `${urls.fake}/token`,
        });
      });
      fake.get("/.well-known/jwks.json", (_req, res) => {
        res.json({ keys: [keys.fake.jwk] });
      });
      fake.post("/token", (_req, res) => {
        res.json({ id_token: fakeIdToken });
      });
      const fakeServer = http.createServer(fake);
      servers.push(fakeServer);
      urls.fake = await listen(fakeServer);
    });
    afterAll(() => {
      for (const s of servers) s.close();
      registry.close();
    });

    /** A dashboard login at `at`: its token */
    const dashboard = async (at: string, handle: string, name: string) => {
      const res = await request(at)
        .post("/api/v1/auth/dev-login")
        .send({ email: `${handle}@example.com`, handle, name });
      expect(res.status).toBe(200);
      return res.body.token as string;
    };

    /**
     * The dashboard's peer login at `peer` for a user of `home`, up to the
     * code: what came back, and the nonce the browser kept
     */
    async function untilCode(token: string, at = urls.peer, home = urls.home) {
      const start = await request(at)
        .get("/api/v1/auth/peer")
        .query({ server: home });
      expect(start.status).toBe(200);
      const url = new URL(start.body.url as string);
      expect(url.origin + url.pathname).toBe(`${home}/peer-login`);
      const q = Object.fromEntries(url.searchParams);
      const res = await request(home)
        .post("/api/v1/peer-login/authorize")
        .set("Authorization", `Bearer ${token}`)
        .send(q);
      return { res, nonce: start.body.nonce as string, q };
    }

    /** The whole login: the answer of the peer's callback */
    async function login(token: string, at = urls.peer, home = urls.home) {
      const { res, nonce } = await untilCode(token, at, home);
      expect(res.status).toBe(200);
      const back = new URL(res.body.redirectURL as string);
      expect(back.origin + back.pathname).toBe(`${at}/auth/callback`);
      expect(back.searchParams.get("iss")).toBe(home);
      return request(at)
        .post("/api/v1/auth/callback")
        .send({
          code: back.searchParams.get("code"),
          state: back.searchParams.get("state"),
          nonce,
          peer: home,
        });
    }

    /** What the peer sends the home's token endpoint, signed with `key` */
    const tokenRequest = (
      code: string,
      verifier: string,
      redirectUri: string,
      opts: { key?: ServerKey; client?: string; audience?: string } = {},
    ) => {
      const client = opts.client ?? urls.peer;
      const key = opts.key ?? keys[client === urls.other ? "other" : "peer"];
      return request(urls.home)
        .post("/api/v1/peer-login/token")
        .type("form")
        .send({
          grant_type: "authorization_code",
          code,
          redirect_uri: redirectUri,
          code_verifier: verifier,
          client_id: client,
          client_assertion_type: jwtBearer,
          client_assertion: jwt.sign({}, key.privateKey, {
            algorithm: "ES256",
            expiresIn: 60,
            issuer: client,
            subject: client,
            audience: opts.audience ?? `${urls.home}/api/v1/peer-login/token`,
            jwtid: randomUUID(),
            header: { alg: "ES256", kid: key.kid },
          }),
        });
    };

    it("describes itself as an OpenID provider to its peers", async () => {
      const res = await request(urls.home).get(
        "/.well-known/openid-configuration",
      );
      expect(res.body).toMatchObject({
        issuer: urls.home,
        authorization_endpoint: `${urls.home}/peer-login`,
        token_endpoint: `${urls.home}/api/v1/peer-login/token`,
        jwks_uri: `${urls.home}/.well-known/jwks.json`,
        token_endpoint_auth_methods_supported: ["private_key_jwt"],
      });
      const config = await request(urls.peer).get("/api/v1/auth/config");
      expect(config.body.peers).toBe(true);
    });

    it("takes word of a server's removal from its registry only", async () => {
      const removed = (key: ServerKey, from: string) =>
        sendCall(
          key,
          from,
          urls.home,
          "servers.removed",
          { url: urls.fake },
          peerApi,
        );
      // Not its registry: refused before its keys are asked for
      for (const [key, from] of [
        [keys.peer, urls.peer],
        [keys.other, stranger],
      ] as const) {
        expect(await removed(key, from)).toMatchObject({
          success: false,
          error: { status: 403, message: callNotAllowedMessage },
        });
      }
      // In the registry's name, signed by another key
      expect(
        await removed({ ...keys.other, kid: registry.key.kid }, registry.url),
      ).toMatchObject({
        success: false,
        error: { status: 401, message: invalidCallMessage },
      });
      // A node's call is no peer's
      const asNode = await sendCall(
        registry.key,
        registry.url,
        urls.home,
        "servers.removed",
        { url: urls.fake },
      );
      expect(asNode).toMatchObject({ success: false, error: { status: 404 } });
    });

    it("logs in a user of a peer as name@host, with no email", async () => {
      const token = await dashboard(urls.home, "alice", "Alice");
      const res = await login(token);
      expect(res.status).toBe(200);
      expect(res.body.needsOnboarding).toBe(false);
      const me = await request(urls.peer)
        .get("/api/v1/users")
        .set("Authorization", `Bearer ${res.body.token}`);
      const host = new URL(urls.home).host;
      expect(me.body).toMatchObject({ handle: `alice@${host}`, name: "Alice" });
      const user = unwrap(
        await localStores(stores.peer).users.getById(me.body.id as string),
      );
      expect(user).toMatchObject({ home: urls.home });
      expect(user?.email).toBeUndefined();
      expect(user?.lastLogin).toBeDefined();
      // Their ID is the one at home
      const atHome = await request(urls.home)
        .get("/api/v1/users")
        .set("Authorization", `Bearer ${token}`);
      // Their ID here is of the home's and theirs there
      // The same ID as at home
      expect(me.body.id).toBe(atHome.body.id);

      // A new name at home comes along at the next login
      unwrap(
        await stores.home.users.update({
          id: atHome.body.id,
          name: "Alice A.",
        }),
      );
      expect((await login(token)).status).toBe(200);
      expect(
        unwrap(await localStores(stores.peer).users.getById(me.body.id)),
      ).toMatchObject({ name: "Alice A.", handle: `alice@${host}` });
    });

    it("refuses servers that aren't peers, at each end", async () => {
      // The peer doesn't send users to a server it doesn't federate with
      const start = await request(urls.peer)
        .get("/api/v1/auth/peer")
        .query({ server: stranger });
      expect([start.status, start.body.message]).toEqual([
        403,
        notAPeerMessage,
      ]);
      // Nor takes a callback naming one
      const back = await request(urls.peer).post("/api/v1/auth/callback").send({
        code: "c",
        state: "s",
        nonce: "n",
        peer: stranger,
      });
      expect([back.status, back.body.message]).toEqual([403, notAPeerMessage]);
      // The home asks no codes for a server that isn't its peer
      const token = await dashboard(urls.home, "bobby", "Bob");
      const asked = await request(urls.home)
        .post("/api/v1/peer-login/authorize")
        .set("Authorization", `Bearer ${token}`)
        .send({
          client_id: stranger,
          redirect_uri: `${stranger}/auth/callback`,
          code_challenge: "x".repeat(43),
          code_challenge_method: "S256",
        });
      expect(asked.status).toBe(400);
    });

    it("sends codes only back to the peer's own origin", async () => {
      const token = await dashboard(urls.home, "carol", "Carol");
      const { q } = await untilCode(token);
      const res = await request(urls.home)
        .post("/api/v1/peer-login/authorize")
        .set("Authorization", `Bearer ${token}`)
        .send({ ...q, redirect_uri: `${urls.other}/auth/callback` });
      expect(res.status).toBe(400);
      expect(res.body.redirectURL).toBeUndefined();
    });

    it("vouches only for its own users", async () => {
      // A user of the peer, known at home too: home isn't theirs
      const id = randomUUID();
      unwrap(
        await createRemoteUser(stores.home, {
          id,
          handle: "dave@peer.example",
          name: "Dave",
          home: urls.peer,
        }),
      );
      const daveToken = unwrap(await dashboardToken(ctx().serverConfig, id));
      const { res } = await untilCode(daveToken);
      expect([res.status, res.body.message]).toEqual([403, notOwnUserMessage]);
    });

    it("swaps a code once, for the client it's for, with its verifier, and the client's own key", async () => {
      const token = await dashboard(urls.home, "erin", "Erin");
      const code = async () => {
        const { res, nonce, q } = await untilCode(token);
        const back = new URL(res.body.redirectURL as string);
        return {
          code: back.searchParams.get("code")!,
          nonce,
          redirectUri: q.redirect_uri!,
        };
      };

      const a = await code();
      const ok = await tokenRequest(a.code, a.nonce, a.redirectUri);
      expect(ok.status).toBe(200);
      const idToken = jwt.decode(ok.body.id_token as string, {
        complete: true,
      })!;
      expect(idToken.header).toMatchObject({
        alg: "ES256",
        kid: keys.home.kid,
      });
      expect(idToken.payload).toMatchObject({
        iss: urls.home,
        aud: urls.peer,
        preferred_username: "erin",
        name: "Erin",
      });
      expect(idToken.payload).not.toHaveProperty("email");
      // Again
      const again = await tokenRequest(a.code, a.nonce, a.redirectUri);
      expect(again.body).toMatchObject({ error: "invalid_grant" });

      // Another verifier
      const b = await code();
      expect(
        (await tokenRequest(b.code, "x".repeat(43), b.redirectUri)).body,
      ).toMatchObject({ error: "invalid_grant" });
      // Signed by another key under the peer's key ID
      const c = await code();
      expect(
        (
          await tokenRequest(c.code, c.nonce, c.redirectUri, {
            key: { ...keys.other, kid: keys.peer.kid },
          })
        ).body,
      ).toMatchObject({ error: "invalid_client" });
      // By a server the home doesn't federate with
      const d = await code();
      expect(
        (
          await tokenRequest(d.code, d.nonce, d.redirectUri, {
            client: urls.fake,
            key: keys.fake,
          })
        ).body,
      ).toMatchObject({ error: "invalid_client" });
      // By another peer
      expect(
        (
          await tokenRequest(d.code, d.nonce, d.redirectUri, {
            client: urls.other,
          })
        ).body,
      ).toMatchObject({ error: "invalid_grant" });
      // An assertion meant for another server
      expect(
        (
          await tokenRequest(d.code, d.nonce, d.redirectUri, {
            audience: `${urls.other}/api/v1/peer-login/token`,
          })
        ).body,
      ).toMatchObject({ error: "invalid_client" });
      // Another token of the home's, for the peer: no code
      const me = await request(urls.home)
        .get("/api/v1/users")
        .set("Authorization", `Bearer ${token}`);
      const notACode = jwt.sign(
        { redirect_uri: d.redirectUri, code_challenge: loginState(d.nonce) },
        keys.home.privateKey,
        {
          algorithm: "ES256",
          expiresIn: 60,
          issuer: urls.home,
          audience: urls.peer,
          subject: me.body.id as string,
          jwtid: randomUUID(),
          header: { alg: "ES256", kid: keys.home.kid, typ: "at+jwt" },
        },
      );
      expect(
        (await tokenRequest(notACode, d.nonce, d.redirectUri)).body,
      ).toMatchObject({ error: "invalid_grant" });
      // The code itself still works
      expect((await tokenRequest(d.code, d.nonce, d.redirectUri)).status).toBe(
        200,
      );
      // Swapped for another redirect URI than it was sent to
      const e = await code();
      expect(
        (await tokenRequest(e.code, e.nonce, `${urls.peer}/elsewhere`)).body,
      ).toMatchObject({ error: "invalid_grant" });
    });

    it("refuses a callback for another peer than the one the browser chose", async () => {
      const token = await dashboard(urls.home, "frank", "Frank");
      const { res, nonce } = await untilCode(token);
      const back = new URL(res.body.redirectURL as string);
      const answer = await request(urls.peer)
        .post("/api/v1/auth/callback")
        .send({
          code: back.searchParams.get("code"),
          state: back.searchParams.get("state"),
          nonce,
          peer: urls.other,
        });
      expect([answer.status, answer.body.message]).toEqual([
        400,
        staleLoginMessage,
      ]);
    });

    it("takes only an ID token its peer signed, for it, for this login", async () => {
      const ivy = randomUUID();
      const nonce = "fake-nonce";
      const state = loginState(`${urls.fake}\n${nonce}`);
      const idToken = (
        claims: Record<string, unknown>,
        key: ServerKey = keys.fake,
      ) =>
        jwt.sign(
          {
            preferred_username: "ivana",
            name: "Ivy",
            nonce: state,
            iss: urls.fake,
            aud: urls.peer,
            sub: ivy,
            ...claims,
          },
          key.privateKey,
          {
            algorithm: "ES256",
            expiresIn: 60,
            header: { alg: "ES256", kid: keys.fake.kid, typ: "JWT" },
          },
        );
      const callback = (token: string) => {
        fakeIdToken = token;
        return request(urls.peer)
          .post("/api/v1/auth/callback")
          .send({ code: "c", state, nonce, peer: urls.fake });
      };
      const refused = [401, peerLoginFailedMessage];
      const answer = async (token: string) => {
        const res = await callback(token);
        return [res.status, res.body.message];
      };

      // Signed by another key under the peer's key ID
      expect(await answer(idToken({}, keys.other))).toEqual(refused);
      // For another server
      expect(await answer(idToken({ aud: urls.other }))).toEqual(refused);
      // For another login
      expect(await answer(idToken({ nonce: "other" }))).toEqual(refused);
      // Its own, as the registry lists them
      const host = new URL(urls.fake).host;
      registry.users.set(ivy, {
        id: ivy,
        handle: `ivana@${host}`,
        home: urls.fake,
      });
      const ok = await callback(idToken({}));
      expect(ok.status).toBe(200);
      expect(
        unwrap(await localStores(stores.peer).users.getById(ivy)),
      ).toMatchObject({ handle: `ivana@${host}`, home: urls.fake });
      // No handle but a handle of the peer's rules
      expect(
        await answer(idToken({ preferred_username: "x@a.example" })),
      ).toEqual(refused);
      expect(await answer(idToken({ preferred_username: undefined }))).toEqual(
        refused,
      );
    });

    it("lets a peer name no one here but its own users", async () => {
      // A user here, and their app DB
      const token = await dashboard(urls.peer, "judy", "Judy");
      const judy = await request(urls.peer)
        .get("/api/v1/users")
        .set("Authorization", `Bearer ${token}`);
      const victim = judy.body.id as string;
      const nonce = "taker-nonce";
      const state = loginState(`${urls.fake}\n${nonce}`);
      const login = async (sub: string, i: number) => {
        fakeIdToken = jwt.sign(
          {
            iss: urls.fake,
            aud: urls.peer,
            sub,
            nonce: state,
            preferred_username: `taker${i}`,
            name: "Taker",
          },
          keys.fake.privateKey,
          {
            algorithm: "ES256",
            expiresIn: 60,
            header: { alg: "ES256", kid: keys.fake.kid, typ: "JWT" },
          },
        );
        return request(urls.peer)
          .post("/api/v1/auth/callback")
          .send({ code: "c", state, nonce, peer: urls.fake });
      };
      // As a user here
      expect(await login(victim, 0)).toMatchObject({
        status: 409,
        body: { message: takenAccountMessage },
      });
      // As a path to their files, or no user ID at all
      for (const [i, sub] of [
        `./${victim}`,
        `../${victim}`,
        victim.toUpperCase(),
        "fake-ivy",
      ].entries()) {
        expect(await login(sub, i + 1)).toMatchObject({
          status: 401,
          body: { message: peerLoginFailedMessage },
        });
      }
      // Another server's user, not seen here yet: the registry lists them there
      const kim = await dashboard(urls.home, "kimberly", "Kim");
      const kimId = (
        await request(urls.home)
          .get("/api/v1/users")
          .set("Authorization", `Bearer ${kim}`)
      ).body.id as string;
      expect(registry.users.get(kimId)?.home).toBe(urls.home);
      expect(await login(kimId, 8)).toMatchObject({
        status: 403,
        body: { message: notListedMessage },
      });
      expect(
        unwrap(await localStores(stores.peer).users.getById(kimId)),
      ).toBeNull();
      // Its own user: their ID there, as the registry lists them
      const own = randomUUID();
      const fake = new URL(urls.fake).host;
      // Not listed yet
      expect((await login(own, 9)).status).toBe(403);
      registry.users.set(own, {
        id: own,
        handle: `taker9@${fake}`,
        home: urls.fake,
      });
      const res = await login(own, 9);
      expect(res.status).toBe(200);
      const me = await request(urls.peer)
        .get("/api/v1/users")
        .set("Authorization", `Bearer ${res.body.token}`);
      expect(me.body.id).toBe(own);
      // Judy is still Judy
      expect(
        unwrap(await localStores(stores.peer).users.getById(victim)),
      ).toMatchObject({ handle: "judy", name: "Judy" });
    });

    it("refuses an ID token the peer's server didn't sign for this login", async () => {
      const token = await dashboard(urls.home, "gina", "Gina");
      const { res, nonce } = await untilCode(token);
      const back = new URL(res.body.redirectURL as string);
      // The code works once: the peer's callback after someone swapped it
      const code = back.searchParams.get("code")!;
      expect(
        (await tokenRequest(code, nonce, `${urls.peer}/auth/callback`)).status,
      ).toBe(200);
      const answer = await request(urls.peer)
        .post("/api/v1/auth/callback")
        .send({
          code,
          state: back.searchParams.get("state"),
          nonce,
          peer: urls.home,
        });
      expect([answer.status, answer.body.message]).toEqual([
        401,
        peerLoginFailedMessage,
      ]);
    });

    it("finds a peer's user as any user who signed up", async () => {
      const token = await dashboard(urls.home, "olive", "Olive");
      const res = await login(token);
      const me = await request(urls.peer)
        .get("/api/v1/users")
        .set("Authorization", `Bearer ${res.body.token}`);
      const id = me.body.id as string;
      const handle = `olive@${new URL(urls.home).host}`;
      expect(
        unwrap(await stores.peer.users.find(handle)).map((u) => u.id),
      ).toEqual([id]);

      // In an app here, they ask who they are
      unwrap(
        await localStores(stores.peer).apps.insert({
          id: "peer-app",
          ownerId: id,
          name: "Peer app",
          redirectUris: ["http://localhost:3000/callback"],
          url: "http://localhost:3000",
        }),
      );
      const appToken = "peer-app-login";
      unwrap(
        await stores.peer.sessions.insert({
          userId: id,
          appId: "peer-app",
          accessTokenHash: hashSecret(appToken),
          accessTokenExpiresAt: new Date(Date.now() + 86_400_000),
          created: new Date(),
        }),
      );
      const socket = io(urls.peer, {
        auth: { token: appToken },
        reconnection: false,
        transports: ["websocket"],
      });
      try {
        await new Promise<void>((resolve, reject) => {
          socket.on("connect", () => resolve());
          socket.on("connect_error", reject);
        });
        const answer = await new Promise<Record<string, unknown>>((resolve) =>
          socket.emit("v1:users:get", {}, resolve),
        );
        expect(answer).toMatchObject({ data: { id, handle } });
      } finally {
        socket.close();
      }
    });

    it("logs a peer's user into no account that isn't theirs", async () => {
      // A user of this server: their server isn't the peer
      const token = await dashboard(urls.peer, "hank", "Hank");
      const me = await request(urls.peer)
        .get("/api/v1/users")
        .set("Authorization", `Bearer ${token}`);
      const taken = await peerAccount(
        { ...ctx().serverConfig, stores: stores.peer } as ServerConfig,
        { id: me.body.id, handle: "hank@home", name: "Hank", home: urls.home },
      );
      expect(taken).toMatchObject({
        success: false,
        error: { status: 409, message: takenAccountMessage },
      });
      // Nor a team's (an app's) or org's: they name DBs too
      const teamId = randomUUID();
      unwrap(
        await localStores(stores.peer).teams.insert({
          id: teamId,
          name: "T",
          ownerType: "user",
          ownerId: me.body.id as string,
          primary: false,
          admins: [me.body.id as string],
          members: [],
          requests: [],
          invites: [],
          createdAt: new Date(),
        }),
      );
      const orgId = randomUUID();
      unwrap(
        await localStores(stores.peer).orgs.insert({
          id: orgId,
          name: "O",
          handle: "oorg",
          admins: [me.body.id as string],
          createdAt: new Date(),
        } as Organization),
      );
      for (const id of [teamId, orgId]) {
        expect(
          await peerAccount(
            { ...ctx().serverConfig, stores: stores.peer } as ServerConfig,
            { id, handle: "x@home", name: "X", home: urls.home },
          ),
        ).toMatchObject({
          success: false,
          error: { status: 409, message: takenAccountMessage },
        });
      }
    });

    /** A user of the home logged in at the peer: their tokens and IDs there and here */
    async function atPeer(handle: string, name: string) {
      const homeToken = await dashboard(urls.home, handle, name);
      const homeId = (
        await request(urls.home)
          .get("/api/v1/users")
          .set("Authorization", `Bearer ${homeToken}`)
      ).body.id as string;
      const res = await login(homeToken);
      expect(res.status).toBe(200);
      return {
        homeToken,
        homeId,
        peerToken: res.body.token as string,
        peerId: homeId,
      };
    }
    const statusAt = async (at: string, token: string) =>
      (
        await request(at)
          .get("/api/v1/users")
          .set("Authorization", `Bearer ${token}`)
      ).status;

    it("ends a user's logins at the peers it logged them in at", async () => {
      const kim = await atPeer("kimmy", "Kim");
      expect(
        unwrap(
          await stores.home.vouches.getAll({ filter: { userId: kim.homeId } }),
        ),
      ).toMatchObject([{ userId: kim.homeId, peer: urls.peer }]);
      // Another user's login at the peer stays
      const lee = await atPeer("leeroy", "Lee");

      const out = await request(urls.home)
        .post("/api/v1/users/logout-everywhere")
        .set("Authorization", `Bearer ${kim.homeToken}`);
      expect(out.status).toBe(204);

      await vi.waitFor(async () =>
        expect(await statusAt(urls.peer, kim.peerToken)).toBe(401),
      );
      expect(await statusAt(urls.peer, lee.peerToken)).toBe(200);
    });

    it("asks again a peer that didn't take a user's logins ending", async () => {
      const rex = await atPeer("rexie", "Rex");
      // Logged in at a server that's down, too
      unwrap(
        await stores.home.vouches.insert({
          id: `${rex.homeId} ${stranger}`,
          userId: rex.homeId,
          peer: stranger,
        }),
      );
      const vouchOf = async (peer: string) =>
        unwrap(
          await stores.home.vouches.getAll({
            filter: { userId: rex.homeId, peer },
          }),
        )[0];
      const out = await request(urls.home)
        .post("/api/v1/users/logout-everywhere")
        .set("Authorization", `Bearer ${rex.homeToken}`);
      expect(out.status).toBe(204);
      await vi.waitFor(async () =>
        expect((await vouchOf(stranger))?.closeWanted).toBe(true),
      );
      expect((await vouchOf(urls.peer))?.closeWanted).not.toBe(true);

      // A peer that was down: asked again, and once it takes it, no more
      const home = {
        stores: stores.home,
        publicUrl: () => urls.home,
        serverKey: keys.home,
        acceptsPeer: () => true,
      };
      const again = await atPeer("rexette", "Rexette");
      unwrap(
        await stores.home.vouches.update({
          id: `${again.homeId} ${urls.peer}`,
          closeWanted: true,
        }),
      );
      expect(await statusAt(urls.peer, again.peerToken)).toBe(200);
      await retryCloses(home);
      expect(await statusAt(urls.peer, again.peerToken)).toBe(401);
      expect(
        unwrap(
          await stores.home.vouches.getAll({
            filter: { userId: again.homeId },
          }),
        )[0]?.closeWanted,
      ).toBe(false);
      expect((await vouchOf(stranger))?.closeWanted).toBe(true);
    });

    it("lets a peer end and rename only its own users", async () => {
      const max = await atPeer("maxim", "Max");
      const hank = await dashboard(urls.peer, "hanky", "Hanky");
      const hankId = (
        await request(urls.peer)
          .get("/api/v1/users")
          .set("Authorization", `Bearer ${hank}`)
      ).body.id as string;
      // Another peer naming the home's user, and the home naming a user here
      for (const [key, from, userId] of [
        [keys.other, urls.other, max.homeId],
        [keys.home, urls.home, hankId],
      ] as const) {
        for (const [call, args] of [
          ["sessions.close", { userId }],
          ["users.update", { userId, name: "Taken" }],
        ] as const) {
          // Over its limit here (the peer's watchdog, below)
          if (from === urls.other && call === "users.update") continue;
          expect(
            await sendCall(key, from, urls.peer, call, args, peerApi),
          ).toEqual({
            success: false,
            error: { status: 403, message: notYourUserMessage },
          });
        }
      }
      expect(await statusAt(urls.peer, max.peerToken)).toBe(200);
      expect(await statusAt(urls.peer, hank)).toBe(200);
      expect(
        unwrap(await localStores(stores.peer).users.getById(max.peerId)),
      ).toMatchObject({ name: "Max" });
      expect(
        unwrap(await localStores(stores.peer).users.getById(hankId)),
      ).toMatchObject({ name: "Hanky" });
    });

    it("takes a new name from the home, and none from the user here", async () => {
      const nia = await atPeer("niamh", "Nia");
      const renamed = await request(urls.home)
        .put("/api/v1/users")
        .set("Authorization", `Bearer ${nia.homeToken}`)
        .send({ name: "Nia N." });
      expect(renamed.status).toBe(200);
      await vi.waitFor(async () =>
        expect(
          unwrap(await localStores(stores.peer).users.getById(nia.peerId)),
        ).toMatchObject({ name: "Nia N." }),
      );

      const here = await request(urls.peer)
        .put("/api/v1/users")
        .set("Authorization", `Bearer ${nia.peerToken}`)
        .send({ name: "Someone else" });
      expect([here.status, here.body.message]).toEqual([
        403,
        nameAtHomeMessage,
      ]);
    });

    it("limits each peer's calls", async () => {
      const refused = await sendCall(
        keys.other,
        urls.other,
        urls.peer,
        "users.update",
        { userId: "u", name: "n" },
        peerApi,
      );
      expect(refused).toMatchObject({
        success: false,
        error: { status: 429, message: "Over" },
      });
      // Another call of the same peer, and the same call of another
      unwrap(
        await sendCall(
          keys.other,
          urls.other,
          urls.peer,
          "sessions.close",
          { userId: "u" },
          peerApi,
        ),
      );
      unwrap(
        await sendCall(
          keys.home,
          urls.home,
          urls.peer,
          "users.update",
          { userId: "u", name: "n" },
          peerApi,
        ),
      );
    });

    // These two remove peers: last
    it("ends the logins of a removed peer's users at once, when its registry says", async () => {
      const token = await dashboard(urls.other, "pablo", "Pablo");
      const res = await login(token, urls.peer, urls.other);
      expect(res.status).toBe(200);
      const peerToken = res.body.token as string;
      const local = await dashboard(urls.peer, "quinn", "Quinn");
      const status = async (t: string) =>
        (
          await request(urls.peer)
            .get("/api/v1/users")
            .set("Authorization", `Bearer ${t}`)
        ).status;
      expect(await status(peerToken)).toBe(200);

      unwrap(await registry.remove(urls.peer, urls.other));
      expect(await status(peerToken)).toBe(401);
      expect(await status(local)).toBe(200);
      // Its users log in no more
      const start = await request(urls.peer)
        .get("/api/v1/auth/peer")
        .query({ server: urls.other });
      expect([start.status, start.body.message]).toEqual([
        403,
        notAPeerMessage,
      ]);
    });

    it("keeps the logins of peers' users while the registry can't say", async () => {
      // A user of a server never asked about here: no answer kept
      const never = "https://never.example";
      const id = randomUUID();
      unwrap(
        await createRemoteUser(stores.other, {
          id,
          handle: "nell@never.example",
          name: "Nell",
          home: never,
        }),
      );
      unwrap(
        await stores.other.sessions.insert({
          userId: id,
          appId: "",
          accessTokenHash: hashSecret(`nell-${id}`),
          accessTokenExpiresAt: new Date(Date.now() + 86_400_000),
          created: new Date(),
        }),
      );
      const config = {
        ...ctx().serverConfig,
        stores: stores.other,
        frontendDir: "./",
        publicUrl: () => urls.other,
        serverKey: keys.other,
        issuerKeys: undefined,
      } as ServerConfig;
      servers.push(server(config));
      const left = async () =>
        unwrap(await stores.other.sessions.of(id)).length;
      // A restart while the registry is down: no answer, no logins ended
      registry.down = true;
      try {
        await endFormerPeersLogins(config);
        expect(await left()).toBe(1);
      } finally {
        registry.down = false;
      }
      // It says: not a peer
      await endFormerPeersLogins(config);
      expect(await left()).toBe(0);
    });

    it("lists a user at the registry again as their server vouches for them", async () => {
      const token = await dashboard(urls.home, "tessa", "Tessa");
      const id = (
        await request(urls.home)
          .get("/api/v1/users")
          .set("Authorization", `Bearer ${token}`)
      ).body.id as string;
      // A listing lost (the registry was down at signup)
      expect(registry.users.delete(id)).toBe(true);
      const res = await login(token);
      expect(res.status).toBe(200);
      expect(registry.users.get(id)).toMatchObject({ home: urls.home });
    });

    it("ends the logins of a former peer's users once its registry is asked again", async () => {
      const token = await dashboard(urls.home, "rosa", "Rosa");
      const res = await login(token, urls.other, urls.home);
      expect(res.status).toBe(200);
      const otherToken = res.body.token as string;
      const status = async () =>
        (
          await request(urls.other)
            .get("/api/v1/users")
            .set("Authorization", `Bearer ${otherToken}`)
        ).status;
      expect(await status()).toBe(200);

      // The registry no longer lists the home; no word sent. Its answer is
      // asked again once the last one is old: at start, and as time passes
      accepts.other = ["peer"];
      const later = vi
        .spyOn(Date, "now")
        .mockReturnValue(Date.now() + CACHE_MS + 1);
      try {
        const again = server({
          ...ctx().serverConfig,
          stores: stores.other,
          frontendDir: "./",
          publicUrl: () => urls.other,
          serverKey: keys.other,
          issuerKeys: undefined,
        } as ServerConfig);
        servers.push(again);
        await vi.waitFor(async () => expect(await status()).toBe(401));
      } finally {
        later.mockRestore();
      }
    });
  });
}

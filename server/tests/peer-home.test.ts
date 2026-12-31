/**
 * Peers, each its users' home: a user's data stays at their home, whichever
 * peer's app they use (peer/). Two real servers that are each other's peers
 * (`home` on the backend under test, `peer` on its own in-memory DBs), and
 * a third for refusals.
 */
import request from "supertest";
import { vi } from "vitest";
import http from "node:http";
import type { AddressInfo } from "node:net";
import { randomUUID } from "node:crypto";
import { io, type Socket } from "socket.io-client";
import { GranteeType } from "@bzr/bazaar-types";

import { server } from "../server.ts";
import type { ServerConfig } from "../types/config.ts";
import { AppData } from "../appdata/index.ts";
import {
  createBazaarStores,
  localStores,
  type BazaarStores,
} from "../bazaar/stores.ts";
import { createLocalStores } from "../bazaar/local.ts";
import { migrateBazaar } from "../db/lifecycle/migrate.ts";
import { getMockDbFactory } from "../db/factory/mock.ts";
import { unwrap } from "../types/result.ts";
import { hashSecret } from "../utils/secret-hash.ts";
import {
  accessTokenType,
  issueServerToken,
  appTokenScope,
  notIssuersUserMessage,
  serverKey,
  tokenExchangeGrant,
  type ServerKey,
} from "../oauth2/signed.ts";
import { sendCall } from "../node/calls.ts";
import { ownerElsewhereMessage } from "../node/node.ts";
import { peerApi } from "../peer/peer.ts";
import { asPeerUser, notOwnUserMessage } from "../peer/home.ts";
import { notAUserMessage } from "../peer/users.ts";
import { takenAccountMessage } from "../peer/login.ts";
import {
  notAnAppIdMessage,
  notAPeerAppMessage,
  takenAppIdMessage,
} from "../peer/apps.ts";
import { appsAtHomeMessage } from "../controllers/oauth2.ts";
import { atHomeMessage } from "../middleware/auth.ts";
import { orgAdminsHereMessage } from "../controllers/organizations.ts";
import {
  notATeamMessage,
  retryCopies,
  teamElsewhereMessage,
  teamsAtHomeMessage,
} from "../peer/teams.ts";
import {
  noSuchPermissionMessage,
  notAnOwnerMessage,
  notYourOwnerMessage,
} from "../peer/grants.ts";
import { noSuchRequestMessage, noSuchUserMessage } from "../peer/contacts.ts";
import { ErrorTypes } from "../errors/api.ts";
import { getDbCases } from "./helpers/db-cases.ts";
import { useTestContextOnce } from "./helpers/context.ts";
import { challenge, codeVerifier } from "./helpers/pkce.ts";
import { fakeRegistry, type FakeRegistry } from "./helpers/fake-registry.ts";

const listen = (s: http.Server) =>
  new Promise<string>((resolve) =>
    s.listen(0, () =>
      resolve(`http://localhost:${(s.address() as AddressInfo).port}`),
    ),
  );

const redirectUri = "http://localhost:3000/callback";

for (const { factory, name } of getDbCases()) {
  describe(`Peers: data at home - ${name}`, () => {
    const ctx = useTestContextOnce({ factory });
    /** home: Alice's server; peer: Bob's, with Bob's app; other: a third peer */
    // `gone`: a peer that never answers
    const urls = { home: "", peer: "", other: "", gone: "http://127.0.0.1:9" };
    const keys = {} as Record<keyof typeof urls, ServerKey>;
    const stores = {} as Record<keyof typeof urls, BazaarStores>;
    const configs = {} as Record<keyof typeof urls, ServerConfig>;
    const servers: http.Server[] = [];
    const sockets: Socket[] = [];
    /** The peer's app, and its owner */
    const appId = randomUUID();
    let bob: { id: string; token: string; handle: string };
    let sessions = 0;
    let registry: FakeRegistry;

    async function start(which: keyof typeof urls, accepts: string[]) {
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
      const config = {
        ...ctx().serverConfig,
        stores: s,
        appData,
        frontendDir: "./",
        publicUrl: () => urls[which],
        serverKey: keys[which],
        issuerKeys: undefined,
        trustsIssuer: undefined,
        getDataLocation: async () => undefined,
        acceptsPeer: (url: string) =>
          accepts.map((a) => urls[a as keyof typeof urls]).includes(url),
      } as ServerConfig;
      configs[which] = config;
      const srv = server(config);
      servers.push(srv);
      urls[which] = await listen(srv);
      // In the registry: for finding users only, `acceptsPeer` says who's a peer
      unwrap(
        await s.registry.insert({ id: registry.url, joinedAt: new Date() }),
      );
      registry.servers.set(urls[which], { active: true, tier: "backend" });
    }

    /** A dashboard login at `at`: its token and the user's ID */
    const dashboard = async (at: string, handle: string) => {
      const res = await request(at)
        .post("/api/v1/auth/dev-login")
        .send({ email: `${handle}@example.com`, handle, name: handle });
      expect(res.status).toBe(200);
      const token = res.body.token as string;
      const me = await request(at)
        .get("/api/v1/users")
        .set("Authorization", `Bearer ${token}`);
      return { token, id: me.body.id as string };
    };

    /** A login of the app at `which` for `userId`: its token */
    const appToken = async (which: keyof typeof urls, userId: string) => {
      const token = `ph-login-${++sessions}`;
      unwrap(
        await stores[which].sessions.insert({
          userId,
          appId,
          accessTokenHash: hashSecret(token),
          accessTokenExpiresAt: new Date(Date.now() + 86_400_000),
          created: new Date(),
        }),
      );
      return token;
    };

    /** `user` of `from` made known at `to`, as before a token or call */
    const tell = async (
      from: "home" | "peer",
      to: "home" | "peer",
      user: { id: string; handle: string },
    ) =>
      unwrap(
        await sendCall(
          keys[from],
          urls[from],
          urls[to],
          "users.upsert",
          { user: asPeerUser({ ...user, name: user.handle }) },
          peerApi,
        ),
      );

    /** A dashboard call at `at` */
    const rest = (
      at: string,
      token: string,
      method: "get" | "post" | "put" | "delete",
      path: string,
      body?: object,
    ) =>
      request(at)
        [method](`/api/v1${path}`)
        .set("Authorization", `Bearer ${token}`)
        .send(body);

    beforeAll(async () => {
      registry = await fakeRegistry();
      await start("home", ["peer", "other", "gone"]);
      await start("peer", ["home", "other", "gone"]);
      await start("other", ["home", "peer"]);
      bob = { ...(await dashboard(urls.peer, "bobby")), handle: "bobby" };
      unwrap(
        await stores.peer.apps.insert({
          id: appId,
          ownerId: bob.id,
          name: "Bob's app",
          url: "http://localhost:3000",
          redirectUris: [redirectUri],
        }),
      );
    });

    afterAll(() => {
      for (const s of sockets) s.close();
      for (const s of servers) s.close();
      registry.close();
    });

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
    const connected = async (at: string, token: string) => {
      const socket = await connect(at, token);
      if (typeof socket === "string") throw new Error(socket);
      return socket;
    };
    const call = (socket: Socket, event: string, payload: unknown) =>
      new Promise<Record<string, unknown>>((resolve) =>
        socket.emit(event, payload, resolve),
      );

    /** The app's login at the home, through its consent page: the token answer */
    async function appLogin(token: string) {
      const app = await request(urls.home)
        .get(`/api/v1/oauth2/app/${appId}`)
        .query({ server: urls.peer });
      expect(app.body).toEqual({
        data: { id: appId, name: "Bob's app", server: urls.peer },
      });
      const authorized = await request(urls.home)
        .post("/api/v1/oauth2/authorize")
        .set("Authorization", `Bearer ${token}`)
        .send({
          client_id: appId,
          server: urls.peer,
          redirect_uri: redirectUri,
          response_type: "code",
          state: "s",
          ...challenge,
        });
      expect(authorized.body.error).toBeUndefined();
      const back = new URL(authorized.body.redirectURL as string);
      expect(back.origin + back.pathname).toBe(redirectUri);
      // Swapped at the home, which says so
      expect(back.searchParams.get("iss")).toBe(urls.home);
      return request(urls.home)
        .post("/api/v1/oauth2/token")
        .type("form")
        .send({
          grant_type: "authorization_code",
          code: back.searchParams.get("code"),
          client_id: appId,
          redirect_uri: redirectUri,
          code_verifier: codeVerifier,
        });
    }

    /** A server token from the home for the peer */
    const exchange = (subject: string, audience = urls.peer) =>
      request(urls.home).post("/api/v1/oauth2/token").send({
        grant_type: tokenExchangeGrant,
        subject_token_type: accessTokenType,
        subject_token: subject,
        audience,
      });

    it("logs a user in to a peer's app at their home", async () => {
      const alice = await dashboard(urls.home, "alice");
      const res = await appLogin(alice.token);
      expect(res.status).toBe(200);
      // The API is the home's; the app's market is at its server
      expect(res.body).toMatchObject({
        api_uri: urls.home,
        app_uri: urls.peer,
      });
      expect(
        unwrap(await localStores(stores.home).peerApps.getById(appId)),
      ).toMatchObject({
        server: urls.peer,
        name: "Bob's app",
        redirectUris: [redirectUri],
      });
      // An unknown redirect URI: refused, as for the home's own apps
      const wrong = await request(urls.home)
        .post("/api/v1/oauth2/authorize")
        .set("Authorization", `Bearer ${alice.token}`)
        .send({
          client_id: appId,
          server: urls.peer,
          redirect_uri: "http://localhost:3000/elsewhere",
          response_type: "code",
          state: "s",
          ...challenge,
        });
      expect(wrong.body.error.message).toMatch(/`redirect_uri` does not match/);
    });

    it("asks only peers for their apps, and keeps no app with another owner's ID", async () => {
      const stranger = await request(urls.home)
        .get(`/api/v1/oauth2/app/${appId}`)
        .query({ server: "http://localhost:1" });
      expect(stranger.body).toEqual({
        error: { message: notAPeerAppMessage },
      });
      // The other peer naming its app by a user's ID here
      const alice = await dashboard(urls.home, "alicia");
      const other = await request(urls.home)
        .get(`/api/v1/oauth2/app/${alice.id}`)
        .query({ server: urls.other });
      expect(other.body).toEqual({ error: { message: takenAppIdMessage } });
      // Or by the peer's app's
      const taken = await request(urls.home)
        .get(`/api/v1/oauth2/app/${appId}`)
        .query({ server: urls.other });
      expect(taken.body).toEqual({ error: { message: takenAppIdMessage } });
      // IDs name DBs: a UUID, telling DBs apart from every app's here
      const ask = async (id: string) => {
        unwrap(
          await stores.other.apps.insert({
            id,
            ownerId: randomUUID(),
            name: "Other's",
            url: "http://localhost:3000",
            redirectUris: [redirectUri],
          }),
        );
        return (
          await request(urls.home)
            .get(`/api/v1/oauth2/app/${id}`)
            .query({ server: urls.other })
        ).body;
      };
      expect(await ask("x_..%2Fy")).toEqual({
        error: { message: notAnAppIdMessage },
      });
      const own = randomUUID();
      unwrap(
        await stores.home.apps.insert({
          id: own,
          ownerId: alice.id,
          name: "Home's",
          url: "http://localhost:3000",
          redirectUris: [redirectUri],
        }),
      );
      const alike = own.slice(0, 26) + randomUUID().slice(26);
      expect(await ask(alike)).toEqual({
        error: { message: takenAppIdMessage },
      });
      // Shown, not kept, before anyone logs in to it
      const fresh = randomUUID();
      expect(await ask(fresh)).toMatchObject({ data: { id: fresh } });
      expect(
        unwrap(await localStores(stores.home).peerApps.getById(fresh)),
      ).toBeNull();
    });

    it("sends a peer's user to their home for app logins", async () => {
      const alice = await dashboard(urls.home, "alissa");
      // Known at the peer, logged in to its dashboard
      unwrap(
        await sendCall(
          keys.home,
          urls.home,
          urls.peer,
          "users.upsert",
          { user: asPeerUser({ ...alice, handle: "alissa", name: "Alissa" }) },
          peerApi,
        ),
      );
      const { dashboardToken } = await import("../controllers/login.ts");
      const token = unwrap(
        await dashboardToken(
          { stores: stores.peer } as ServerConfig,
          alice.id,
          "127.0.0.1",
        ),
      );
      const res = await request(urls.peer)
        .post("/api/v1/oauth2/authorize")
        .set("Authorization", `Bearer ${token}`)
        .send({
          client_id: appId,
          redirect_uri: redirectUri,
          response_type: "code",
          state: "s",
          ...challenge,
        });
      expect(res.body).toEqual({
        error: { message: appsAtHomeMessage, home: urls.home },
      });
    });

    it("takes a peer's server tokens for its own users only", async () => {
      const alice = await dashboard(urls.home, "alina");
      const login = (await appLogin(alice.token)).body.access_token as string;
      const swapped = await exchange(login);
      expect(swapped.status).toBe(200);
      // Known at the peer as the home's, and the home knows it vouched
      expect(
        unwrap(await localStores(stores.peer).users.getById(alice.id)),
      ).toMatchObject({
        home: urls.home,
        handle: `alina@${new URL(urls.home).host}`,
      });
      expect(
        unwrap(
          await stores.home.vouches.getAll({ filter: { userId: alice.id } }),
        ),
      ).toMatchObject([{ peer: urls.peer }]);
      const socket = await connect(urls.peer, swapped.body.access_token);
      expect(typeof socket).not.toBe("string");

      // The home's token for the peer's own user, or one it never named
      for (const sub of [bob.id, randomUUID()]) {
        const forged = issueServerToken(keys.home, {
          iss: urls.home,
          sub,
          aud: urls.peer,
          app: appId,
          scope: appTokenScope,
          sid: "s",
        });
        expect(await connect(urls.peer, forged.token)).toBe(
          notIssuersUserMessage,
        );
        const rest = await request(urls.peer)
          .get("/sdk-api/v1/files/some-file")
          .set("Authorization", `Bearer ${forged.token}`);
        expect([rest.status, rest.body.message]).toEqual([
          401,
          notIssuersUserMessage,
        ]);
      }
      // Another peer's token for the home's user
      const other = issueServerToken(keys.other, {
        iss: urls.other,
        sub: alice.id,
        aud: urls.peer,
        app: appId,
        scope: appTokenScope,
        sid: "s",
      });
      expect(await connect(urls.peer, other.token)).toBe(notIssuersUserMessage);
    });

    it("sends contexts of a peer's owners to that peer, and serves none of their data", async () => {
      const alice = await dashboard(urls.home, "alivia");
      const login = (await appLogin(alice.token)).body.access_token as string;
      // The home knows Bob from his server
      unwrap(
        await sendCall(
          keys.peer,
          urls.peer,
          urls.home,
          "users.upsert",
          { user: asPeerUser({ ...bob, handle: "bobby", name: "Bob" }) },
          peerApi,
        ),
      );
      const socket = await connected(urls.home, login);
      expect(
        await call(socket, "v1:createContext", { ownerId: bob.id }),
      ).toMatchObject({ uri: urls.peer });
      // The app's own DB is at its server
      expect(
        await call(socket, "v1:createContext", { ownerId: appId }),
      ).toMatchObject({ uri: urls.peer });
      // Her own here
      expect(
        (await call(socket, "v1:createContext", { ownerId: alice.id })).uri,
      ).toBeUndefined();
      expect(
        (
          await call(socket, "v1:collection:getAll", {
            collectionName: "notes",
            ownerId: bob.id,
          })
        ).error,
      ).toEqual({
        type: ErrorTypes.DatabaseDoesNotExist,
        message: ownerElsewhereMessage,
      });
    });

    it("lets a user of the home open a peer's owner's data there", async () => {
      const alice = await dashboard(urls.home, "aliyah");
      const login = (await appLogin(alice.token)).body.access_token as string;
      const token = (await exchange(login)).body.access_token as string;
      // Bob shares his notes, at his server
      const bobs = await connected(urls.peer, await appToken("peer", bob.id));
      expect(
        (await call(bobs, "v1:collections:create", { collectionName: "notes" }))
          .error,
      ).toBeUndefined();
      await call(bobs, "v1:collection:insertOne", {
        collectionName: "notes",
        doc: { id: "n1", text: "for Aliyah" },
      });
      expect(
        (
          await call(bobs, "v1:permissions:create", {
            permission: {
              collectionName: "notes",
              granteeType: GranteeType.USER,
              granteeId: alice.id,
              types: ["read"],
            },
          })
        ).error,
      ).toBeUndefined();
      const hers = await connected(urls.peer, token);
      expect(
        await call(hers, "v1:collection:getAll", {
          collectionName: "notes",
          ownerId: bob.id,
        }),
      ).toMatchObject({ data: [{ id: "n1", text: "for Aliyah" }] });
      // The app's market is at its server
      expect(await call(hers, "v1:products:list", {})).toEqual({ data: [] });
      expect(await call(hers, "v1:purchases:list", {})).toEqual({ data: [] });

      // Her list of what she was granted is at her home, which asks Bob's
      // server for the permission
      expect(
        unwrap(await stores.home.grantedPermissions.of(alice.id)),
      ).toMatchObject([{ ownerId: bob.id, appId, server: urls.peer }]);
      expect(unwrap(await stores.peer.grantedPermissions.of(alice.id))).toEqual(
        [],
      );
      const atHome = await connected(urls.home, login);
      const listed = await call(atHome, "v1:granted_permissions:list", {});
      expect(listed).toMatchObject({
        data: [
          {
            ownerId: bob.id,
            permission: { collectionName: "notes", granteeId: alice.id },
          },
        ],
      });
      expect((listed.data as object[])[0]).not.toHaveProperty("server");

      // Taken back: gone from her home
      const permission = (
        (await call(bobs, "v1:permissions:list", {})).data as {
          id: string;
          granteeId?: string;
        }[]
      ).find((p) => p.granteeId === alice.id);
      // Asked only by her home
      const grant = {
        granteeId: alice.id,
        ownerId: bob.id,
        appId,
        permissionId: permission!.id,
      };
      const ask = (key: ServerKey, from: string) =>
        sendCall(key, from, urls.peer, "grants.permission", { grant }, peerApi);
      expect(await ask(keys.home, urls.home)).toMatchObject({
        success: true,
        value: { permission: { id: permission!.id } },
      });
      expect(await ask(keys.other, urls.other)).toEqual({
        success: false,
        error: { status: 404, message: noSuchPermissionMessage },
      });
      expect(
        (
          await call(bobs, "v1:permissions:delete", {
            permissionId: permission!.id,
          })
        ).error,
      ).toBeUndefined();
      expect(unwrap(await stores.home.grantedPermissions.of(alice.id))).toEqual(
        [],
      );
    });

    it("indexes grants only of the caller's owners, for its own users", async () => {
      const ines = await dashboard(urls.home, "inesita");
      const grant = {
        granteeId: ines.id,
        ownerId: bob.id,
        appId,
        permissionId: randomUUID(),
      };
      await tell("peer", "home", bob);
      // Bob's data is at his server: another peer indexes nothing of his
      expect(
        await sendCall(
          keys.other,
          urls.other,
          urls.home,
          "grants.index",
          { grant },
          peerApi,
        ),
      ).toEqual({
        success: false,
        error: { status: 403, message: notYourOwnerMessage },
      });
      // Nor for someone who isn't the home's
      expect(
        await sendCall(
          keys.peer,
          urls.peer,
          urls.home,
          "grants.index",
          { grant: { ...grant, granteeId: bob.id } },
          peerApi,
        ),
      ).toMatchObject({ success: false, error: { status: 404 } });
      // Nor a permission of the home's owners for another server's user
      expect(
        await sendCall(
          keys.other,
          urls.other,
          urls.home,
          "grants.permission",
          { grant: { ...grant, ownerId: ines.id } },
          peerApi,
        ),
      ).toEqual({
        success: false,
        error: { status: 404, message: noSuchPermissionMessage },
      });
      // Owner IDs name DBs: UUIDs only
      expect(
        await sendCall(
          keys.peer,
          urls.peer,
          urls.home,
          "grants.index",
          { grant: { ...grant, ownerId: "bob_x" } },
          peerApi,
        ),
      ).toEqual({
        success: false,
        error: { status: 400, message: notAnOwnerMessage },
      });
      expect(unwrap(await stores.home.grantedPermissions.of(ines.id))).toEqual(
        [],
      );
    });

    it("takes a peer's user from that peer only", async () => {
      const alice = await dashboard(urls.home, "alix");
      const upsert = (key: ServerKey, from: string, user: unknown) =>
        sendCall(key, from, urls.peer, "users.upsert", { user }, peerApi);
      unwrap(
        await upsert(
          keys.home,
          urls.home,
          asPeerUser({ ...alice, handle: "alix", name: "Alix" }),
        ),
      );
      // Another peer naming her, or the peer's own user
      for (const id of [alice.id, bob.id]) {
        expect(
          await upsert(
            keys.other,
            urls.other,
            asPeerUser({ id, handle: "taker", name: "Taker" }),
          ),
        ).toEqual({
          success: false,
          error: { status: 409, message: takenAccountMessage },
        });
      }
      expect(
        await upsert(keys.home, urls.home, {
          sub: "../x",
          preferred_username: "x",
          name: "X",
        }),
      ).toEqual({
        success: false,
        error: { status: 400, message: notAUserMessage },
      });
    });

    it("connects users of two peers, each side's rows at its home", async () => {
      const alice = {
        ...(await dashboard(urls.home, "amara")),
        handle: "amara",
      };
      await tell("home", "peer", alice);
      await tell("peer", "home", bob);
      const request_ = await rest(
        urls.peer,
        bob.token,
        "post",
        "/contacts/connect",
        {
          userId: alice.id,
        },
      );
      expect([request_.status, request_.body.message]).toEqual([
        200,
        "Contact connection requested.",
      ]);
      // Hers at her home, a copy at his
      const requests = await rest(
        urls.home,
        alice.token,
        "get",
        "/connection_requests",
      );
      expect(requests.body).toMatchObject([
        { contactUserId: bob.id, handle: `bobby@${new URL(urls.peer).host}` },
      ]);
      expect(
        unwrap(
          await stores.peer.connectionRequests.of(alice.id, {
            filter: { contactUserId: bob.id },
          }),
        ),
      ).toHaveLength(1);
      // Asked again: once
      await rest(urls.peer, bob.token, "post", "/contacts/connect", {
        userId: alice.id,
      });
      expect(
        unwrap(await stores.home.connectionRequests.of(alice.id)),
      ).toHaveLength(1);

      const accepted = await rest(
        urls.home,
        alice.token,
        "post",
        "/contacts/connect",
        {
          userId: bob.id,
        },
      );
      expect(accepted.body.message).toBe(
        "Contact connection request accepted.",
      );
      expect(
        unwrap(await stores.home.contacts.between(alice.id, bob.id)),
      ).toMatchObject({ connected: true });
      expect(
        unwrap(await stores.peer.contacts.between(bob.id, alice.id)),
      ).toMatchObject({ connected: true });
      expect(unwrap(await stores.home.connectionRequests.of(alice.id))).toEqual(
        [],
      );
      expect(unwrap(await stores.peer.connectionRequests.of(alice.id))).toEqual(
        [],
      );

      const out = await rest(
        urls.home,
        alice.token,
        "put",
        `/contacts/${bob.id}`,
      );
      expect(out.status).toBe(200);
      expect(
        unwrap(await stores.peer.contacts.between(bob.id, alice.id)),
      ).toMatchObject({ connected: false });
    });

    it("finds a peer's user never seen here through the registry", async () => {
      const carla = await dashboard(urls.home, "carla");
      const dave = await dashboard(urls.other, "davey");
      const host = new URL(urls.home).host;
      const find = async (query: string) =>
        (await rest(urls.other, dave.token, "post", "/users/find", { query }))
          .body;
      // Listed by her home as she signed up
      expect(registry.users.get(carla.id)).toMatchObject({
        handle: `carla@${host}`,
        home: urls.home,
      });

      // Found at another server, made there with her home
      expect(await find(`Carla@${host}`)).toMatchObject([
        { id: carla.id, handle: `carla@${host}` },
      ]);
      expect(
        unwrap(await localStores(stores.other).users.getById(carla.id)),
      ).toMatchObject({ home: urls.home, handle: `carla@${host}` });
      // So she's asked to connect, at her home
      const fromDave = await rest(
        urls.other,
        dave.token,
        "post",
        "/contacts/connect",
        {
          userId: carla.id,
        },
      );
      expect(fromDave.status).toBe(200);
      expect(
        unwrap(
          await stores.home.connectionRequests.of(carla.id, {
            filter: { contactUserId: dave.id },
          }),
        ),
      ).toHaveLength(1);
    });

    it("finds a listed peer's user by handle for apps and team invites", async () => {
      const kai = await dashboard(urls.home, "kaikai");
      const host = new URL(urls.home).host;

      // An app at the other server asks for them by handle
      const lou = await dashboard(urls.other, "loulou");
      const socket = await connected(
        urls.other,
        await appToken("other", lou.id),
      );
      const got = await call(socket, "v1:users:get", {
        handle: `kaikai@${host}`,
      });
      expect(got).toMatchObject({ data: { id: kai.id } });

      // And a team there invites them
      const made = await rest(urls.other, lou.token, "post", "/teams", {
        name: "Choir",
        ownerId: lou.id,
      });
      expect(made.status).toBe(200);
      const mia = await dashboard(urls.home, "miamia");
      // Never seen there
      expect(
        unwrap(await localStores(stores.other).users.getById(mia.id)),
      ).toBeNull();
      const invited = await rest(
        urls.other,
        lou.token,
        "put",
        `/teams/${made.body.id as string}/inviteMember`,
        { query: `miamia@${host}` },
      );
      expect(invited.status).toBe(200);
      expect(
        unwrap(await stores.other.teams.getById(made.body.id as string)),
      ).toMatchObject({ invites: [mia.id] });
    });

    it("takes from the registry only a peer's user, by the handle asked", async () => {
      const dave = await dashboard(urls.other, "devon");
      const find = async (query: string) =>
        (await rest(urls.other, dave.token, "post", "/users/find", { query }))
          .body;
      const id = randomUUID();
      const list = (handle: string, home: string, as = id) =>
        registry.users.set(as, { id: as, handle, home });
      // At a server that isn't the other's peer
      const gone = new URL(urls.gone).host;
      list(`erin@${gone}`, urls.gone);
      expect(await find(`erin@${gone}`)).toEqual([]);
      // Listed at another host than its home's
      const host = new URL(urls.home).host;
      const peer = new URL(urls.peer).host;
      list(`fern@${peer}`, urls.home);
      expect(await find(`fern@${peer}`)).toEqual([]);
      // With an ID against the rules
      list(`hana@${host}`, urls.home, "../x");
      expect(await find(`hana@${host}`)).toEqual([]);
      // With the ID of another user here
      const ivy = await dashboard(urls.other, "ivyy");
      list(`ivana@${host}`, urls.home, ivy.id);
      expect(await find(`ivana@${host}`)).toEqual([]);
      expect(
        unwrap(await localStores(stores.other).users.getById(id)),
      ).toBeNull();
    });

    it("drops a declined request at its sender's home", async () => {
      const dora = {
        ...(await dashboard(urls.home, "dorabella")),
        handle: "dorabella",
      };
      await tell("home", "peer", dora);
      await tell("peer", "home", bob);
      await rest(urls.peer, bob.token, "post", "/contacts/connect", {
        userId: dora.id,
      });
      const [received] = unwrap(
        await stores.home.connectionRequests.of(dora.id),
      );
      const declined = await rest(
        urls.home,
        dora.token,
        "delete",
        `/connection_requests/${received!.id}`,
      );
      expect(declined.status).toBe(200);
      expect(unwrap(await stores.peer.connectionRequests.of(dora.id))).toEqual(
        [],
      );
      // Dropped here too when the sender's home doesn't answer
      await rest(urls.peer, bob.token, "post", "/contacts/connect", {
        userId: dora.id,
      });
      const [again] = unwrap(await stores.home.connectionRequests.of(dora.id));
      unwrap(
        await localStores(stores.home).users.update({
          id: bob.id,
          home: urls.gone,
        }),
      );
      const unheard = await rest(
        urls.home,
        dora.token,
        "delete",
        `/connection_requests/${again!.id}`,
      );
      unwrap(
        await localStores(stores.home).users.update({
          id: bob.id,
          home: urls.peer,
        }),
      );
      expect(unheard.status).toBe(200);
      expect(unwrap(await stores.home.connectionRequests.of(dora.id))).toEqual(
        [],
      );
    });

    it("writes contacts only of its users, for the caller's", async () => {
      const ella = {
        ...(await dashboard(urls.home, "ellabelle")),
        handle: "ellabelle",
      };
      const contactCall = (
        key: ServerKey,
        from: string,
        to: string,
        call: string,
        args: object,
      ) =>
        sendCall(key, from, to, call, args as Record<string, unknown>, peerApi);
      await tell("peer", "home", bob);
      // Another peer, as Bob
      expect(
        await contactCall(
          keys.other,
          urls.other,
          urls.home,
          "contacts.request",
          {
            from: asPeerUser({ ...bob, name: "Bob" }),
            to: ella.id,
          },
        ),
      ).toMatchObject({ success: false, error: { status: 409 } });
      // Accepting a request no one sent
      expect(
        await contactCall(keys.peer, urls.peer, urls.home, "contacts.accept", {
          from: asPeerUser({ ...bob, name: "Bob" }),
          to: ella.id,
        }),
      ).toEqual({
        success: false,
        error: { status: 409, message: noSuchRequestMessage },
      });
      // For a user of another server
      expect(
        await contactCall(keys.peer, urls.peer, urls.home, "contacts.request", {
          from: asPeerUser({ ...bob, name: "Bob" }),
          to: bob.id,
        }),
      ).toEqual({
        success: false,
        error: { status: 404, message: noSuchUserMessage },
      });
      expect(unwrap(await stores.home.connectionRequests.of(ella.id))).toEqual(
        [],
      );
    });

    it("keeps a peer's user's contacts and notifications at their home", async () => {
      const fay = {
        ...(await dashboard(urls.home, "fayette")),
        handle: "fayette",
      };
      await tell("home", "peer", fay);
      const { dashboardToken } = await import("../controllers/login.ts");
      const token = unwrap(
        await dashboardToken(
          { stores: stores.peer } as ServerConfig,
          fay.id,
          "127.0.0.1",
        ),
      );
      for (const path of [
        "/contacts",
        "/connection_requests",
        "/notifications",
      ]) {
        const res = await rest(urls.peer, token, "get", path);
        expect([res.status, res.body]).toEqual([
          403,
          { message: atHomeMessage, home: urls.home },
        ]);
      }
      // Nor runs an org there
      const own = await rest(urls.peer, token, "post", "/organizations", {
        handle: "fayorg",
        name: "Fay's",
      });
      expect([own.status, own.body.message]).toEqual([
        400,
        orgAdminsHereMessage,
      ]);
      const bobs = await rest(urls.peer, bob.token, "post", "/organizations", {
        handle: "boborg",
        name: "Bob's",
      });
      expect(bobs.status).toBe(200);
      const added = await rest(
        urls.peer,
        bob.token,
        "put",
        `/organizations/${bobs.body.id}/addAdmin`,
        { userId: fay.id },
      );
      expect([added.status, added.body.message]).toEqual([
        400,
        orgAdminsHereMessage,
      ]);
    });

    it("stores a peer's user's notifications at their home, when they reach them", async () => {
      const gina = {
        ...(await dashboard(urls.home, "ginevra")),
        handle: "ginevra",
      };
      const hal = {
        ...(await dashboard(urls.home, "halbert")),
        handle: "halbert",
      };
      for (const u of [gina, hal]) await tell("home", "peer", u);
      await tell("peer", "home", bob);
      // Gina and Bob are contacts; Hal is a stranger to Bob
      await rest(urls.peer, bob.token, "post", "/contacts/connect", {
        userId: gina.id,
      });
      await rest(urls.home, gina.token, "post", "/contacts/connect", {
        userId: bob.id,
      });
      const bobs = await connected(urls.peer, await appToken("peer", bob.id));
      for (const recipientId of [gina.id, hal.id]) {
        expect(
          await call(bobs, "v1:notifications:create", {
            recipientId,
            message: "Hello from Bob",
            path: "/inbox",
          }),
        ).toEqual({ message: "Created notification successfully" });
      }
      await vi.waitFor(async () =>
        expect(
          unwrap(await stores.home.notifications.of(gina.id)),
        ).toMatchObject([
          {
            senderId: bob.id,
            appId,
            message: "Hello from Bob",
            path: "/inbox",
          },
        ]),
      );
      expect(unwrap(await stores.home.notifications.of(hal.id))).toEqual([]);
      // Nothing of hers at his server
      expect(unwrap(await stores.peer.notifications.of(gina.id))).toEqual([]);

      // Blocked: dropped too
      const blocked = await rest(
        urls.home,
        gina.token,
        "put",
        `/notifications/blocked/${bob.id}`,
      );
      expect(blocked.status).toBeLessThan(300);
      await call(bobs, "v1:notifications:create", {
        recipientId: gina.id,
        message: "Again",
      });
      expect(unwrap(await stores.home.notifications.of(gina.id))).toHaveLength(
        1,
      );
    });

    it("copies a team to its people's homes, managed where it's kept", async () => {
      const jo = {
        ...(await dashboard(urls.home, "josefina")),
        handle: "josefina",
      };
      await tell("home", "peer", jo);
      const made = await rest(urls.peer, bob.token, "post", "/teams", {
        name: "Band",
        ownerId: bob.id,
      });
      expect([made.status, made.body.message]).toEqual([200, undefined]);
      const teamId = made.body.id as string;
      // No one of the home's in it: no copy
      expect(unwrap(await stores.home.teams.getById(teamId))).toBeNull();

      const invited = await rest(
        urls.peer,
        bob.token,
        "put",
        `/teams/${teamId}/inviteMember`,
        { query: `josefina@${new URL(urls.home).host}` },
      );
      expect(invited.status).toBe(200);
      expect(unwrap(await stores.home.teams.getById(teamId))).toMatchObject({
        name: "Band",
        invites: [jo.id],
        home: urls.peer,
      });
      // Taken at the team's server
      const { dashboardToken } = await import("../controllers/login.ts");
      const hersAtPeer = unwrap(
        await dashboardToken(
          { stores: stores.peer } as ServerConfig,
          jo.id,
          "127.0.0.1",
        ),
      );
      const accepted = await rest(
        urls.peer,
        hersAtPeer,
        "put",
        `/teams/${teamId}/acceptInvite`,
      );
      expect(accepted.status).toBe(200);
      expect(
        unwrap(await stores.home.teams.memberOf(jo.id)).find(
          (t) => t.id === teamId,
        ),
      ).toMatchObject({ members: [jo.id], invites: [], home: urls.peer });
      // Not managed at her home
      const left = await rest(
        urls.home,
        jo.token,
        "put",
        `/teams/${teamId}/leaveMembership`,
      );
      expect([left.status, left.body.message]).toEqual([
        400,
        teamElsewhereMessage,
      ]);

      const removed = await rest(
        urls.peer,
        bob.token,
        "put",
        `/teams/${teamId}/removeMember`,
        { userId: jo.id },
      );
      expect(removed.status).toBe(200);
      expect(unwrap(await stores.home.teams.getById(teamId))).toBeNull();
    });

    it("keeps copies only of the caller's teams, for its own users", async () => {
      const kai = await dashboard(urls.home, "kaimana");
      const team = {
        id: randomUUID(),
        name: "Squad",
        ownerType: "user",
        ownerId: bob.id,
        primary: false,
        admins: [bob.id],
        members: [kai.id],
        invites: [],
        requests: [],
        createdAt: new Date().toISOString(),
      };
      const index = (key: ServerKey, from: string, t: object) =>
        sendCall(key, from, urls.home, "teams.index", { team: t }, peerApi);
      expect(await index(keys.peer, urls.peer, team)).toEqual({
        success: true,
        value: {},
      });
      // Another peer: neither its copy, nor a local owner's ID
      for (const t of [team, { ...team, id: kai.id }]) {
        expect(await index(keys.other, urls.other, t)).toEqual({
          success: false,
          error: { status: 403, message: notYourOwnerMessage },
        });
      }
      expect(
        await sendCall(
          keys.other,
          urls.other,
          urls.home,
          "teams.unindex",
          { teamId: team.id },
          peerApi,
        ),
      ).toMatchObject({ success: false, error: { status: 403 } });
      // Nor one the caller says the home's users own
      expect(
        await index(keys.peer, urls.peer, {
          ...team,
          id: randomUUID(),
          ownerId: kai.id,
        }),
      ).toEqual({
        success: false,
        error: { status: 403, message: notYourOwnerMessage },
      });
      // IDs name DBs: UUIDs only
      expect(
        await index(keys.peer, urls.peer, { ...team, id: "squad_x" }),
      ).toEqual({
        success: false,
        error: { status: 400, message: notATeamMessage },
      });
      // A peer's user makes teams at their home
      await tell("peer", "home", bob);
      const { dashboardToken } = await import("../controllers/login.ts");
      const bobAtHome = unwrap(
        await dashboardToken(
          { stores: stores.home } as ServerConfig,
          bob.id,
          "127.0.0.1",
        ),
      );
      const made = await rest(urls.home, bobAtHome, "post", "/teams", {
        name: "Mine",
        ownerId: bob.id,
      });
      expect([made.status, made.body.message]).toEqual([
        400,
        teamsAtHomeMessage,
      ]);
      // None of the home's users in it
      expect(
        await index(keys.peer, urls.peer, {
          ...team,
          id: randomUUID(),
          members: [bob.id],
        }),
      ).toMatchObject({ success: false, error: { status: 404 } });
      expect(unwrap(await stores.home.teams.getById(team.id))).toMatchObject({
        home: urls.peer,
      });
    });

    it("takes back grants and contacts of a user whose home doesn't answer", async () => {
      const gil = {
        ...(await dashboard(urls.home, "gilberto")),
        handle: "gilberto",
      };
      await tell("home", "peer", gil);
      await tell("peer", "home", bob);
      await rest(urls.peer, bob.token, "post", "/contacts/connect", {
        userId: gil.id,
      });
      await rest(urls.home, gil.token, "post", "/contacts/connect", {
        userId: bob.id,
      });
      const bobs = await connected(urls.peer, await appToken("peer", bob.id));
      await call(bobs, "v1:collections:create", { collectionName: "gils" });
      const made = await call(bobs, "v1:permissions:create", {
        permission: {
          collectionName: "gils",
          granteeType: GranteeType.USER,
          granteeId: gil.id,
          types: ["read"],
        },
      });
      expect(made.error).toBeUndefined();
      // His home goes away
      unwrap(
        await localStores(stores.peer).users.update({
          id: gil.id,
          home: urls.gone,
        }),
      );
      expect(
        (await call(bobs, "v1:permissions:delete", { permissionId: made.id }))
          .error,
      ).toBeUndefined();
      expect(
        (
          (await call(bobs, "v1:permissions:list", {})).data as {
            granteeId?: string;
          }[]
        ).filter((p) => p.granteeId === gil.id),
      ).toEqual([]);
      expect(
        unwrap(await stores.peer.contacts.between(bob.id, gil.id)),
      ).toMatchObject({ connected: true });
      const out = await rest(
        urls.peer,
        bob.token,
        "put",
        `/contacts/${gil.id}`,
      );
      expect(out.status).toBe(200);
      expect(
        unwrap(await stores.peer.contacts.between(bob.id, gil.id)),
      ).toMatchObject({ connected: false });

      // Not indexed at the grantee's home: not granted, for a team too
      const team = await rest(urls.peer, bob.token, "post", "/teams", {
        name: "Gil's fans",
        ownerId: bob.id,
      });
      const perms = `/teams/${team.body.id as string}/permissions`;
      const forTeam = await rest(urls.peer, bob.token, "post", perms, {
        appId,
        permission: {
          collectionName: "gils",
          granteeType: GranteeType.USER,
          granteeId: gil.id,
          types: ["read"],
        },
      });
      expect(forTeam.status).toBe(502);
      const kept = await rest(
        urls.peer,
        bob.token,
        "get",
        `${perms}?appId=${appId}`,
      );
      expect(kept.body.exists).toBe(true);
      expect(JSON.stringify(kept.body)).not.toContain(gil.id);
      const again = await call(bobs, "v1:permissions:create", {
        permission: {
          collectionName: "gils",
          granteeType: GranteeType.USER,
          granteeId: gil.id,
          types: ["read"],
        },
      });
      expect(again.error).toBeDefined();
      expect(
        (
          (await call(bobs, "v1:permissions:list", {})).data as {
            granteeId?: string;
          }[]
        ).filter((p) => p.granteeId === gil.id),
      ).toEqual([]);
    });

    it("tells a home again of a team until it takes the copy", async () => {
      const olga = await dashboard(urls.other, "olgaolga");
      unwrap(
        await sendCall(
          keys.other,
          urls.other,
          urls.peer,
          "users.upsert",
          {
            user: asPeerUser({ id: olga.id, handle: "olgaolga", name: "Olga" }),
          },
          peerApi,
        ),
      );
      const made = await rest(urls.peer, bob.token, "post", "/teams", {
        name: "Choir",
        ownerId: bob.id,
      });
      const teamId = made.body.id as string;
      // Her home doesn't take it now: she isn't there for a while
      const record = unwrap(
        await localStores(stores.other).users.getById(olga.id),
      )!;
      unwrap(await localStores(stores.other).users.delete(olga.id));
      const invited = await rest(
        urls.peer,
        bob.token,
        "put",
        `/teams/${teamId}/inviteMember`,
        { query: `olgaolga@${new URL(urls.other).host}` },
      );
      expect(invited.status).toBe(200);
      expect(unwrap(await stores.other.teams.getById(teamId))).toBeNull();
      expect(
        unwrap(await localStores(stores.peer).teams.getById(teamId)),
      ).toMatchObject({ copyTo: [urls.other], copyWanted: true });
      unwrap(await localStores(stores.other).users.insert(record));
      await retryCopies(configs.peer);
      expect(unwrap(await stores.other.teams.getById(teamId))).toMatchObject({
        invites: [olga.id],
        home: urls.peer,
      });
      expect(
        unwrap(await localStores(stores.peer).teams.getById(teamId)),
      ).toMatchObject({ copyTo: [], copyWanted: false });
    });

    it("sends contexts of an owner it knows only by a grant to the peer that indexed it", async () => {
      const hana = await dashboard(urls.home, "hanahana");
      const login = (await appLogin(hana.token)).body.access_token as string;
      // Known at the peer once her home vouches for her there
      expect((await exchange(login)).status).toBe(200);
      const cleo = await dashboard(urls.peer, "cleopatra");
      const cleos = await connected(urls.peer, await appToken("peer", cleo.id));
      await call(cleos, "v1:collections:create", { collectionName: "notes" });
      expect(
        (
          await call(cleos, "v1:permissions:create", {
            permission: {
              collectionName: "notes",
              granteeType: GranteeType.USER,
              granteeId: hana.id,
              types: ["read"],
            },
          })
        ).error,
      ).toBeUndefined();
      // Cleo isn't known at the home
      expect(unwrap(await stores.home.users.getById(cleo.id))).toBeNull();
      const atHome = await connected(urls.home, login);
      expect(
        await call(atHome, "v1:createContext", { ownerId: cleo.id }),
      ).toMatchObject({ uri: urls.peer });
    });

    it("vouches to peers only for its own users", async () => {
      const ivo = await dashboard(urls.peer, "ivoivo");
      await tell("peer", "home", { ...ivo, handle: "ivoivo" });
      // An app login of the peer's user at the home, swapped for another peer
      const swapped = await exchange(
        await appToken("home", ivo.id),
        urls.other,
      );
      expect([swapped.status, swapped.body.error?.message]).toEqual([
        403,
        notOwnUserMessage,
      ]);
    });
  });
}

/**
 * Data nodes (node/): a main server places owners' data on a node
 * (`getDataLocation`); the node keeps their app DBs and asks main, by signed
 * calls, what main keeps. Two real servers: main on the backend under test,
 * the node on its own in-memory DBs.
 */
import request from "supertest";
import type http from "http";
import type { AddressInfo } from "net";
import { io, type Socket } from "socket.io-client";
import { GranteeType } from "@bzr/bazaar-types";

import { server } from "../server.ts";
import {
  accessTokenType,
  serverKey,
  tokenExchangeGrant,
  untrustedIssuerMessage,
  type ServerKey,
} from "../oauth2/signed.ts";
import type { ServerConfig } from "../types/config.ts";
import { AppData } from "../appdata/index.ts";
import { createBazaarStores } from "../bazaar/stores.ts";
import { createLocalStores } from "../bazaar/local.ts";
import { migrateBazaar } from "../db/lifecycle/migrate.ts";
import { getMockDbFactory } from "../db/factory/mock.ts";
import { collectionNames, getDbName } from "../db/names.ts";
import { unwrap } from "../types/result.ts";
import { hashSecret } from "../utils/secret-hash.ts";
import { ErrorTypes } from "../errors/api.ts";
import {
  dataElsewhereMessage,
  linksElsewhereMessage,
  nodeEventMessage,
  nodeLink,
  notPlacedMessage,
  tokensOnlyMessage,
  type NodeLink,
  type OwnerSizes,
} from "../node/node.ts";
import {
  callNotAllowedMessage,
  invalidCallMessage,
  sendCall,
} from "../node/calls.ts";
import { getDbCases } from "./helpers/db-cases.ts";
import { useTestContextOnce } from "./helpers/context.ts";
import { seedUserWithTeam } from "./helpers/seed.ts";
import { loginToken } from "./helpers/login.ts";
import { challenge, codeVerifier } from "./helpers/pkce.ts";
import { memoryBlobStore } from "./helpers/memory-blob-store.ts";

const owner = "dn-owner";
const friend = "dn-friend";
const stranger = "dn-stranger";
const team = "dn-team";
const appId = "dn-app";
const redirectUri = "http://localhost:3000/callback";

const listen = (s: http.Server) =>
  new Promise<string>((resolve) =>
    s.listen(0, () =>
      resolve(`http://localhost:${(s.address() as AddressInfo).port}`),
    ),
  );

for (const { factory, name } of getDbCases()) {
  describe(`Data node - ${name}`, () => {
    const ctx = useTestContextOnce({ factory });
    const urls = { main: "", node: "" };
    const servers: http.Server[] = [];
    const sockets: Socket[] = [];
    const sizes: { node: string; owners: OwnerSizes[] }[] = [];
    let nodeKey: ServerKey;
    let link: NodeLink;
    let nodeData: AppData;
    let sessions = 0;

    /** A login of the app for `userId`: its token */
    const appToken = async (userId: string) => {
      const token = `dn-login-${++sessions}`;
      unwrap(
        await ctx().stores.sessions.insert({
          userId,
          appId,
          accessTokenHash: hashSecret(token),
          accessTokenExpiresAt: new Date(Date.now() + 86_400_000),
          created: new Date(),
        }),
      );
      return token;
    };

    beforeAll(async () => {
      const { db, serverConfig, stores } = ctx();
      await seedUserWithTeam(db, owner);
      await seedUserWithTeam(db, friend);
      await seedUserWithTeam(db, stranger);
      unwrap(
        await db.insertOne(collectionNames.teams, {
          id: team,
          name: "Node team",
          ownerType: "user",
          ownerId: owner,
          primary: false,
          admins: [owner],
          members: [friend],
          requests: [],
          invites: [],
        }),
      );
      unwrap(
        await db.insertOne(collectionNames.apps, {
          id: appId,
          ownerId: owner,
          name: "Node app",
          redirectUris: [redirectUri],
          url: "http://localhost:3000",
        }),
      );
      void stores;

      // Main: the owner and the team are on the node
      const main = server({
        ...serverConfig,
        frontendDir: "./",
        publicUrl: () => urls.main,
        getDataLocation: async ({ ownerId }) =>
          ownerId === owner || ownerId === team ? urls.node : undefined,
        onNodeSizes: (node, owners) => {
          sizes.push({ node, owners });
        },
      } as ServerConfig);
      servers.push(main);
      urls.main = await listen(main);

      // The node: DBs of its own
      const nodeFactory = getMockDbFactory();
      const bazaar = await nodeFactory.openTable("bazaar");
      unwrap(await migrateBazaar(bazaar));
      nodeKey = unwrap(serverKey());
      link = nodeLink({
        main: urls.main,
        self: () => urls.node,
        key: nodeKey,
      });
      const nodeStores = createBazaarStores(
        createLocalStores(bazaar),
        () => nodeData,
        link.route,
      );
      nodeData = new AppData(nodeFactory, nodeStores);
      const node = server({
        ...serverConfig,
        stores: nodeStores,
        appData: nodeData,
        auditLog: undefined,
        auditLogger: undefined,
        apiUsage: undefined,
        bytesServed: undefined,
        frontendDir: "./",
        publicUrl: () => urls.node,
        serverKey: nodeKey,
        blobStore: memoryBlobStore(new Map()),
        issuerKeys: undefined,
        trustsIssuer: undefined,
        getDataLocation: async () => undefined,
        node: link,
      } as ServerConfig);
      servers.push(node);
      urls.node = await listen(node);
    });

    afterAll(() => {
      for (const s of sockets) s.close();
      for (const s of servers) s.close();
    });

    /** A server token from main for the node */
    const nodeToken = async (subject: string) => {
      const res = await request(urls.main).post("/api/v1/oauth2/token").send({
        grant_type: tokenExchangeGrant,
        subject_token_type: accessTokenType,
        subject_token: subject,
        audience: urls.node,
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

    const connected = async (at: string, token: string) => {
      const socket = await connect(at, token);
      if (typeof socket === "string") throw new Error(socket);
      return socket;
    };

    const call = (socket: Socket, event: string, payload: unknown) =>
      new Promise<Record<string, unknown>>((resolve) =>
        socket.emit(event, payload, resolve),
      );

    const errorOf = (answer: Record<string, unknown>) =>
      answer.error as { type: number; message: string } | undefined;

    it("names the node in the login's token answer", async () => {
      const code = async (userId: string) => {
        const res = await request(urls.main)
          .post("/api/v1/oauth2/authorize")
          .set(
            "Authorization",
            `Bearer ${await loginToken(ctx().stores, userId)}`,
          )
          .send({
            client_id: appId,
            redirect_uri: redirectUri,
            response_type: "code",
            state: "s",
            ...challenge,
          });
        expect(res.status).toBe(200);
        return res.body.data.authorizationCode as string;
      };
      const token = async (userId: string) =>
        request(urls.main)
          .post("/api/v1/oauth2/token")
          .type("form")
          .send({
            grant_type: "authorization_code",
            code: await code(userId),
            client_id: appId,
            redirect_uri: redirectUri,
            code_verifier: codeVerifier,
          });
      const placed = await token(owner);
      expect(placed.status).toBe(200);
      expect(placed.body).toMatchObject({
        api_uri: urls.main,
        data_uri: urls.node,
      });
      const other = await token(stranger);
      expect(other.status).toBe(200);
      expect(other.body.data_uri).toBeUndefined();
    });

    it("keeps a placed user's own data on the node", async () => {
      const socket = await connected(
        urls.node,
        await nodeToken(await appToken(owner)),
      );
      expect(
        errorOf(
          await call(socket, "v1:collections:create", {
            collectionName: "notes",
          }),
        ),
      ).toBeUndefined();
      expect(
        errorOf(
          await call(socket, "v1:collection:insertOne", {
            collectionName: "notes",
            doc: { id: "n1", text: "on the node" },
          }),
        ),
      ).toBeUndefined();
      const read = await call(socket, "v1:collection:getAll", {
        collectionName: "notes",
      });
      expect(read.data).toEqual([{ id: "n1", text: "on the node" }]);
      // Files too, by REST with the same token
      const token = await nodeToken(await appToken(owner));
      const uploaded = await request(urls.node)
        .post("/sdk-api/v1/files")
        .set("Authorization", `Bearer ${token}`)
        .attach("file", Buffer.from("hello node"), "hello.txt");
      expect(uploaded.status).toBe(201);
      const fileId = uploaded.body.data.id as string;
      const downloaded = await request(urls.node)
        .get(`/sdk-api/v1/files/${fileId}`)
        .set("Authorization", `Bearer ${token}`)
        .buffer(true)
        .parse((res, done) => {
          const chunks: Buffer[] = [];
          res.on("data", (c: Buffer) => chunks.push(c));
          res.on("end", () => done(null, Buffer.concat(chunks)));
        });
      expect([downloaded.status, String(downloaded.body)]).toEqual([
        200,
        "hello node",
      ]);
      // On the node, not on main
      const dbName = getDbName(owner, appId);
      expect(await nodeData.exists(dbName)).toBe(true);
      expect(await ctx().appData.exists(dbName)).toBe(false);
    });

    it("main sends a placed user's own data calls to the node, and opens no DB of theirs", async () => {
      const socket = await connected(urls.main, await appToken(owner));
      const own = await call(socket, "v1:createContext", { ownerId: owner });
      expect(own).toMatchObject({ uri: urls.node });
      for (const [event, payload] of [
        ["v1:collection:getAll", { collectionName: "notes" }],
        ["v1:collections:list", {}],
        ["v1:files:list", {}],
        ["v1:collection:getAll", { collectionName: "notes", ownerId: owner }],
      ] as const) {
        expect(errorOf(await call(socket, event, payload))).toEqual({
          type: ErrorTypes.NoPermission,
          message: dataElsewhereMessage,
        });
      }
      // Nor a link to it: activated, it would grant on main's copy
      expect(
        errorOf(
          await call(socket, "v1:links:create", {
            permission: { collectionName: "notes", types: ["read"] },
          }),
        ),
      ).toEqual({
        type: ErrorTypes.NoPermission,
        message: linksElsewhereMessage,
      });
      expect(await ctx().appData.exists(getDbName(owner, appId))).toBe(false);
      // The rest stays on main
      expect(
        errorOf(await call(socket, "v1:notifications:list", {})),
      ).toBeUndefined();
    });

    it("main still serves the own data of users it keeps", async () => {
      const socket = await connected(urls.main, await appToken(stranger));
      expect(
        errorOf(await call(socket, "v1:collections:list", {})),
      ).toBeUndefined();
    });

    it("the node takes no login tokens", async () => {
      expect(await connect(urls.node, await appToken(owner))).toBe(
        tokensOnlyMessage,
      );
      const res = await request(urls.node)
        .get("/sdk-api/v1/files/any")
        .set("Authorization", `Bearer ${await appToken(owner)}`);
      expect([res.status, res.body.message]).toEqual([401, tokensOnlyMessage]);
    });

    it("the node takes only tokens its main server issued", async () => {
      // Its own: it issues none it would take
      const own = await request(urls.node)
        .post("/api/v1/oauth2/token")
        .send({
          grant_type: tokenExchangeGrant,
          subject_token_type: accessTokenType,
          subject_token: await appToken(owner),
          audience: urls.node,
        });
      if (own.status === 200) {
        expect(await connect(urls.node, own.body.access_token)).toBe(
          untrustedIssuerMessage,
        );
      }
    });

    it("the node serves only the context API", async () => {
      const socket = await connected(
        urls.node,
        await nodeToken(await appToken(owner)),
      );
      for (const event of [
        "v1:notifications:list",
        "v1:links:list",
        "v1:granted_permissions:list",
      ]) {
        expect(errorOf(await call(socket, event, {}))).toEqual({
          type: ErrorTypes.BadRequest,
          message: nodeEventMessage(event),
        });
      }
      // Nor the REST API of accounts
      const token = await nodeToken(await appToken(owner));
      for (const path of ["/api/v1/users", "/api/v1/oauth2/app/x"]) {
        const res = await request(urls.node)
          .get(path)
          .set("Authorization", `Bearer ${token}`);
        expect(res.status).toBe(404);
      }
    });

    it("the node refuses owners not placed on it", async () => {
      const socket = await connected(
        urls.node,
        await nodeToken(await appToken(stranger)),
      );
      expect(errorOf(await call(socket, "v1:collections:list", {}))).toEqual({
        type: ErrorTypes.DatabaseDoesNotExist,
        message: notPlacedMessage,
      });
      expect(await nodeData.exists(getDbName(stranger, appId))).toBe(false);
    });

    it("a team's DB on the node: its admin writes, a member reads by a grant, a stranger doesn't", async () => {
      const admin = await connected(
        urls.node,
        await nodeToken(await appToken(owner)),
      );
      expect(
        await call(admin, "v1:createContext", { ownerId: team }),
      ).toMatchObject({ message: "Context initialized" });
      for (const [event, payload] of [
        ["v1:collections:create", { collectionName: "tasks" }],
        // Membership alone grants nothing in a team's DB
        [
          "v1:permissions:create",
          {
            permission: {
              collectionName: "tasks",
              granteeType: GranteeType.TEAM,
              granteeId: team,
              types: ["read", "insert"],
            },
          },
        ],
        [
          "v1:collection:insertOne",
          { collectionName: "tasks", doc: { id: "t1" } },
        ],
      ] as const) {
        expect(
          errorOf(await call(admin, event, { ...payload, ownerId: team })),
        ).toBeUndefined();
      }
      expect(await nodeData.exists(getDbName(team, appId))).toBe(true);
      expect(await ctx().appData.exists(getDbName(team, appId))).toBe(false);

      // Main told the node the friend is a member
      const member = await connected(
        urls.node,
        await nodeToken(await appToken(friend)),
      );
      const read = await call(member, "v1:collection:getAll", {
        collectionName: "tasks",
        ownerId: team,
      });
      expect(read.data).toEqual([{ id: "t1" }]);

      const outsider = await connected(
        urls.node,
        await nodeToken(await appToken(stranger)),
      );
      const refused = await call(outsider, "v1:collection:getAll", {
        collectionName: "tasks",
        ownerId: team,
      });
      expect(refused.data ?? []).toEqual([]);
    });

    it("a grant on the node is indexed on main for the grantee, and taken out with it", async () => {
      const socket = await connected(
        urls.node,
        await nodeToken(await appToken(owner)),
      );
      const created = await call(socket, "v1:permissions:create", {
        permission: {
          collectionName: "notes",
          granteeType: GranteeType.USER,
          granteeId: friend,
          types: ["read"],
        },
        notification: { message: "Notes for you" },
      });
      expect(errorOf(created)).toBeUndefined();
      const permissionId = created.id as string;
      const grants = unwrap(await ctx().stores.grantedPermissions.of(friend));
      expect(grants).toEqual([
        expect.objectContaining({ ownerId: owner, appId, permissionId }),
      ]);

      const told = unwrap(await ctx().stores.notifications.of(friend));
      expect(told.map((n) => n.message)).toContain("Notes for you");

      // The grantee's list on main has the permission, read from the node
      const grantee = await connected(urls.main, await appToken(friend));
      const listed = await call(grantee, "v1:granted_permissions:list", {});
      expect(listed.data).toEqual([
        expect.objectContaining({
          ownerId: owner,
          permission: expect.objectContaining({
            id: permissionId,
            collectionName: "notes",
          }),
        }),
      ]);
      // And reads the notes on the node with it
      const onNode = await connected(
        urls.node,
        await nodeToken(await appToken(friend)),
      );
      const read = await call(onNode, "v1:collection:getAll", {
        collectionName: "notes",
        ownerId: owner,
      });
      expect(read.data).toEqual([{ id: "n1", text: "on the node" }]);

      // A grantee main doesn't know: refused, and not kept on the node
      const ghost = await call(socket, "v1:permissions:create", {
        permission: {
          collectionName: "notes",
          granteeType: GranteeType.USER,
          granteeId: "dn-nobody",
          types: ["read"],
        },
      });
      expect(errorOf(ghost)?.type).toBe(ErrorTypes.TeamDoesNotExist);
      const kept = await call(socket, "v1:permissions:list", {
        query: { granteeId: "dn-nobody" },
      });
      expect(kept.data).toEqual([]);

      // Taken back: out of the index too
      expect(
        errorOf(await call(socket, "v1:permissions:delete", { permissionId })),
      ).toBeUndefined();
      expect(unwrap(await ctx().stores.grantedPermissions.of(friend))).toEqual(
        [],
      );
    });

    it("the node reports what its owners' data takes", async () => {
      unwrap(await link.reportSizes(nodeData));
      const report = sizes.at(-1)!;
      expect(report.node).toBe(urls.node);
      expect(report.owners.map((o) => o.ownerId).sort()).toEqual(
        [owner, team].sort(),
      );
    });

    it("main answers only calls about owners placed on the caller", async () => {
      // An owner the node doesn't hold
      const notHeld = await sendCall(nodeKey, urls.node, urls.main, "owner", {
        ownerId: stranger,
      });
      expect(notHeld).toMatchObject({
        success: false,
        error: { status: 403, message: callNotAllowedMessage },
      });
      // Signed by another key in the node's name, with its key's ID
      const imposter = unwrap(serverKey());
      const forged = await sendCall(
        { ...imposter, kid: nodeKey.kid },
        urls.node,
        urls.main,
        "owner",
        { ownerId: owner },
      );
      expect(forged).toMatchObject({
        success: false,
        error: { status: 401, message: invalidCallMessage },
      });
      // A server that holds nothing: refused before its keys are asked for
      // (none could be had there: that would be a 503)
      const elsewhere = await sendCall(
        imposter,
        "http://localhost:1",
        urls.main,
        "owner",
        { ownerId: owner },
      );
      expect(elsewhere).toMatchObject({
        success: false,
        error: { status: 403, message: callNotAllowedMessage },
      });
      // A user's access only with their token for the caller
      const forMain = await request(urls.main)
        .post("/api/v1/oauth2/token")
        .send({
          grant_type: tokenExchangeGrant,
          subject_token_type: accessTokenType,
          subject_token: await appToken(friend),
          audience: urls.main,
        });
      const forOther = await sendCall(nodeKey, urls.node, urls.main, "access", {
        token: forMain.body.access_token,
        ownerId: owner,
      });
      expect(forOther).toMatchObject({
        success: false,
        error: { status: 403, message: callNotAllowedMessage },
      });
      // Any app user can have a token for a server of their choosing: that
      // server holds no owner, so main asks for none of its keys
      const forAny = await request(urls.main)
        .post("/api/v1/oauth2/token")
        .send({
          grant_type: tokenExchangeGrant,
          subject_token_type: accessTokenType,
          subject_token: await appToken(friend),
          audience: "http://localhost:1",
        });
      expect(forAny.status).toBe(200);
      const anyServer = await sendCall(
        imposter,
        "http://localhost:1",
        urls.main,
        "access",
        { token: forAny.body.access_token, ownerId: owner },
      );
      expect(anyServer).toMatchObject({
        success: false,
        error: { status: 403, message: callNotAllowedMessage },
      });
      // Nor does the node learn a user's teams for an owner it doesn't hold
      const notPlaced = await sendCall(
        nodeKey,
        urls.node,
        urls.main,
        "access",
        {
          token: await nodeToken(await appToken(friend)),
          ownerId: stranger,
        },
      );
      expect(notPlaced).toMatchObject({
        success: false,
        error: { status: 403, message: callNotAllowedMessage },
      });
      const sized = await sendCall(nodeKey, urls.node, urls.main, "sizes", {
        owners: [{ ownerId: stranger, db: 1, files: 1 }],
      });
      expect(sized).toMatchObject({
        success: false,
        error: { status: 403, message: callNotAllowedMessage },
      });
      // The node takes calls from its main server only
      const toNode = await sendCall(
        nodeKey,
        urls.node,
        urls.node,
        "permission",
        {
          ownerId: owner,
          appId,
          permissionId: "x",
        },
      );
      expect(toNode).toMatchObject({
        success: false,
        error: { status: 403, message: callNotAllowedMessage },
      });
    });
  });
}

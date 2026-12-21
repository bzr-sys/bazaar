import request from "supertest";

import { loginToken } from "./helpers/login.ts";
import { server } from "../server.ts";
import { collectionNames, getDbName } from "../db/names.ts";
import { unwrap } from "../types/result.ts";
import { getDbCases } from "./helpers/db-cases.ts";
import { useTestContextOnce, createAppDB } from "./helpers/context.ts";
import type { ServerConfig } from "../types/config.ts";
import type http from "http";
import { bazaarDb } from "./helpers/bazaar-db.ts";
import { hashSecret } from "../utils/secret-hash.ts";

for (const { factory, name } of getDbCases()) {
  describe(name, () => {
    describe("list responses omit credentials", () => {
      const ctx = useTestContextOnce({ factory });

      const userId = "list-secrets-user";
      const otherUserId = "list-secrets-other";
      const appId = "list-secrets-app";

      let httpServer: http.Server;

      beforeAll(async () => {
        const { dbs, serverConfig } = ctx();
        const sc = serverConfig as Record<string, unknown>;
        sc.frontendDir = "./";
        httpServer = server(serverConfig as unknown as ServerConfig);

        unwrap(
          await bazaarDb(dbs).insertOne(collectionNames.users, {
            id: userId,
            email: "lister@bazaar.test",
            handle: "lister",
            name: "Lister",
          }),
        );
        unwrap(
          await bazaarDb(dbs).insertOne(collectionNames.apps, {
            id: appId,
            ownerId: userId,
            name: "Listed App",
            url: "http://localhost:8080",
            redirectUris: ["http://localhost:8080"],
          }),
        );
        unwrap(
          await bazaarDb(dbs).insertOne(collectionNames.sessions, {
            id: "sess-1",
            appId,
            userId,
            accessTokenHash: hashSecret("session-access-token"),
            refreshTokenHash: hashSecret("session-refresh-token"),
            scope: "read",
            userIp: "203.0.113.8",
          }),
        );
        unwrap(
          await bazaarDb(dbs).insertOne(collectionNames.sessions, {
            id: "sess-other",
            appId,
            userId: otherUserId,
            accessTokenHash: hashSecret("other-access-token"),
            refreshTokenHash: hashSecret("other-refresh-token"),
          }),
        );
        await createAppDB(dbs, getDbName(userId, appId), userId);
        unwrap(
          await bazaarDb(dbs).insertOne(collectionNames.app_authorizations, {
            id: "auth-1",
            appId,
            userId,
            authorizationCode: "auth-code-value",
            codeChallenge: "challenge-value",
            codeChallengeMethod: "S256",
          }),
        );
      });

      afterAll(() => {
        httpServer.close();
      });

      it("omits session tokens", async () => {
        const { serverConfig } = ctx();
        const res = await request(httpServer)
          .get("/api/v1/sessions")
          .set(
            "Authorization",
            `Bearer ${await loginToken(serverConfig.stores, userId)}`,
          );

        expect(res.status).toBe(200);
        // The app's login, and this dashboard login
        expect(res.body).toHaveLength(2);
        const [app, dashboard] = [...res.body].sort((a, b) =>
          b.appId.localeCompare(a.appId),
        );
        expect(dashboard).toMatchObject({ appId: "", current: true });
        expect(app).toMatchObject({
          id: "sess-1",
          appId,
          userId,
          scope: "read",
          userIp: "203.0.113.8",
          appUrl: "http://localhost:8080",
        });
        for (const login of res.body) {
          expect(login.accessTokenHash).toBeUndefined();
          expect(login.refreshTokenHash).toBeUndefined();
        }
        const body = JSON.stringify(res.body);
        expect(body).not.toContain(hashSecret("session-access-token"));
        expect(body).not.toContain(hashSecret("session-refresh-token"));
        expect(body).not.toContain(hashSecret("other-access-token"));
      });

      it("omits authorization code and PKCE fields", async () => {
        const { serverConfig } = ctx();
        const res = await request(httpServer)
          .get("/api/v1/app_authorizations")
          .set(
            "Authorization",
            `Bearer ${await loginToken(serverConfig.stores, userId)}`,
          );

        expect(res.status).toBe(200);
        expect(res.body).toHaveLength(1);
        expect(res.body[0]).toMatchObject({
          id: "auth-1",
          appId,
          userId,
          appName: "Listed App",
          appUrl: "http://localhost:8080",
        });
        expect(res.body[0].authorizationCode).toBeUndefined();
        expect(res.body[0].codeChallenge).toBeUndefined();
        expect(res.body[0].codeChallengeMethod).toBeUndefined();
        expect(JSON.stringify(res.body)).not.toContain("auth-code-value");
        expect(JSON.stringify(res.body)).not.toContain("challenge-value");
      });

      it("includes the app url on databases the user owns", async () => {
        const { serverConfig } = ctx();
        const res = await request(httpServer)
          .get("/api/v1/databases")
          .set(
            "Authorization",
            `Bearer ${await loginToken(serverConfig.stores, userId)}`,
          );

        expect(res.status).toBe(200);
        expect(res.body).toEqual([
          expect.objectContaining({
            appId,
            appName: "Listed App",
            appUrl: "http://localhost:8080",
            name: getDbName(userId, appId),
          }),
        ]);
      });
    });
  });
}

import request from "supertest";

import { loginToken } from "./helpers/login.ts";
import { server } from "../server.ts";
import { collectionNames } from "../db/names.ts";
import { unwrap } from "../types/result.ts";
import { getDbCases } from "./helpers/db-cases.ts";
import { openTestDbs, type TestDbs } from "./helpers/context.ts";
import { migrateBazaar } from "../db/lifecycle/migrate.ts";
import { mockWatchdog } from "../utils/watchdog.ts";
import { mockEmail } from "../email/mock.ts";
import { envType } from "../utils/names.ts";
import { jwtPublicKey, jwtPrivateKey } from "./helpers/test-keys.ts";
import type { ServerConfig } from "../types/config.ts";
import type { EnvType } from "../utils/names.ts";
import type http from "http";
import { bazaarDb } from "./helpers/bazaar-db.ts";
import { challenge } from "./helpers/pkce.ts";

for (const { factory, name } of getDbCases()) {
  describe(name, () => {
    const clientIp = "203.0.113.9";

    async function boot(env: EnvType) {
      const dbs = await openTestDbs(factory, factory);
      await migrateBazaar(dbs.bazaar);
      const serverConfig = {
        env,
        stores: dbs.stores,
        appData: dbs.appData,
        watchdog: mockWatchdog(),
        email: mockEmail,
        jwtPublicKey,
        jwtPrivateKey,
        frontendDir: "./",
        getDataLocation: async () => undefined,
      } as unknown as ServerConfig;
      return { dbs, httpServer: server(serverConfig) };
    }

    async function authorize(
      httpServer: http.Server,
      stores: ServerConfig["stores"],
      userId: string,
      appId: string,
    ) {
      return request(httpServer)
        .post("/api/v1/oauth2/authorize")
        .set("Authorization", `Bearer ${await loginToken(stores, userId)}`)
        .set("X-Forwarded-For", clientIp)
        .send({
          client_id: appId,
          redirect_uri: "http://localhost:3000/callback",
          response_type: "code",
          state: "state-1",
          ...challenge,
        });
    }

    describe("trust proxy", () => {
      const servers: http.Server[] = [];
      const opened: TestDbs[] = [];

      afterAll(async () => {
        for (const httpServer of servers) httpServer.close();
        for (const dbs of opened) await dbs.reset();
      });

      async function userIpAfterAuthorize(env: EnvType, userId: string) {
        const { dbs, httpServer } = await boot(env);
        servers.push(httpServer);
        opened.push(dbs);
        const appId = `${userId}-app`;
        unwrap(
          await bazaarDb(dbs).insertOne(collectionNames.users, {
            id: userId,
            email: `${userId}@example.com`,
            // Authorize refuses a user who has not finished onboarding.
            handle: userId.replace(/[^a-zA-Z0-9]/g, ""),
            name: "Proxy User",
          }),
        );
        unwrap(
          await bazaarDb(dbs).insertOne(collectionNames.apps, {
            id: appId,
            ownerId: userId,
            name: "Proxy App",
            url: "http://localhost:3000",
            redirectUris: ["http://localhost:3000/callback"],
          }),
        );

        const res = await authorize(httpServer, dbs.stores, userId, appId);
        expect(res.status).toBe(200);
        expect(res.body.error).toBeUndefined();

        const auths = unwrap(
          await bazaarDb(dbs).getAll(collectionNames.app_authorizations, {
            filter: { userId },
          }),
        );
        expect(auths).toHaveLength(1);
        return auths[0]?.userIp;
      }

      it("uses the forwarded client address in production", async () => {
        expect(
          await userIpAfterAuthorize(envType.prod, "proxy-prod-user"),
        ).toBe(clientIp);
      });

      it("ignores X-Forwarded-For outside production", async () => {
        const ip = await userIpAfterAuthorize(envType.test, "proxy-test-user");
        expect(ip === clientIp).toBe(false);
      });
    });
  });
}

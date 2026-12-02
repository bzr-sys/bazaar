import request from "supertest";

import { genAuthToken } from "../controllers/login.ts";
import { server } from "../server.ts";
import { collectionNames, getDbName } from "../db/names.ts";
import { unwrap } from "../types/result.ts";
import { getDbCases } from "./helpers/db-cases.ts";
import { useTestContextOnce, createAppDB } from "./helpers/context.ts";
import type { ServerConfig } from "../types/config.ts";
import type http from "http";
import { bazaarDb } from "./helpers/bazaar-db.ts";

for (const { factory, name } of getDbCases()) {
  describe(name, () => {
    describe("apps a user signed in to", () => {
      const ctx = useTestContextOnce({ factory });

      const userId = "user-apps-user";
      const otherUserId = "user-apps-other";
      const iconUrl = "https://bzr.test/api/v1/listings/user-apps-icon/abc";

      let httpServer: http.Server;

      function app(id: string, listing?: Record<string, unknown>) {
        return bazaarDb(ctx().dbs).insertOne(collectionNames.apps, {
          id,
          ownerId: otherUserId,
          name: id,
          url: `https://${id}.test`,
          redirectUris: [],
          ...(listing ? { listing } : {}),
        });
      }

      function auth(appId: string) {
        return bazaarDb(ctx().dbs).insertOne(
          collectionNames.app_authorizations,
          { id: `auth-${appId}`, appId, userId, scope: "read" },
        );
      }

      function usage(
        user: string,
        appId: string,
        month: string,
        lastAt?: string,
      ) {
        return bazaarDb(ctx().dbs).insertOne(collectionNames.api_usage, {
          id: `${user}_${month}_${appId}_`,
          userId: user,
          month,
          appId,
          count: 1,
          ...(lastAt != null ? { lastAt } : {}),
        });
      }

      beforeAll(async () => {
        const { dbs, serverConfig } = ctx();
        const sc = serverConfig as Record<string, unknown>;
        sc.frontendDir = "./";
        httpServer = server(serverConfig as unknown as ServerConfig);

        unwrap(
          await bazaarDb(dbs).insertOne(collectionNames.users, {
            id: userId,
            email: "apps@bazaar.test",
            handle: "appsuser",
            name: "Apps User",
          }),
        );
        // Icon set, not listed: shown to whoever signed in anyway
        unwrap(await app("user-apps-icon", { listed: false, iconUrl }));
        unwrap(await app("user-apps-old"));
        unwrap(await app("user-apps-unused"));
        for (const id of [
          "user-apps-icon",
          "user-apps-old",
          "user-apps-unused",
        ])
          unwrap(await auth(id));

        unwrap(await usage(userId, "user-apps-icon", "2026-10"));
        unwrap(
          await usage(
            userId,
            "user-apps-icon",
            "2026-11",
            "2026-11-12T10:00:00.000Z",
          ),
        );
        // From before lastAt: counts from the start of its month
        unwrap(await usage(userId, "user-apps-old", "2026-09"));
        // Someone else's use doesn't count
        unwrap(
          await usage(
            otherUserId,
            "user-apps-unused",
            "2026-11",
            "2026-11-13T10:00:00.000Z",
          ),
        );
        await createAppDB(dbs, getDbName(userId, "user-apps-icon"), userId);
      });

      afterAll(() => {
        httpServer.close();
      });

      function get(path: string) {
        return request(httpServer)
          .get(`/api/v1/${path}`)
          .set(
            "Authorization",
            `Bearer ${genAuthToken(userId, ctx().serverConfig.jwtPrivateKey)}`,
          );
      }

      it("lists each authorization with the app's icon and the user's latest call", async () => {
        const res = await get("app_authorizations");

        expect(res.status).toBe(200);
        const byApp = Object.fromEntries(
          (res.body as Record<string, unknown>[]).map((a) => [a.appId, a]),
        );
        expect(byApp["user-apps-icon"]).toMatchObject({
          appIconUrl: iconUrl,
          lastUsedAt: "2026-11-12T10:00:00.000Z",
        });
        expect(byApp["user-apps-old"]).toMatchObject({
          lastUsedAt: "2026-09-01T00:00:00.000Z",
        });
        expect(byApp["user-apps-old"]!.appIconUrl).toBeUndefined();
        expect(byApp["user-apps-unused"]!.lastUsedAt).toBeUndefined();
      });

      it("includes the app's icon on databases", async () => {
        const res = await get("databases");

        expect(res.status).toBe(200);
        expect(res.body).toEqual([
          expect.objectContaining({
            appId: "user-apps-icon",
            appIconUrl: iconUrl,
          }),
        ]);
      });
    });
  });
}

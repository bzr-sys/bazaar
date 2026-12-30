import request from "supertest";

import { loginToken } from "./helpers/login.ts";
import { server } from "../server.ts";
import { collectionNames, getDbName } from "../db/names.ts";
import { seedAppDB } from "./helpers/seed.ts";
import { unwrap } from "../types/result.ts";
import { getDbCases } from "./helpers/db-cases.ts";
import { useTestContextOnce } from "./helpers/context.ts";
import type { ServerConfig } from "../types/config.ts";
import type http from "http";
import { bazaarDb } from "./helpers/bazaar-db.ts";

for (const { factory, name } of getDbCases()) {
  describe(name, () => {
    describe("/api/v1/apps", () => {
      const ctx = useTestContextOnce({ factory });

      const appsUrl = "/api/v1/apps";

      // 'me' refers to the logged in user
      const me = {
        userId: "fc8ebcd5-5751-4bd0-9266-2ae5bfdb0587",
        email: "me@email.com",
        appId: "my-app-id",
        appName: "My App",
        appUrl: "http://localhost:8080",
        redirectUris: ["http://localhost:8080", "https://myapp.com"],
      };

      const notMe = {
        userId: "d41e0efe-3455-4df2-9a57-5075ce843f78",
        appId: "not-my-app-id",
        appName: "Not My App",
      };

      const nonExistentAppId = "non-existent-app-id";
      const invalidRedirectUris = "";
      const notHttpUrls = [
        "javascript:alert(1)",
        "JavaScript:alert(1)//",
        "javascript://new-app.com/%0aalert(1)",
        " javascript:alert(1)",
        "java\tscript:alert(1)",
        "data:text/html,<script>alert(1)</script>",
        "vbscript:x",
        "file:///etc/passwd",
        "myapp://callback",
        "new-app.com",
        "/relative",
        "https:new-app.com",
        "http://",
        "http:///new-app.com",
      ];
      const invalidAppName = {};

      let serverWithConfig: http.Server;

      beforeAll(async () => {
        const { dbs, serverConfig } = ctx();
        const sc = serverConfig as Record<string, unknown>;
        sc.frontendDir = "./";
        serverWithConfig = server(serverConfig as unknown as ServerConfig);

        // Populate database
        unwrap(
          await bazaarDb(dbs).insertOne(collectionNames.users, {
            id: me.userId,
            email: "me@bazaar.test",
            // The JWT middleware refuses a user who has not finished onboarding.
            handle: "me",
            name: "Me",
          }),
        );
        unwrap(
          await bazaarDb(dbs).insertOne(collectionNames.apps, {
            id: me.appId,
            ownerId: me.userId,
            name: me.appName,
            url: me.appUrl,
            redirectUris: me.redirectUris,
          }),
        );
        unwrap(
          await bazaarDb(dbs).insertOne(collectionNames.apps, {
            id: notMe.appId,
            ownerId: notMe.userId,
            name: notMe.appName,
            url: "http://localhost:8081",
            // redirectUris: notMe.redirectUris,
          }),
        );
        return;
      });

      afterAll(async () => {
        // Because somethings `serverWithConfig` is unexplainably `undefined`
        if (serverWithConfig != null) serverWithConfig.close();
      });

      describe("GET /", () => {
        const exec = async (token) => {
          return await request(serverWithConfig)
            .get(appsUrl)
            .set("Authorization", `Bearer ${token}`);
        };

        it("should return 401 if user is not logged in", async () => {
          const res = await exec("");
          expect(res.status).toBe(401);
        });

        it("should return all apps belonging to the logged in user", async () => {
          const { serverConfig } = ctx();
          const res = await exec(
            await loginToken(serverConfig.stores, me.userId),
          );
          expect(res.status).toBe(200);
          expect(res.body.length).toBe(1);
          expect(res.body[0].id).toBe(me.appId);
        });
      });

      describe("POST /", () => {
        const exec = async (token, body) => {
          return await request(serverWithConfig)
            .post(appsUrl)
            .set("Authorization", `Bearer ${token}`)
            .send(body);
        };

        it("should return 401 if user is not logged in", async () => {
          const res = await exec("", {
            name: "New App Name",
            url: "http://new-app.com",
            redirectUris: ["https://new-app.com"],
          });

          expect(res.status).toBe(401);
        });

        it("should return 400 if `app name` is invalid", async () => {
          const { serverConfig } = ctx();
          const res = await exec(
            await loginToken(serverConfig.stores, me.userId),
            {
              name: invalidAppName,
              url: "http://new-app.com",
              redirectUris: ["https://new-app.com"],
            },
          );

          expect(res.status).toBe(400);
        });

        it("should return 400 if `redirect URIs` is invalid", async () => {
          const { serverConfig } = ctx();
          const res = await exec(
            await loginToken(serverConfig.stores, me.userId),
            {
              name: "New App Name",
              url: "http://new-app.com",
              redirectUris: invalidRedirectUris,
            },
          );

          expect(res.status).toBe(400);
        });

        it.each(notHttpUrls)("refuses %j as url", async (url) => {
          const { serverConfig } = ctx();
          const res = await exec(
            await loginToken(serverConfig.stores, me.userId),
            { name: "Evil", url, redirectUris: ["https://new-app.com"] },
          );

          expect(res.status).toBe(400);
          expect(res.body.message).toMatch(/"url" /);
        });

        it.each(notHttpUrls)("refuses %j as redirect URI", async (uri) => {
          const { serverConfig } = ctx();
          const res = await exec(
            await loginToken(serverConfig.stores, me.userId),
            { name: "Evil", url: "http://new-app.com", redirectUris: [uri] },
          );

          expect(res.status).toBe(400);
          expect(res.body.message).toMatch(/"redirectUris\[0\]" /);
        });

        it.each([
          "http://new-app.com/cb",
          "http://192.168.1.5:5173/",
          "http://localhost.evil.com/",
        ])("refuses %j as redirect URI: codes over TLS only", async (uri) => {
          const { serverConfig } = ctx();
          const res = await exec(
            await loginToken(serverConfig.stores, me.userId),
            { name: "Plain", url: "http://new-app.com", redirectUris: [uri] },
          );

          expect(res.status).toBe(400);
          expect(res.body).toEqual({
            message: '"redirectUris[0]" must use https, or http on localhost. ',
          });
        });

        it.each([
          "https://new-app.com/a?b=c#d",
          "http://localhost:3000/",
          "http://127.0.0.1:5173/cb",
          "http://[::1]:5173/",
          "http://dana.localhost:5173/",
        ])("accepts %j", async (url) => {
          const { serverConfig } = ctx();
          const res = await exec(
            await loginToken(serverConfig.stores, me.userId),
            { name: "Fine", url, redirectUris: [url] },
          );

          expect(res.status).toBe(201);
        });

        it("should create an app belonging to the user", async () => {
          const { dbs, serverConfig } = ctx();
          const body = {
            name: "New App Name",
            url: "http://new-app.com",
            redirectUris: ["https://new-app.com"],
          };
          const res = await exec(
            await loginToken(serverConfig.stores, me.userId),
            body,
          );

          // Get app and confirm it was created
          const app = unwrap(
            await bazaarDb(dbs).getOne(collectionNames.apps, res.body.id),
          );

          expect(app.ownerId).toBe(me.userId);
          expect(app.name).toBe(body.name);
          expect(app.url).toBe(body.url);
          expect(app.redirectUris).toEqual(body.redirectUris);

          // Clean up
          unwrap(
            await bazaarDb(dbs).deleteOne(collectionNames.apps, res.body.id),
          );
        });

        it("should return the created app", async () => {
          const { dbs, serverConfig } = ctx();
          const body = {
            name: "New App Name",
            url: "http://new-app.com",
            redirectUris: ["https://new-app.com"],
          };
          const res = await exec(
            await loginToken(serverConfig.stores, me.userId),
            body,
          );

          expect(res.status).toBe(201);
          expect(res.body).toEqual(
            expect.objectContaining({
              id: expect.any(String),
              name: body.name,
              url: body.url,
              redirectUris: body.redirectUris,
            }),
          );

          // Clean up
          unwrap(
            await bazaarDb(dbs).deleteOne(collectionNames.apps, res.body.id),
          );
        });
      });

      describe("GET /:appId", () => {
        const exec = async (token, appId) => {
          return await request(serverWithConfig)
            .get(`${appsUrl}/${appId}`)
            .set("Authorization", `Bearer ${token}`);
        };

        it("should return 401 if user is not logged in", async () => {
          const res = await exec("", me.appId);
          expect(res.status).toBe(401);
        });

        it("should return 404 if the app does not exist", async () => {
          const { serverConfig } = ctx();
          const res = await exec(
            await loginToken(serverConfig.stores, me.userId),
            nonExistentAppId,
          );
          expect(res.status).toBe(404);
        });

        it("should return limited info if the app does not belong to the logged in user", async () => {
          const { serverConfig } = ctx();
          const res = await exec(
            await loginToken(serverConfig.stores, me.userId),
            notMe.appId,
          );

          expect(res.status).toBe(200);
          expect(res.body).toEqual({
            id: notMe.appId,
            name: notMe.appName,
            url: "http://localhost:8081",
          });
        });

        it("should return the requested app", async () => {
          const { serverConfig } = ctx();
          const res = await exec(
            await loginToken(serverConfig.stores, me.userId),
            me.appId,
          );

          expect(res.status).toBe(200);
          expect(res.body).toEqual({
            id: me.appId,
            name: me.appName,
            ownerId: me.userId,
            url: me.appUrl,
            redirectUris: me.redirectUris,
            // No app DB yet
            appDb: null,
          });
        });

        it("shows its managers the app DB's size and its files'", async () => {
          const { serverConfig, dbs } = ctx();
          const appDb = await seedAppDB(dbs, me.appId, me.appId);
          unwrap(
            await appDb.insertOne("_files", {
              id: "f1",
              name: "a.png",
              size: 1234,
            }),
          );
          const res = await exec(
            await loginToken(serverConfig.stores, me.userId),
            me.appId,
          );
          expect(res.status).toBe(200);
          expect(res.body.appDb.fileBytes).toBe(1234);
          // Null where the backend can't tell
          const { dbBytes } = res.body.appDb as { dbBytes: number | null };
          expect(dbBytes === null || dbBytes > 0).toBe(true);
          await dbs.appData.drop(getDbName(me.appId, me.appId));
        });
      });

      describe("PUT /:appId", () => {
        const exec = async (token, appId, body) => {
          return await request(serverWithConfig)
            .put(`${appsUrl}/${appId}`)
            .set("Authorization", `Bearer ${token}`)
            .send(body);
        };

        it("should return 401 if user is not logged in", async () => {
          const res = await exec("", me.appId, {
            redirectUris: [
              "http://localhost:8080/updated",
              "https://myapp.com/updated",
            ],
          });
          expect(res.status).toBe(401);
        });

        it.each(notHttpUrls)("refuses %j as url", async (url) => {
          const { serverConfig } = ctx();
          const res = await exec(
            await loginToken(serverConfig.stores, me.userId),
            me.appId,
            { name: "Evil", url, redirectUris: me.redirectUris },
          );

          expect(res.status).toBe(400);
          expect(res.body.message).toMatch(/"url" /);
        });

        it.each(notHttpUrls)("refuses %j as redirect URI", async (uri) => {
          const { serverConfig } = ctx();
          const res = await exec(
            await loginToken(serverConfig.stores, me.userId),
            me.appId,
            { name: "Evil", url: me.appUrl, redirectUris: [uri] },
          );

          expect(res.status).toBe(400);
          expect(res.body.message).toMatch(/"redirectUris\[0\]" /);
        });

        it("should return 404 if the app does not exist", async () => {
          const { serverConfig } = ctx();
          const res = await exec(
            await loginToken(serverConfig.stores, me.userId),
            nonExistentAppId,
            {
              name: "Some App",
              url: "http://some-app.com",
              redirectUris: [
                "http://localhost:8080/updated",
                "https://myapp.com/updated",
              ],
            },
          );

          expect(res.status).toBe(404);
        });

        it("should return 400 if the app does not belong to the logged in user", async () => {
          const { serverConfig } = ctx();
          const res = await exec(
            await loginToken(serverConfig.stores, me.userId),
            notMe.appId,
            {
              redirectUris: [
                "http://localhost:8080/updated",
                "https://myapp.com/updated",
              ],
            },
          );

          expect(res.status).toBe(400);
          expect(res.body.message).toBe("You do not own this app");
        });

        it("should return 400 if `redirect URIs` is invalid", async () => {
          const { serverConfig } = ctx();
          const res = await exec(
            await loginToken(serverConfig.stores, me.userId),
            me.appId,
            {
              redirectUris: invalidRedirectUris,
            },
          );

          expect(res.status).toBe(400);
        });

        it("should update the requested app", async () => {
          const { dbs, serverConfig } = ctx();
          const body = {
            name: me.appName,
            url: me.appUrl,
            redirectUris: [
              "http://localhost:8080/updated",
              "https://myapp.com/updated",
            ],
          };
          const res = await exec(
            await loginToken(serverConfig.stores, me.userId),
            me.appId,
            body,
          );

          // Get app and confirm it was updated
          const app = unwrap(
            await bazaarDb(dbs).getOne(collectionNames.apps, res.body.id),
          );

          expect(app.ownerId).toBe(me.userId);
          expect(app.name).toBe(me.appName);
          expect(app.redirectUris).toEqual(body.redirectUris);
        });

        it("should return the updated app", async () => {
          const { serverConfig } = ctx();
          const body = {
            name: me.appName,
            url: me.appUrl,
            redirectUris: [
              "http://localhost:8080/updated",
              "https://myapp.com/updated",
            ],
          };
          const res = await exec(
            await loginToken(serverConfig.stores, me.userId),
            me.appId,
            body,
          );

          expect(res.status).toBe(200);
          expect(res.body).toEqual({
            id: me.appId,
            name: me.appName,
            ownerId: me.userId,
            url: me.appUrl,
            redirectUris: body.redirectUris,
            feePercent: 0,
          });
        });

        it("keeps what the body leaves out", async () => {
          const { dbs, serverConfig } = ctx();
          const before = unwrap(
            await bazaarDb(dbs).getOne(collectionNames.apps, me.appId),
          );
          const res = await exec(
            await loginToken(serverConfig.stores, me.userId),
            me.appId,
            { name: "Renamed" },
          );

          expect(res.status).toBe(200);
          const app = unwrap(
            await bazaarDb(dbs).getOne(collectionNames.apps, me.appId),
          );
          expect(app.name).toBe("Renamed");
          expect(app.url).toBe(before.url);
          expect(app.redirectUris).toEqual(before.redirectUris);
        });
      });

      describe("DELETE /:appId", () => {
        const exec = async (token, appId) => {
          return await request(serverWithConfig)
            .delete(`${appsUrl}/${appId}`)
            .set("Authorization", `Bearer ${token}`);
        };

        it("should return 401 if user is not logged in", async () => {
          const res = await exec("", me.appId);
          expect(res.status).toBe(401);
        });

        it("should return 404 if the app does not exist", async () => {
          const { serverConfig } = ctx();
          const res = await exec(
            await loginToken(serverConfig.stores, me.userId),
            nonExistentAppId,
          );
          expect(res.status).toBe(404);
        });

        it("should return 400 if the app does not belong to the logged in user", async () => {
          const { serverConfig } = ctx();
          const res = await exec(
            await loginToken(serverConfig.stores, me.userId),
            notMe.appId,
          );
          expect(res.status).toBe(400);
        });

        it("should return the deleted app ID", async () => {
          const { serverConfig } = ctx();
          const res = await exec(
            await loginToken(serverConfig.stores, me.userId),
            me.appId,
          );

          expect(res.status).toBe(200);
          expect(res.body).toEqual({
            id: me.appId,
          });
        });
      });
    });
  });
}

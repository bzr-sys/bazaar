import request from "supertest";

import { loginToken } from "./helpers/login.ts";
import { server } from "../server.ts";
import { collectionNames } from "../db/names.ts";
import { ErrorTypes } from "../errors/api.ts";
import { getDbCases } from "./helpers/db-cases.ts";
import { openTestDbs } from "./helpers/context.ts";
import { useTestContextOnce } from "./helpers/context.ts";
import type { ServerConfig } from "../types/config.ts";
import type http from "http";
import { bazaarDb } from "./helpers/bazaar-db.ts";
import { hashSecret } from "../utils/secret-hash.ts";
import { unwrap } from "../types/result.ts";
import { challenge, codeVerifier } from "./helpers/pkce.ts";

for (const { factory, name } of getDbCases()) {
  describe(name, () => {
    describe("OAuth2 Controller", () => {
      const ctx = useTestContextOnce({ factory });

      const oauth2Url = "/api/v1/oauth2";

      const userId = "oauth2-test-user-id";
      const appId = "oauth2-test-app-id";
      const redirectUri = "http://localhost:3000/callback";

      let serverWithConfig: http.Server;

      beforeAll(async () => {
        const { dbs, serverConfig } = ctx();
        const sc = serverConfig as Record<string, unknown>;
        sc.frontendDir = "./";
        sc.getDataLocation = async () => undefined;
        serverWithConfig = server(serverConfig as unknown as ServerConfig);

        // Create user
        await bazaarDb(dbs).insertOne(collectionNames.users, {
          id: userId,
          name: "Test User",
          handle: "testuser",
          email: "test@oauth2.test",
        });

        // Create app (OAuth2 client)
        await bazaarDb(dbs).insertOne(collectionNames.apps, {
          id: appId,
          ownerId: userId,
          name: "Test App",
          redirectUris: [
            redirectUri,
            "http://localhost:8080",
            "http://localhost:4000/",
          ],
          url: "http://localhost:3000",
        });

        return;
      });

      afterAll(async () => {
        if (serverWithConfig != null) serverWithConfig.close();
      });

      describe("GET /oauth2/app/:appId", () => {
        it("returns app info for valid app_id", async () => {
          const res = await request(serverWithConfig).get(
            `${oauth2Url}/app/${appId}`,
          );

          expect(res.status).toBe(200);
          expect(res.body.data).toBeDefined();
          expect(res.body.data.id).toBe(appId);
          expect(res.body.data.name).toBe("Test App");
          // Should not expose secret
          expect(res.body.data.secret).toBeUndefined();
        });

        it("returns error for invalid client_id", async () => {
          const res = await request(serverWithConfig).get(
            `${oauth2Url}/app/non-existent-app`,
          );

          expect(res.status).toBe(200);
          expect(res.body.error).toBeDefined();
          expect(res.body.error.message).toBe("Client does not exist.");
        });
      });

      describe("GET /oauth2/app_authorization/:appId", () => {
        it("returns 401 when not authenticated", async () => {
          const res = await request(serverWithConfig).get(
            `${oauth2Url}/app_authorization/${appId}`,
          );

          expect(res.status).toBe(401);
        });

        it("returns no authorization when user has not authorized app", async () => {
          const { serverConfig } = ctx();
          const res = await request(serverWithConfig)
            .get(`${oauth2Url}/app_authorization/${appId}`)
            .set(
              "Authorization",
              `Bearer ${await loginToken(serverConfig.stores, userId)}`,
            );

          expect(res.status).toBe(200);
          expect(res.body.error).toBeDefined();
          expect(res.body.error.message).toBe("No app authorization");
        });

        it("returns authorization when user has authorized app", async () => {
          const { dbs, serverConfig } = ctx();
          // Create app authorization
          await bazaarDb(dbs).insertOne(collectionNames.app_authorizations, {
            id: "test-auth-id",
            appId: appId,
            userId: userId,
          });

          const res = await request(serverWithConfig)
            .get(`${oauth2Url}/app_authorization/${appId}`)
            .set(
              "Authorization",
              `Bearer ${await loginToken(serverConfig.stores, userId)}`,
            );

          expect(res.status).toBe(200);
          expect(res.body.data).toBeDefined();
          expect(res.body.data.appId).toBe(appId);
          expect(res.body.data.userId).toBe(userId);

          // Clean up
          await bazaarDb(dbs).deleteOne(
            collectionNames.app_authorizations,
            "test-auth-id",
          );
        });
      });

      describe("POST /oauth2/authorize", () => {
        it("returns 401 when not authenticated", async () => {
          const res = await request(serverWithConfig)
            .post(`${oauth2Url}/authorize`)
            .send({
              client_id: appId,
              redirect_uri: redirectUri,
              response_type: "code",
            });

          expect(res.status).toBe(401);
        });

        it("returns error for invalid client_id", async () => {
          const { serverConfig } = ctx();
          const res = await request(serverWithConfig)
            .post(`${oauth2Url}/authorize`)
            .set(
              "Authorization",
              `Bearer ${await loginToken(serverConfig.stores, userId)}`,
            )
            .send({
              client_id: "invalid-app-id",
              redirect_uri: redirectUri,
              response_type: "code",
            });

          expect(res.status).toBe(200);
          expect(res.body.error).toBeDefined();
        });

        it("returns error for invalid redirect_uri", async () => {
          const { serverConfig } = ctx();
          const res = await request(serverWithConfig)
            .post(`${oauth2Url}/authorize`)
            .set(
              "Authorization",
              `Bearer ${await loginToken(serverConfig.stores, userId)}`,
            )
            .send({
              client_id: appId,
              redirect_uri: "http://invalid.com/callback",
              response_type: "code",
            });

          expect(res.status).toBe(200);
          expect(res.body.error).toBeDefined();
          expect(res.body.error.message).toContain("redirect_uri");
        });

        it("refuses a redirect URI over http off localhost, stored before the check", async () => {
          const { dbs, serverConfig } = ctx();
          await bazaarDb(dbs).insertOne(collectionNames.apps, {
            id: "oauth2-plain-http-app",
            ownerId: userId,
            name: "Plain",
            redirectUris: ["http://plain.example/cb"],
            url: "http://plain.example",
          });
          const res = await request(serverWithConfig)
            .post(`${oauth2Url}/authorize`)
            .set(
              "Authorization",
              `Bearer ${await loginToken(serverConfig.stores, userId)}`,
            )
            .send({
              client_id: "oauth2-plain-http-app",
              redirect_uri: "http://plain.example/cb",
              response_type: "code",
              ...challenge,
            });

          expect(res.body).toEqual({
            error: {
              message:
                "Invalid client: `redirect_uri` must use https, or http on localhost",
            },
          });
        });

        it.each([
          ["registered without, sent with", "http://localhost:8080/"],
          ["registered with, sent without", "http://localhost:4000"],
          ["path registered without, sent with", `${redirectUri}/`],
        ])("accepts a trailing slash difference (%s)", async (_, uri) => {
          const { serverConfig } = ctx();
          const res = await request(serverWithConfig)
            .post(`${oauth2Url}/authorize`)
            .set(
              "Authorization",
              `Bearer ${await loginToken(serverConfig.stores, userId)}`,
            )
            .send({
              client_id: appId,
              redirect_uri: uri,
              response_type: "code",
              state: "slash",
              ...challenge,
            });

          expect(res.body.error).toBeUndefined();
          expect(new URL(res.body.redirectURL).searchParams.get("code")).toBe(
            res.body.data.authorizationCode,
          );

          // The code is bound to the URI the app sent
          const token = await request(serverWithConfig)
            .post(`${oauth2Url}/token`)
            .type("form")
            .send({
              grant_type: "authorization_code",
              code: res.body.data.authorizationCode,
              client_id: appId,
              redirect_uri: uri,
              code_verifier: codeVerifier,
            });
          expect(token.status).toBe(200);
          expect(token.body.access_token).toBeDefined();
        });

        it.each([
          ["other path", "http://localhost:3000/callback/x"],
          ["other port", "http://localhost:3001/callback"],
          ["other host", "http://127.0.0.1:8080/"],
          ["other scheme", "https://localhost:8080"],
          ["two slashes", "http://localhost:8080//"],
          ["query", "http://localhost:8080/?a=1"],
          ["slash in query", `${redirectUri}?a=1/`],
        ])("still refuses a different URI (%s)", async (_, uri) => {
          const { serverConfig } = ctx();
          const res = await request(serverWithConfig)
            .post(`${oauth2Url}/authorize`)
            .set(
              "Authorization",
              `Bearer ${await loginToken(serverConfig.stores, userId)}`,
            )
            .send({
              client_id: appId,
              redirect_uri: uri,
              response_type: "code",
            });

          // Shown on the consent page, never a redirect (no open redirector)
          expect(res.body).toEqual({
            error: {
              message:
                "Invalid client: `redirect_uri` does not match client value" +
                `. Got ${uri}, valid is ${redirectUri},http://localhost:8080,http://localhost:4000/`,
            },
          });
        });

        it("returns authorization code for valid request", async () => {
          const { serverConfig } = ctx();
          const res = await request(serverWithConfig)
            .post(`${oauth2Url}/authorize`)
            .set(
              "Authorization",
              `Bearer ${await loginToken(serverConfig.stores, userId)}`,
            )
            .send({
              client_id: appId,
              redirect_uri: redirectUri,
              response_type: "code",
              state: "s 1",
              ...challenge,
            });

          expect(res.status).toBe(200);
          const code = res.body.data.authorizationCode as string;
          expect(res.body).toEqual({
            data: { authorizationCode: code },
            redirectURL: `${redirectUri}?code=${code}&state=s+1`,
          });
          // Stored as its hash only
          const auths = unwrap(await ctx().dbs.stores.appAuths.of(userId));
          expect(auths[0]).toMatchObject({
            authorizationCode: hashSecret(code),
            codeChallenge: challenge.code_challenge,
          });
          expect(JSON.stringify(auths)).not.toContain(code);
        });

        it.each([
          ["no challenge", {}],
          [
            "a plain one",
            {
              code_challenge: codeVerifier,
              code_challenge_method: "plain",
            },
          ],
          ["no method", { code_challenge: challenge.code_challenge }],
          [
            "a malformed one",
            { code_challenge: "short", code_challenge_method: "S256" },
          ],
        ])("refuses a code with %s (PKCE S256 required)", async (_, pkce) => {
          const { serverConfig } = ctx();
          const res = await request(serverWithConfig)
            .post(`${oauth2Url}/authorize`)
            .set(
              "Authorization",
              `Bearer ${await loginToken(serverConfig.stores, userId)}`,
            )
            .send({
              client_id: appId,
              redirect_uri: redirectUri,
              response_type: "code",
              ...pkce,
            });

          expect(res.body).toEqual({
            error: { message: "Invalid request: PKCE with S256 is required" },
          });
        });

        it.each(["token", "code token", ""])(
          "issues codes only: refuses response_type %j (no implicit grant)",
          async (responseType) => {
            const { serverConfig } = ctx();
            const res = await request(serverWithConfig)
              .post(`${oauth2Url}/authorize`)
              .set(
                "Authorization",
                `Bearer ${await loginToken(serverConfig.stores, userId)}`,
              )
              .send({
                client_id: appId,
                redirect_uri: redirectUri,
                response_type: responseType,
                ...challenge,
              });

            expect(res.body).toEqual({
              error: {
                message:
                  "Unsupported response type: `response_type` must be `code`",
              },
            });
          },
        );

        it("issues a code to a user with a handle and name", async () => {
          const { serverConfig } = ctx();
          const res = await request(serverWithConfig)
            .post(`${oauth2Url}/authorize`)
            .set(
              "Authorization",
              `Bearer ${await loginToken(serverConfig.stores, userId)}`,
            )
            .send({
              client_id: appId,
              redirect_uri: redirectUri,
              response_type: "code",
              state: "state-1",
              ...challenge,
            });

          expect(res.status).toBe(200);
          expect(res.body.error).toBeUndefined();
          expect(res.body.data.authorizationCode).toBeDefined();
        });

        it.each([
          ["no handle", { name: "No Handle" }],
          ["no name", { handle: "noname" }],
          ["an empty handle and name", { handle: "", name: "" }],
        ])(
          "refuses a user with %s and creates no authorization",
          async (_label, profile) => {
            const { dbs, serverConfig } = ctx();
            const incompleteId = `oauth2-incomplete-${Object.keys(profile).join("-")}-${String(profile.handle ?? "x")}`;
            await bazaarDb(dbs).insertOne(collectionNames.users, {
              id: incompleteId,
              email: `${incompleteId}@oauth2.test`,
              ...profile,
            });

            const res = await request(serverWithConfig)
              .post(`${oauth2Url}/authorize`)
              .set(
                "Authorization",
                `Bearer ${await loginToken(serverConfig.stores, incompleteId)}`,
              )
              .send({
                client_id: appId,
                redirect_uri: redirectUri,
                response_type: "code",
                state: "state-1",
              });

            // The JWT middleware refuses an unfinished profile before authorize runs.
            expect(res.status).toBe(403);
            expect(res.body.data).toBeUndefined();
            expect(res.body.type).toBe(ErrorTypes.ProfileIncomplete);

            const auths = await dbs.stores.appAuths.of(incompleteId);
            expect(auths.success && auths.value).toEqual([]);
          },
        );
      });

      describe("POST /oauth2/token", () => {
        let authorizationCode;

        beforeAll(async () => {
          // Re-create TestDbs so the authorize endpoint has fresh state
          const { serverConfig } = ctx();
          const freshDbs = await openTestDbs(factory, factory);
          (serverConfig as Record<string, unknown>).dbs = freshDbs;

          // Generate an authorization code
          const res = await request(serverWithConfig)
            .post(`${oauth2Url}/authorize`)
            .set(
              "Authorization",
              `Bearer ${await loginToken(serverConfig.stores, userId)}`,
            )
            .send({
              client_id: appId,
              redirect_uri: redirectUri,
              response_type: "code",
              state: "state-1",
              // Taken and ignored: an app login has no scopes
              scope: "openid profile email",
              ...challenge,
            });

          authorizationCode = res.body.data?.authorizationCode;
        });

        it("returns access token for valid authorization code", async () => {
          expect(authorizationCode).toBeDefined();

          const res = await request(serverWithConfig)
            .post(`${oauth2Url}/token`)
            .type("form")
            .send({
              grant_type: "authorization_code",
              code: authorizationCode,
              client_id: appId,
              redirect_uri: redirectUri,
              code_verifier: codeVerifier,
            });

          expect(res.status).toBe(200);
          // Never cached on the way
          expect(res.headers["cache-control"]).toBe("no-store");
          // One token, no refresh token
          const { access_token } = res.body;
          expect(res.body).toEqual({ access_token, token_type: "Bearer" });

          // Stored as its hash only, ending after the idle time
          const rows = unwrap(
            await ctx().serverConfig.stores.sessions.of(userId),
          );
          const row = rows.find(
            (s) => s.accessTokenHash === hashSecret(access_token),
          );
          expect(row).toMatchObject({ appId });
          expect(row?.scope).toBeUndefined();
          expect(row?.refreshTokenHash).toBeUndefined();
          const ends = new Date(row!.accessTokenExpiresAt!).getTime();
          expect(ends - Date.now()).toBeGreaterThan(86_400_000 - 60_000);
          expect(JSON.stringify(rows)).not.toContain(access_token);
        });

        it("refuses an authorization code used before", async () => {
          const res = await request(serverWithConfig)
            .post(`${oauth2Url}/token`)
            .type("form")
            .send({
              grant_type: "authorization_code",
              code: authorizationCode,
              client_id: appId,
              redirect_uri: redirectUri,
              code_verifier: codeVerifier,
            });

          expect(res.status).toBe(400);
          expect(res.body.error.message).toBe(
            "Invalid grant: authorization code is invalid",
          );
        });

        it("checks redirect_uri for a user who authorized the app before", async () => {
          const { serverConfig } = ctx();
          const authorize = async () =>
            request(serverWithConfig)
              .post(`${oauth2Url}/authorize`)
              .set(
                "Authorization",
                `Bearer ${await loginToken(serverConfig.stores, userId)}`,
              )
              .send({
                client_id: appId,
                redirect_uri: "http://localhost:8080",
                response_type: "code",
                state: "state-2",
                ...challenge,
              });
          const token = (code: string, uri: string) =>
            request(serverWithConfig)
              .post(`${oauth2Url}/token`)
              .type("form")
              .send({
                grant_type: "authorization_code",
                code,
                client_id: appId,
                redirect_uri: uri,
                code_verifier: codeVerifier,
              });

          const first = await authorize();
          const refused = await token(
            first.body.data.authorizationCode,
            redirectUri,
          );
          expect(refused.status).toBe(400);
          expect(refused.body.error.message).toBe(
            "Invalid request: `redirect_uri` is invalid",
          );
          // Used up all the same
          const again = await token(
            first.body.data.authorizationCode,
            "http://localhost:8080",
          );
          expect(again.body.error.message).toBe(
            "Invalid grant: authorization code is invalid",
          );

          const second = await authorize();
          const res = await token(
            second.body.data.authorizationCode,
            "http://localhost:8080",
          );
          expect(res.status).toBe(200);
          expect(res.body.access_token).toBeDefined();
        });

        it.each(["password", "client_credentials", "invalid_grant", ""])(
          "refuses grant_type %j: codes only",
          async (grantType) => {
            const res = await request(serverWithConfig)
              .post(`${oauth2Url}/token`)
              .type("form")
              .send({
                grant_type: grantType,
                username: "test@oauth2.test",
                password: "any",
                code: "some-code",
                client_id: appId,
                redirect_uri: redirectUri,
              });

            expect(res.status).toBe(400);
            expect(res.body.error.message).toBe(
              "Unsupported grant type: `grant_type` is invalid",
            );
          },
        );

        it("returns error for expired/invalid authorization code", async () => {
          const res = await request(serverWithConfig)
            .post(`${oauth2Url}/token`)
            .type("form")
            .send({
              grant_type: "authorization_code",
              code: "invalid-or-expired-code",
              client_id: appId,
              redirect_uri: redirectUri,
              code_verifier: codeVerifier,
            });

          expect(res.status).toBe(400);
          expect(res.body.error.message).toBe(
            "Invalid grant: authorization code is invalid",
          );
        });

        async function freshCode(): Promise<string> {
          const res = await request(serverWithConfig)
            .post(`${oauth2Url}/authorize`)
            .set(
              "Authorization",
              `Bearer ${await loginToken(ctx().serverConfig.stores, userId)}`,
            )
            .send({
              client_id: appId,
              redirect_uri: redirectUri,
              response_type: "code",
              ...challenge,
            });
          return res.body.data.authorizationCode as string;
        }

        it.each([
          ["no verifier", {}],
          ["another verifier", { code_verifier: "y".repeat(43) }],
        ])("refuses a code with %s", async (_, verifier) => {
          const res = await request(serverWithConfig)
            .post(`${oauth2Url}/token`)
            .type("form")
            .send({
              grant_type: "authorization_code",
              code: await freshCode(),
              client_id: appId,
              redirect_uri: redirectUri,
              ...verifier,
            });

          expect(res.status).toBe(400);
          expect(res.body.error.message).toBe(
            "Invalid grant: code verifier is invalid",
          );
        });

        it("refuses a code for another app", async () => {
          const res = await request(serverWithConfig)
            .post(`${oauth2Url}/token`)
            .type("form")
            .send({
              grant_type: "authorization_code",
              code: await freshCode(),
              client_id: "another-app",
              redirect_uri: redirectUri,
              code_verifier: codeVerifier,
            });

          expect(res.body.error.message).toBe(
            "Invalid grant: authorization code is invalid",
          );
        });

        it("refuses a code past its 5 minutes", async () => {
          const code = await freshCode();
          vi.useFakeTimers({ toFake: ["Date"] });
          vi.setSystemTime(Date.now() + 5 * 60_000 + 1000);
          try {
            const res = await request(serverWithConfig)
              .post(`${oauth2Url}/token`)
              .type("form")
              .send({
                grant_type: "authorization_code",
                code,
                client_id: appId,
                redirect_uri: redirectUri,
                code_verifier: codeVerifier,
              });
            expect(res.body.error.message).toBe(
              "Invalid grant: authorization code has expired",
            );
          } finally {
            vi.useRealTimers();
          }
        });
      });

      it("refuses a refresh grant: app tokens aren't refreshed", async () => {
        const res = await request(serverWithConfig)
          .post(`${oauth2Url}/token`)
          .type("form")
          .send({
            grant_type: "refresh_token",
            refresh_token: "any",
            client_id: appId,
          });

        expect(res.status).toBe(400);
        expect(res.body).toEqual({
          error: { message: "App tokens aren't refreshed: log in again" },
        });
      });

      describe("POST /oauth2/token for a user who has not finished onboarding", () => {
        // Codes issued before authorize checked profiles.
        const incompleteId = "oauth2-token-incomplete";
        const code = "code-for-incomplete-user";

        beforeAll(async () => {
          const { dbs } = ctx();
          const inTenMinutes = new Date(Date.now() + 600_000);
          await bazaarDb(dbs).insertOne(collectionNames.users, {
            id: incompleteId,
            email: `${incompleteId}@oauth2.test`,
          });
          await dbs.stores.appAuths.insert({
            userId: incompleteId,
            appId,
            authorizationCode: hashSecret(code),
            expiresAt: inTenMinutes,
            redirectUri,
            codeChallenge: challenge.code_challenge,
          });
        });

        it("refuses to exchange an authorization code", async () => {
          const res = await request(serverWithConfig)
            .post(`${oauth2Url}/token`)
            .type("form")
            .send({
              grant_type: "authorization_code",
              code,
              client_id: appId,
              redirect_uri: redirectUri,
              code_verifier: codeVerifier,
            });

          expect(res.status).toBe(403);
          expect(res.body.error.type).toBe(ErrorTypes.ProfileIncomplete);
          expect(res.body.access_token).toBeUndefined();
        });
      });
    });
  });
}

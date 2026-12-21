import request from "supertest";
import type http from "http";
import jwt from "jsonwebtoken";

import { server } from "../server.ts";
import {
  appTokenInvalidMessage,
  loggedOutMessage,
} from "../middleware/auth.ts";
import { io } from "socket.io-client";
import type { AddressInfo } from "net";
import { getDbCases } from "./helpers/db-cases.ts";
import { useTestContextOnce } from "./helpers/context.ts";
import type { ServerConfig } from "../types/config.ts";
import { unwrap } from "../types/result.ts";
import { hashSecret } from "../utils/secret-hash.ts";

for (const { factory, name } of getDbCases()) {
  describe(name, () => {
    describe("log out everywhere", () => {
      const ctx = useTestContextOnce({ factory });
      let httpServer: http.Server;

      beforeAll(() => {
        const { serverConfig } = ctx();
        const sc = serverConfig as Record<string, unknown>;
        sc.frontendDir = "./";
        sc.getDataLocation = async () => undefined;
        httpServer = server(serverConfig as unknown as ServerConfig);
      });

      async function login(email: string): Promise<string> {
        const handle = email.split("@")[0];
        const res = await request(httpServer)
          .post("/api/v1/auth/dev-login")
          .send({ email, handle, name: handle });
        expect(res.status).toBe(200);
        return res.body.token as string;
      }

      const me = (token: string) =>
        request(httpServer)
          .get("/api/v1/users")
          .set("Authorization", `Bearer ${token}`);

      it("ends every login issued before, and only those", async () => {
        const laptop = await login("stolen@example.com");
        const phone = await login("stolen@example.com");
        const other = await login("bystander@example.com");
        expect((await me(laptop)).status).toBe(200);
        expect((await me(phone)).status).toBe(200);

        const out = await request(httpServer)
          .post("/api/v1/users/logout-everywhere")
          .set("Authorization", `Bearer ${phone}`);
        expect(out.status).toBe(204);

        for (const token of [laptop, phone]) {
          const res = await me(token);
          expect(res.status).toBe(401);
          expect(res.body).toEqual({ message: loggedOutMessage });
        }
        // Another user's logins stay
        expect((await me(other)).status).toBe(200);
        // A new login works
        const again = await login("stolen@example.com");
        expect((await me(again)).status).toBe(200);
      });

      it("ends the user's app logins and stops their pushes", async () => {
        const mine = await login("appowner@example.com");
        const theirs = await login("appother@example.com");
        const idOf = async (t: string) => (await me(t)).body.id as string;
        const userIds = [await idOf(mine), await idOf(theirs)];
        const { stores } = ctx();
        for (const userId of userIds) {
          for (const appId of ["app1", "app2"]) {
            const s = unwrap(
              await stores.sessions.insert({
                userId,
                appId,
                accessTokenHash: hashSecret(`${userId}-${appId}`),
                accessTokenExpiresAt: new Date(Date.now() + 60_000),
              }),
            );
            unwrap(
              await stores.pushSubscriptions.insert({
                userId,
                appId,
                sessionId: s.id,
                endpoint: `https://push.example/${userId}-${appId}`,
                p256dh: "k",
                auth: "a",
                serverKey: "v",
                createdAt: new Date(),
              }),
            );
          }
        }
        const revoked: unknown[] = [];
        const config = ctx().serverConfig as unknown as ServerConfig;
        const before = config.disconnectRevoked;
        config.disconnectRevoked = (r) => void revoked.push(r);

        await request(httpServer)
          .post("/api/v1/users/logout-everywhere")
          .set("Authorization", `Bearer ${mine}`)
          .expect(204);
        config.disconnectRevoked = before;

        const [me1, them] = userIds as [string, string];
        expect(unwrap(await stores.sessions.of(me1))).toEqual([]);
        expect(unwrap(await stores.pushSubscriptions.of(me1))).toEqual([]);
        // Their dashboard login and two app logins
        expect(unwrap(await stores.sessions.of(them))).toHaveLength(3);
        expect(unwrap(await stores.pushSubscriptions.of(them))).toHaveLength(2);
        // Every app's and tool's socket of the user
        expect(revoked).toEqual([{ userId: me1 }]);
      });

      it("a login is a stored session: its token's hash only", async () => {
        const token = await login("stored@example.com");
        expect(token).toMatch(/^bzr_dt_[\w-]{43}$/);
        const id = (await me(token)).body.id as string;
        const rows = unwrap(await ctx().stores.sessions.of(id));
        expect(rows).toHaveLength(1);
        expect(rows[0]).toMatchObject({
          appId: "",
          accessTokenHash: hashSecret(token),
        });
        expect(rows[0]!.clientId).toBeUndefined();
        expect(JSON.stringify(rows)).not.toContain(token);
      });

      it("log out ends this login only", async () => {
        const laptop = await login("leaving@example.com");
        const phone = await login("leaving@example.com");
        const out = await request(httpServer)
          .post("/api/v1/auth/logout")
          .set("Authorization", `Bearer ${laptop}`);
        expect(out.status).toBe(204);

        const res = await me(laptop);
        expect(res.status).toBe(401);
        expect(res.body).toEqual({ message: loggedOutMessage });
        expect((await me(phone)).status).toBe(200);
      });

      it("lists the dashboard's logins, this one marked, and ends another one", async () => {
        const laptop = await login("devices@example.com");
        const phone = await login("devices@example.com");
        const other = await login("devicesother@example.com");
        const as = (token: string) => ({ Authorization: `Bearer ${token}` });
        const list = async (token: string) =>
          (await request(httpServer).get("/api/v1/sessions").set(as(token)))
            .body as {
            id: string;
            appId: string;
            current: boolean;
            userIp?: string;
          }[];
        const mine = await list(phone);
        expect(mine.map((s) => [s.appId, s.current]).sort()).toEqual([
          ["", false],
          ["", true],
        ]);
        expect(mine.every((s) => (s.userIp ?? "") !== "")).toBe(true);
        const here = mine.find((s) => s.current)!.id;
        const there = mine.find((s) => !s.current)!.id;

        const end = (id: string, token: string) =>
          request(httpServer).delete(`/api/v1/sessions/${id}`).set(as(token));
        const theirs = await end(there, other);
        expect(theirs.status).toBe(400);
        expect(theirs.body).toEqual({ message: "You do not own this session" });
        expect((await me(laptop)).status).toBe(200);

        expect((await end(there, phone)).status).toBe(200);
        const res = await me(laptop);
        expect(res.status).toBe(401);
        expect(res.body).toEqual({ message: loggedOutMessage });
        expect((await me(phone)).status).toBe(200);
        expect((await list(phone)).map((s) => s.id)).toEqual([here]);
      });

      it("takes no JWT: dashboard logins from before log in again", async () => {
        const token = await login("oldtoken@example.com");
        const sub = (await me(token)).body.id as string;
        // Signed with what this server signs anything with
        const old = jwt.sign({ sub }, ctx().serverConfig.fileUrlSecret, {
          expiresIn: "30d",
          algorithm: "HS256",
        });
        const res = await me(old);
        expect(res.status).toBe(401);
        expect(res.body).toEqual({ message: loggedOutMessage });
      });

      it("takes no app token", async () => {
        const token = await login("apptoken@example.com");
        const userId = (await me(token)).body.id as string;
        unwrap(
          await ctx().stores.sessions.insert({
            userId,
            appId: "app1",
            accessTokenHash: hashSecret("an-app-token"),
            accessTokenExpiresAt: new Date(Date.now() + 60_000),
          }),
        );
        const res = await me("an-app-token");
        expect(res.status).toBe(401);
        expect(res.body).toEqual({ message: loggedOutMessage });
      });

      it("is no app token: SDK REST and the socket refuse it", async () => {
        const token = await login("asapp@example.com");
        const sdk = await request(httpServer)
          .get("/sdk-api/v1/files/f1")
          .set("Authorization", `Bearer ${token}`);
        expect(sdk.status).toBe(401);
        expect(sdk.body).toEqual({
          message: "Invalid or expired OAuth2 token",
        });

        await new Promise<void>((r) => httpServer.listen(0, r));
        onTestFinished(
          () => new Promise<void>((r) => httpServer.close(() => r())),
        );
        const { port } = httpServer.address() as AddressInfo;
        const s = io(`http://localhost:${port}`, {
          auth: { token },
          transports: ["websocket"],
          reconnection: false,
        });
        const refused = await new Promise<string>((resolve) => {
          s.once("connect", () => resolve("connected"));
          s.once("connect_error", (e) => resolve(e.message));
        });
        s.close();
        expect(refused).toBe(appTokenInvalidMessage);
      });
    });
  });
}

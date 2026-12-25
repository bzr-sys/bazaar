import request from "supertest";
import type http from "http";

import { loginToken } from "./helpers/login.ts";
import { server } from "../server.ts";
import { metricsApp, register } from "../metrics.ts";
import { collectionNames } from "../db/names.ts";
import { getDbCases } from "./helpers/db-cases.ts";
import { useTestContextOnce } from "./helpers/context.ts";
import type { ServerConfig } from "../types/config.ts";
import { bazaarDb } from "./helpers/bazaar-db.ts";

for (const { factory, name } of getDbCases()) {
  describe(`/metrics - ${name}`, () => {
    const ctx = useTestContextOnce({ factory });
    const userId = "mt-user";
    let httpServer: http.Server;

    const jwt = async () =>
      `Bearer ${await loginToken(ctx().serverConfig.stores, userId)}`;

    beforeAll(async () => {
      const { dbs, serverConfig } = ctx();
      const sc = serverConfig as Record<string, unknown>;
      sc.frontendDir = "./";
      sc.getDataLocation = async () => undefined;
      httpServer = server(serverConfig as unknown as ServerConfig);
      await bazaarDb(dbs).insertOne(collectionNames.users, {
        id: userId,
        email: "mt@metrics.test",
        name: "M",
        handle: "mtuser",
      });
    });

    afterAll(() => {
      httpServer?.close();
    });

    it("isn't served on the app's port", async () => {
      const res = await request(httpServer)
        .get("/metrics")
        .set("Accept", "*/*");
      expect(res.status).toBe(404);
      expect(res.text).not.toContain("http_requests_total");
    });

    // A deployment's route that matches and passes the request on; nothing
    // after it answers, so the request falls out of every router
    it("labels a request no route answered after one passed it on", async () => {
      const { serverConfig } = ctx();
      const passOn = server({
        ...(serverConfig as unknown as ServerConfig),
        extensions: {
          api: (api) => api.post("/auth/pass-on", (_req, _res, next) => next()),
        },
      });
      register.resetMetrics();
      const res = await request(passOn).post("/api/v1/auth/pass-on");
      expect(res.status).toBe(404);
      await new Promise((resolve) => setImmediate(resolve));

      const metrics = await request(metricsApp()).get("/metrics");
      expect(metrics.text).toMatch(
        /^http_requests_total\{method="POST",route="unmatched",status_code="404"\} 1$/m,
      );
      passOn.close();
    });

    it("labels requests by route template, without IDs", async () => {
      register.resetMetrics();
      const app = request(httpServer);
      await app.get("/api/v1/apps/app-id-1").set("Authorization", await jwt());
      await app
        .get("/api/v1/teams/team-id-1/permissions")
        .set("Authorization", await jwt());
      await app.get("/api/v1/apps/app-id-2");
      await app.get("/.env");
      await app.get("/phpinfo.php");

      const res = await request(metricsApp()).get("/metrics");
      expect(res.status).toBe(200);
      const routes = [
        ...res.text.matchAll(/^http_requests_total\{.*route="([^"]*)"/gm),
      ].map((m) => m[1]);
      expect([...new Set(routes)].sort()).toEqual([
        "/api/v1/apps/:appId",
        "/api/v1/teams/:teamId/permissions/",
        "unmatched",
      ]);
    });
  });
}

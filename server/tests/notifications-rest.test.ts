import request from "supertest";
import type http from "http";

import { genAuthToken } from "../controllers/login.ts";
import { server } from "../server.ts";
import { collectionNames } from "../db/names.ts";
import { getDbCases } from "./helpers/db-cases.ts";
import { useTestContextOnce } from "./helpers/context.ts";
import type { ServerConfig } from "../types/config.ts";
import { bazaarDb } from "./helpers/bazaar-db.ts";

/** The dashboard's notification card: GET /notifications, PUT to hide */
for (const { factory, name } of getDbCases()) {
  describe(`notifications over REST - ${name}`, () => {
    const ctx = useTestContextOnce({ factory });
    const userId = "nr-user";
    let httpServer: http.Server;

    const jwt = () =>
      `Bearer ${genAuthToken(userId, ctx().serverConfig.jwtPrivateKey)}`;
    const list = async () =>
      (
        await request(httpServer)
          .get("/api/v1/notifications")
          .set("Authorization", jwt())
          .expect(200)
      ).body.map((n: { id: string }) => n.id);

    beforeAll(async () => {
      const { dbs, serverConfig } = ctx();
      const sc = serverConfig as Record<string, unknown>;
      sc.frontendDir = "./";
      sc.getDataLocation = async () => undefined;
      httpServer = server(serverConfig as unknown as ServerConfig);

      await bazaarDb(dbs).insertOne(collectionNames.users, {
        id: userId,
        email: "nr@notifications.test",
        name: "N",
        handle: "nruser",
      });
      for (const id of ["n1", "n2"]) {
        await bazaarDb(dbs).insertOne(collectionNames.notifications, {
          id,
          recipientId: userId,
          appId: "app",
          senderId: userId,
          message: id,
          ts: new Date(),
          hidden: false,
        });
      }
    });

    afterAll(() => {
      httpServer?.close();
    });

    it("leaves a hidden notification out of the list", async () => {
      expect((await list()).sort()).toEqual(["n1", "n2"]);

      await request(httpServer)
        .put("/api/v1/notifications/n1")
        .set("Authorization", jwt())
        .expect(204);

      expect(await list()).toEqual(["n2"]);
    });
  });
}

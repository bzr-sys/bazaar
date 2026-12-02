import request from "supertest";

import { server } from "../server.ts";
import { getDbCases } from "./helpers/db-cases.ts";
import { openTestDbs, type TestDbs } from "./helpers/context.ts";
import { migrateBazaar } from "../db/lifecycle/migrate.ts";
import { mockWatchdog } from "../utils/watchdog.ts";
import { mockEmail } from "../email/mock.ts";
import { envType } from "../utils/names.ts";
import { jwtPublicKey, jwtPrivateKey } from "./helpers/test-keys.ts";
import type { ServerConfig } from "../types/config.ts";

for (const { factory, name } of getDbCases()) {
  describe(name, () => {
    describe("SPA history fallback", () => {
      let dbs: TestDbs;

      afterAll(async () => {
        await dbs.reset();
      });

      test("leaves API GETs that accept anything to the API", async () => {
        dbs = await openTestDbs(factory, factory);
        await migrateBazaar(dbs.bazaar);
        const httpServer = server({
          env: envType.test,
          stores: dbs.stores,
          appData: dbs.appData,
          watchdog: mockWatchdog(),
          email: mockEmail,
          jwtPublicKey,
          jwtPrivateKey,
          frontendDir: "./",
          getDataLocation: async () => undefined,
        } as unknown as ServerConfig);

        // Browsers' fetch() sends `Accept: */*`, which the fallback treats as HTML
        const res = await request(httpServer)
          .get("/sdk-api/v1/files/some-file")
          .set("Accept", "*/*");
        expect(res.status).toBe(401);
        httpServer.close();
      });
    });
  });
}

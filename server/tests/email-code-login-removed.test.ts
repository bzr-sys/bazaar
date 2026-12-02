import { vi } from "vitest";
import request from "supertest";

import { getDbCases } from "./helpers/db-cases.ts";
import { useTestContext } from "./helpers/context.ts";
import { localAccountByEmail } from "../utils/users.ts";
import { server } from "../server.ts";
import { unwrap } from "../types/result.ts";
import type { ServerConfig } from "../types/config.ts";

for (const { factory, name } of getDbCases()) {
  describe(`Email-code login is gone [${name}]`, () => {
    const ctx = useTestContext({ factory });

    function app() {
      const { serverConfig } = ctx();
      const sendBzrEmail = vi.fn(async () => ({ success: true }));
      return {
        sendBzrEmail,
        app: server({
          ...serverConfig,
          email: { ...serverConfig.email, sendBzrEmail },
          frontendDir: "./",
        } as unknown as ServerConfig),
      };
    }

    it("/send-code mails nothing and creates no user", async () => {
      const { dbs } = ctx();
      const { app: real, sendBzrEmail } = app();
      const res = await request(real)
        .post("/api/v1/send-code")
        .send({ email: "stranger@example.com" });

      expect(res.status).toBe(404);
      expect(sendBzrEmail).not.toHaveBeenCalled();
      expect(
        unwrap(await localAccountByEmail(dbs.stores, "stranger@example.com")),
      ).toBeNull();
    });

    it("/login is not there", async () => {
      const res = await request(app().app)
        .post("/api/v1/login")
        .send({ email: "stranger@example.com", code: "123456" });
      expect(res.status).toBe(404);
    });

    it("/check-handle stays", async () => {
      const res = await request(app().app)
        .post("/api/v1/check-handle")
        .send({ handle: "freehandle" });
      expect(res.status).toBe(200);
      expect(res.body).toEqual({ valid: true, message: "" });
    });
  });
}

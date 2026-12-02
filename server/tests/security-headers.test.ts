import request from "supertest";

import { server } from "../server.ts";
import { getMockDbFactory } from "../db/factory/mock.ts";
import { openTestDbs, type TestDbs } from "./helpers/context.ts";
import { envType } from "../utils/names.ts";
import { mockWatchdog } from "../utils/watchdog.ts";
import { mockEmail } from "../email/mock.ts";
import { jwtPublicKey, jwtPrivateKey } from "./helpers/test-keys.ts";
import type { ServerConfig } from "../types/config.ts";

const factory = getMockDbFactory();
let dbs: TestDbs;

// prod: the reverse proxy's X-Forwarded-Proto is trusted
function app() {
  return server({
    env: envType.prod,
    stores: dbs.stores,
    appData: dbs.appData,
    watchdog: mockWatchdog(),
    email: mockEmail,
    jwtPublicKey,
    jwtPrivateKey,
    frontendDir: "./",
  } as unknown as ServerConfig);
}

describe("security headers", () => {
  beforeEach(async () => {
    dbs = await openTestDbs(factory, factory);
  });

  afterEach(async () => {
    await dbs.reset();
  });

  it("sends HSTS for a year over HTTPS, without x-powered-by", async () => {
    const res = await request(app())
      .get("/health")
      .set("X-Forwarded-Proto", "https");
    expect(res.status).toBe(200);
    expect(res.headers["strict-transport-security"]).toBe("max-age=31536000");
    expect(res.headers["x-powered-by"]).toBeUndefined();
  });

  it("sends no HSTS over plain HTTP", async () => {
    const res = await request(app()).get("/health");
    expect(res.headers["strict-transport-security"]).toBeUndefined();
    expect(res.headers["x-powered-by"]).toBeUndefined();
  });
});

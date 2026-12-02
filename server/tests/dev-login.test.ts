import request from "supertest";

import { server } from "../server.ts";
import { getMockDbFactory } from "../db/factory/mock.ts";
import { openTestDbs, type TestDbs } from "./helpers/context.ts";
import { envType, type EnvType } from "../utils/names.ts";
import { mockWatchdog } from "../utils/watchdog.ts";
import { mockEmail } from "../email/mock.ts";
import { migrateBazaar } from "../db/lifecycle/migrate.ts";
import { jwtPublicKey, jwtPrivateKey } from "./helpers/test-keys.ts";
import type { ServerConfig } from "../types/config.ts";

const factory = getMockDbFactory();
let dbs: TestDbs;

const secret = "test-dev-login-secret";
const workos = {
  apiKey: "sk_test",
  clientId: "client_test",
  redirectUri: "http://localhost/auth/callback",
};

function app(opts: {
  env: EnvType;
  devLoginSecret?: string;
  workos?: typeof workos;
}) {
  return server({
    env: opts.env,
    stores: dbs.stores,
    appData: dbs.appData,
    watchdog: mockWatchdog(),
    email: mockEmail,
    jwtPublicKey,
    jwtPrivateKey,
    frontendDir: "./",
    devLoginSecret: opts.devLoginSecret,
    workos: opts.workos,
  } as unknown as ServerConfig);
}

function devLogin(a: ReturnType<typeof app>) {
  return request(a)
    .post("/api/v1/auth/dev-login")
    .send({ email: "agent@example.com" });
}

describe("dev login", () => {
  beforeEach(async () => {
    dbs = await openTestDbs(factory, factory);
    await migrateBazaar(dbs.bazaar);
  });

  afterEach(async () => {
    await dbs.reset();
  });

  describe("with a secret in prod", () => {
    it("returns 401 without the header", async () => {
      const res = await devLogin(
        app({ env: envType.prod, devLoginSecret: secret }),
      );
      expect(res.status).toBe(401);
    });

    it("returns 401 with a wrong header", async () => {
      const res = await devLogin(
        app({ env: envType.prod, devLoginSecret: secret }),
      ).set("X-Dev-Login-Secret", "wrong");
      expect(res.status).toBe(401);
    });

    it("returns a token with the correct header", async () => {
      const res = await devLogin(
        app({ env: envType.prod, devLoginSecret: secret }),
      ).set("X-Dev-Login-Secret", secret);
      expect(res.status).toBe(200);
      expect(typeof res.body.token).toBe("string");
    });
  });

  it("returns 401 without the header when a secret is set outside prod", async () => {
    const res = await devLogin(
      app({ env: envType.test, devLoginSecret: secret }),
    );
    expect(res.status).toBe(401);
  });

  it("is not mounted in prod without a secret", async () => {
    const res = await devLogin(app({ env: envType.prod }));
    expect(res.status).toBe(404);
  });

  it("works without a header outside prod when no secret is set", async () => {
    const res = await devLogin(app({ env: envType.test }));
    expect(res.status).toBe(200);
    expect(typeof res.body.token).toBe("string");
  });
});

describe("GET /auth/config", () => {
  beforeEach(async () => {
    dbs = await openTestDbs(factory, factory);
    await migrateBazaar(dbs.bazaar);
  });

  afterEach(async () => {
    await dbs.reset();
  });

  const cases: [string, Parameters<typeof app>[0], string][] = [
    ["non-prod without secret", { env: envType.test }, "dev"],
    [
      "non-prod with secret",
      { env: envType.test, devLoginSecret: secret },
      "none",
    ],
    ["prod without WorkOS", { env: envType.prod }, "none"],
    ["prod with secret", { env: envType.prod, devLoginSecret: secret }, "none"],
    [
      "prod with WorkOS and secret",
      { env: envType.prod, devLoginSecret: secret, workos },
      "workos",
    ],
  ];

  for (const [name, opts, method] of cases) {
    it(`returns ${method} for ${name}`, async () => {
      const res = await request(app(opts)).get("/api/v1/auth/config");
      expect(res.status).toBe(200);
      expect(res.body).toEqual({ method });
    });
  }
});

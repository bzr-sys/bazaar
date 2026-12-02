import request from "supertest";
import { createHash } from "node:crypto";
import jwt from "jsonwebtoken";

import { server } from "../server.ts";
import { getMockDbFactory } from "../db/factory/mock.ts";
import { openTestDbs, type TestDbs } from "./helpers/context.ts";
import { envType } from "../utils/names.ts";
import { mockWatchdog } from "../utils/watchdog.ts";
import { mockEmail } from "../email/mock.ts";
import { migrateBazaar } from "../db/lifecycle/migrate.ts";
import { jwtPublicKey, jwtPrivateKey } from "./helpers/test-keys.ts";
import { localAccountByEmail } from "../utils/users.ts";
import {
  unverifiedEmailMessage,
  workosLogin,
} from "../controllers/workos-auth.ts";
import type { ServerConfig } from "../types/config.ts";

const workosUser = vi.hoisted(() => ({
  id: "user_workos",
  email: "victim@example.com",
  emailVerified: true,
  firstName: "Vic",
  lastName: null,
}));
const authenticateWithCode = vi.hoisted(() => vi.fn());

vi.mock("@workos-inc/node", () => ({
  WorkOS: class {
    userManagement = {
      getAuthorizationUrl: (opts: { state?: string }) =>
        `https://authkit.example/authorize?state=${opts.state ?? ""}`,
      authenticateWithCode,
      getLogoutUrl: (opts: { sessionId: string; returnTo?: string }) =>
        `https://authkit.example/logout?session_id=${opts.sessionId}&return_to=${opts.returnTo ?? ""}`,
    };
  },
}));

const factory = getMockDbFactory();
let dbs: TestDbs;

function config(): ServerConfig {
  return {
    env: envType.test,
    stores: dbs.stores,
    appData: dbs.appData,
    watchdog: mockWatchdog(),
    email: mockEmail,
    jwtPublicKey,
    jwtPrivateKey,
    frontendDir: "./",
    workos: {
      apiKey: "sk_test",
      clientId: "client_test",
      redirectUri: "http://localhost/auth/callback",
    },
  } as unknown as ServerConfig;
}

/** Starts a login like the dashboard: the nonce stays with the browser */
async function startLogin(a: ReturnType<typeof server>) {
  const res = await request(a).get("/api/v1/auth/workos");
  expect(res.status).toBe(200);
  const state = new URL(res.body.url as string).searchParams.get("state");
  return { state: state!, nonce: res.body.nonce as string };
}

async function existingUser(a: ReturnType<typeof server>) {
  const res = await request(a)
    .post("/api/v1/auth/dev-login")
    .send({ email: workosUser.email, handle: "victim", name: "Victim" });
  expect(res.status).toBe(200);
}

async function linkedWorkosId(): Promise<string | undefined> {
  const user = await localAccountByEmail(dbs.stores, workosUser.email);
  if (!user.success) throw new Error(user.error.message);
  return user.value?.workosUserId;
}

describe("WorkOS login", () => {
  beforeEach(async () => {
    dbs = await openTestDbs(factory, factory);
    await migrateBazaar(dbs.bazaar);
    workosUser.emailVerified = true;
    authenticateWithCode.mockReset();
    authenticateWithCode.mockImplementation(() =>
      Promise.resolve({
        user: { ...workosUser },
        accessToken: jwt.sign({ sid: "session_123" }, "secret"),
      }),
    );
  });

  afterEach(async () => {
    await dbs.reset();
  });

  it("puts the nonce's hash in the AuthKit URL as state", async () => {
    const { state, nonce } = await startLogin(server(config()));
    expect(nonce.length).toBeGreaterThanOrEqual(43);
    expect(state).toBe(createHash("sha256").update(nonce).digest("base64url"));
  });

  it("logs in with the state and nonce of this browser's login", async () => {
    const a = server(config());
    await existingUser(a);
    const { state, nonce } = await startLogin(a);

    const res = await request(a)
      .post("/api/v1/auth/callback")
      .send({ code: "c", state, nonce });

    expect(res.status).toBe(200);
    expect(typeof res.body.token).toBe("string");
    expect(await linkedWorkosId()).toBe(workosUser.id);
  });

  // Logout drops the token, then ends the WorkOS session: else the next
  // login is the same user without asking
  it("answers with the logout URL of this login's WorkOS session", async () => {
    const a = server(config());
    const { state, nonce } = await startLogin(a);

    const res = await request(a)
      .post("/api/v1/auth/callback")
      .send({ code: "c", state, nonce });

    expect(res.status).toBe(200);
    expect(res.body.logoutUrl).toBe(
      "https://authkit.example/logout?session_id=session_123&return_to=http://localhost/",
    );
  });

  it("answers without a logout URL when WorkOS names no session", async () => {
    authenticateWithCode.mockResolvedValue({
      user: { ...workosUser },
      accessToken: jwt.sign({}, "secret"),
    });
    const a = server(config());
    const { state, nonce } = await startLogin(a);

    const res = await request(a)
      .post("/api/v1/auth/callback")
      .send({ code: "c", state, nonce });

    expect(res.status).toBe(200);
    expect(typeof res.body.token).toBe("string");
    expect(res.body.logoutUrl).toBeUndefined();
  });

  // Login CSRF: the attacker's callback URL opened in the victim's browser
  it("refuses a callback whose state came from another login", async () => {
    const a = server(config());
    const attacker = await startLogin(a);
    const victim = await startLogin(a);

    for (const body of [
      { code: "c", state: attacker.state, nonce: victim.nonce },
      { code: "c", state: attacker.state },
      { code: "c" },
    ]) {
      const res = await request(a).post("/api/v1/auth/callback").send(body);
      expect(res.status).toBe(400);
      expect(res.body.message).toBe(
        "Sign-in expired or started in another browser. Try again.",
      );
    }
    expect(authenticateWithCode).not.toHaveBeenCalled();
  });

  it("doesn't link an existing account to an unverified email", async () => {
    const a = server(config());
    await existingUser(a);
    workosUser.emailVerified = false;
    const { state, nonce } = await startLogin(a);

    const res = await request(a)
      .post("/api/v1/auth/callback")
      .send({ code: "c", state, nonce });

    expect(res.status).toBe(403);
    expect(res.body.message).toBe(unverifiedEmailMessage);
    expect(res.body.token).toBeUndefined();
    expect(await linkedWorkosId()).toBeUndefined();
  });

  it("doesn't create an account for an unverified email", async () => {
    const a = server(config());
    workosUser.emailVerified = false;
    const { state, nonce } = await startLogin(a);

    const res = await request(a)
      .post("/api/v1/auth/callback")
      .send({ code: "c", state, nonce });

    expect(res.status).toBe(403);
    const user = await localAccountByEmail(dbs.stores, workosUser.email);
    expect(user.success && user.value).toBeNull();
  });

  // The login a deployment may call itself, after the callback
  it("refuses an unverified email in workosLogin too", async () => {
    const a = server(config());
    await existingUser(a);

    const answer = await workosLogin(config(), {
      ...workosUser,
      emailVerified: false,
    });

    expect(answer.success).toBe(false);
    expect(!answer.success && answer.error).toEqual({
      status: 403,
      message: unverifiedEmailMessage,
    });
    expect(await linkedWorkosId()).toBeUndefined();
  });
});

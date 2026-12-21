import { vi } from "vitest";
import jwt from "jsonwebtoken";
import { authenticate, authenticateSocket } from "../middleware/auth.ts";
import { ErrorTypes } from "../errors/api.ts";
import { collectionNames } from "../db/names.ts";
import { getDbCases } from "./helpers/db-cases.ts";
import type { AppData } from "../appdata/index.ts";
import type { BazaarStores } from "../bazaar/stores.ts";
import { jwtPrivateKey } from "./helpers/test-keys.ts";
import { useTestContext } from "./helpers/context.ts";

const testCases = getDbCases();

// Helper to generate a valid JWT
function generateToken(userId: string, expiresIn = "1h") {
  return jwt.sign({ sub: userId }, jwtPrivateKey, {
    algorithm: "RS256",
    expiresIn,
  });
}

// Mock response object
function createMockResponse() {
  const res = {
    statusCode: null as number | null,
    body: null as Record<string, unknown> | null,
    status(code: number) {
      this.statusCode = code;
      return this;
    },
    json(data: Record<string, unknown>) {
      this.body = data;
      return this;
    },
  };
  return res;
}

// Mock request object
function createMockRequest(headers: Record<string, string> = {}) {
  return {
    headers,
  };
}

for (const t of testCases) {
  describe(`authenticate middleware - ${t.name}`, () => {
    const ctx = useTestContext({ factory: t.factory });

    const userId = "auth-test-user-id";

    beforeEach(async () => {
      const { db } = ctx();
      await db.insertOne(collectionNames.users, {
        id: userId,
        name: "Test User",
        handle: "testuser",
        email: "test@bazaar.test",
      });
    });

    describe("authenticate", () => {
      it("returns 401 when no authorization header", async () => {
        const req = createMockRequest({});
        const res = createMockResponse();
        const next = vi.fn();

        await authenticate(ctx().serverConfig)(req, res, next);

        expect(res.statusCode).toBe(401);
        expect(res.body).toEqual({ message: "Cannot find JWT in header" });
        expect(next).not.toHaveBeenCalled();
      });

      it("returns 401 when authorization header is empty", async () => {
        const req = createMockRequest({ authorization: "" });
        const res = createMockResponse();
        const next = vi.fn();

        await authenticate(ctx().serverConfig)(req, res, next);

        expect(res.statusCode).toBe(401);
        expect(res.body).toEqual({ message: "Cannot find JWT in header" });
        expect(next).not.toHaveBeenCalled();
      });

      it("returns 401 when authorization header is malformed - no Bearer prefix", async () => {
        const req = createMockRequest({ authorization: "sometoken" });
        const res = createMockResponse();
        const next = vi.fn();

        await authenticate(ctx().serverConfig)(req, res, next);

        expect(res.statusCode).toBe(401);
        expect(res.body).toEqual({ message: "Cannot find JWT in header" });
        expect(next).not.toHaveBeenCalled();
      });

      it("returns 401 when bearer token format is wrong - wrong prefix", async () => {
        const req = createMockRequest({ authorization: "Basic token123" });
        const res = createMockResponse();
        const next = vi.fn();

        await authenticate(ctx().serverConfig)(req, res, next);

        expect(res.statusCode).toBe(401);
        expect(res.body).toEqual({ message: "Cannot find JWT in header" });
        expect(next).not.toHaveBeenCalled();
      });

      it("returns 401 when bearer token format is wrong - too many parts", async () => {
        const req = createMockRequest({
          authorization: "Bearer token extra stuff",
        });
        const res = createMockResponse();
        const next = vi.fn();

        await authenticate(ctx().serverConfig)(req, res, next);

        expect(res.statusCode).toBe(401);
        expect(res.body).toEqual({ message: "Cannot find JWT in header" });
        expect(next).not.toHaveBeenCalled();
      });

      it("returns 401 when JWT verification fails - invalid token", async () => {
        const req = createMockRequest({
          authorization: "Bearer invalid.jwt.token",
        });
        const res = createMockResponse();
        const next = vi.fn();

        await authenticate(ctx().serverConfig)(req, res, next);

        expect(res.statusCode).toBe(401);
        expect(res.body.message).toBe("Failed to verify JWT:");
        expect(next).not.toHaveBeenCalled();
      });

      it("returns 401 when JWT is expired", async () => {
        // Generate an expired token
        const expiredToken = jwt.sign({ sub: userId }, jwtPrivateKey, {
          algorithm: "RS256",
          expiresIn: "-1h", // Expired 1 hour ago
        });
        const req = createMockRequest({
          authorization: `Bearer ${expiredToken}`,
        });
        const res = createMockResponse();
        const next = vi.fn();

        await authenticate(ctx().serverConfig)(req, res, next);

        expect(res.statusCode).toBe(401);
        expect(res.body.message).toBe("Failed to verify JWT:");
        expect(next).not.toHaveBeenCalled();
      });

      it("returns 401 when user does not exist in database", async () => {
        const nonExistentUserId = "non-existent-user-id";
        const token = generateToken(nonExistentUserId);
        const req = createMockRequest({ authorization: `Bearer ${token}` });
        const res = createMockResponse();
        const next = vi.fn();

        await authenticate(ctx().serverConfig)(req, res, next);

        expect(res.statusCode).toBe(401);
        expect(res.body).toEqual({ message: "User does not exist" });
        expect(next).not.toHaveBeenCalled();
      });

      it("sets req.user and calls next() for valid JWT", async () => {
        const token = generateToken(userId);
        const req = createMockRequest({ authorization: `Bearer ${token}` });
        const res = createMockResponse();
        const next = vi.fn();

        await authenticate(ctx().serverConfig)(req, res, next);

        expect(req.user).toBe(userId);
        expect(next).toHaveBeenCalled();
        expect(res.statusCode).toBe(null);
      });

      it("refuses a token it verified before, once it expires", async () => {
        const token = generateToken(userId, "10s");
        const first = createMockResponse();
        await authenticate(ctx().serverConfig)(
          createMockRequest({ authorization: `Bearer ${token}` }),
          first,
          vi.fn(),
        );
        expect(first.statusCode).toBe(null);

        vi.useFakeTimers({ toFake: ["Date"], now: Date.now() + 11_000 });
        try {
          const res = createMockResponse();
          const next = vi.fn();
          await authenticate(ctx().serverConfig)(
            createMockRequest({ authorization: `Bearer ${token}` }),
            res,
            next,
          );
          expect(res.statusCode).toBe(401);
          expect(res.body.message).toBe("Failed to verify JWT:");
          expect(next).not.toHaveBeenCalled();
        } finally {
          vi.useRealTimers();
        }
      });

      describe("profile gate", () => {
        const incompleteId = "auth-incomplete-user-id";

        beforeEach(async () => {
          await ctx().db.insertOne(collectionNames.users, {
            id: incompleteId,
            email: "incomplete@bazaar.test",
            name: "No Handle",
          });
        });

        it("refuses a user without a finished profile with 403", async () => {
          const req = createMockRequest({
            authorization: `Bearer ${generateToken(incompleteId)}`,
          });
          const res = createMockResponse();
          const next = vi.fn();

          await authenticate(ctx().serverConfig)(req, res, next);

          expect(res.statusCode).toBe(403);
          expect(res.body?.type).toBe(ErrorTypes.ProfileIncomplete);
          expect(next).not.toHaveBeenCalled();
        });

        it("lets them through on an onboarding route", async () => {
          const req = createMockRequest({
            authorization: `Bearer ${generateToken(incompleteId)}`,
          });
          const res = createMockResponse();
          const next = vi.fn();

          await authenticate(ctx().serverConfig, {
            allowIncompleteProfile: true,
          })(req, res, next);

          expect(req.user).toBe(incompleteId);
          expect(next).toHaveBeenCalled();
        });
      });

      it("handles case-sensitive Bearer prefix", async () => {
        const token = generateToken(userId);
        // Lowercase 'bearer' should fail
        const req = createMockRequest({ authorization: `bearer ${token}` });
        const res = createMockResponse();
        const next = vi.fn();

        await authenticate(ctx().serverConfig)(req, res, next);

        expect(res.statusCode).toBe(401);
        expect(res.body).toEqual({ message: "Cannot find JWT in header" });
        expect(next).not.toHaveBeenCalled();
      });
    });
  });
}

describe("authenticateSocket", () => {
  // App logins by token: the session a token is of, or none
  const createMockSessions = (shouldSucceed, sessionData = {}) => {
    const data = sessionData as Record<string, unknown>;
    return {
      byAccessTokenHash: vi.fn().mockImplementation(async () => ({
        success: true,
        value: (shouldSucceed as boolean)
          ? {
              id: "socket-session-id",
              userId: data.userId ?? "socket-user-id",
              appId: data.appId ?? "socket-app-id",
              scope: String(data.scope ?? "read write").split(" "),
              accessTokenExpiresAt:
                data.accessTokenExpiresAt ?? new Date(Date.now() + 3600000),
            }
          : null,
      })),
      update: vi.fn().mockResolvedValue({ success: true, value: undefined }),
    };
  };

  // Mock stores and app data. Every user has a finished profile unless listed.
  const createMockDeps = (
    shouldSucceed = true,
    users: Record<string, Record<string, unknown> | null> = {},
  ) => ({
    stores: {
      users: {
        getById: vi.fn().mockImplementation(async (id: string) => ({
          success: true,
          value:
            id in users
              ? users[id]
              : { id, handle: "someone", name: "Someone" },
        })),
        account: vi.fn().mockImplementation(async (id: string) => ({
          success: true,
          value: id in users ? users[id] : { id },
        })),
      },
    },
    appData: {
      acquire: vi.fn().mockImplementation(async () => {
        if (!shouldSucceed) {
          return {
            success: false,
            error: {
              type: ErrorTypes.Unspecified,
              message: "CollectionDB acquire failed",
            },
          };
        }
        return { success: true, value: {} }; // mock AppDb
      }),
    },
  });

  // Mock getDbName
  const mockGetDbName = (userId: string, appId: string) => `${userId}_${appId}`;

  // Mock socket object
  const createMockSocket = (token) => ({
    id: "mock-socket-id",
    handshake: {
      auth: {
        token,
      },
    },
    userId: undefined,
    appId: undefined,
    scope: undefined,
    accessTokenExpiresAt: undefined,
    changefeeds: undefined,
  });

  it("returns error when no token provided", async () => {
    const sessions = createMockSessions(true);
    const mockDeps = createMockDeps();
    const socket = createMockSocket(undefined);
    const next = vi.fn();

    await authenticateSocket(
      { ...mockDeps.stores, sessions } as unknown as BazaarStores,
      mockDeps.appData as unknown as AppData,
      mockGetDbName,
      86_400_000,
    )(socket, next);

    expect(next).toHaveBeenCalledWith(expect.any(Error));
    expect(next.mock.calls[0][0].message).toBe("No token provided");
  });

  it("returns error when token is empty string", async () => {
    const sessions = createMockSessions(true);
    const mockDeps = createMockDeps();
    const socket = createMockSocket("");
    const next = vi.fn();

    await authenticateSocket(
      { ...mockDeps.stores, sessions } as unknown as BazaarStores,
      mockDeps.appData as unknown as AppData,
      mockGetDbName,
      86_400_000,
    )(socket, next);

    expect(next).toHaveBeenCalledWith(expect.any(Error));
    expect(next.mock.calls[0][0].message).toBe("No token provided");
  });

  it("refuses an unknown app token, saying so", async () => {
    const sessions = createMockSessions(false);
    const mockDeps = createMockDeps();
    const socket = createMockSocket("valid-looking-token");
    const next = vi.fn();

    await authenticateSocket(
      { ...mockDeps.stores, sessions } as unknown as BazaarStores,
      mockDeps.appData as unknown as AppData,
      mockGetDbName,
      86_400_000,
    )(socket, next);

    expect(next.mock.calls[0][0].message).toBe(
      "Invalid token: unknown or expired",
    );
    expect(sessions.byAccessTokenHash).toHaveBeenCalled();
  });

  it("marks a failure on the server's side, so the SDK tries again", async () => {
    const sessions = {
      byAccessTokenHash: vi.fn().mockResolvedValue({
        success: false,
        error: { message: "DB down" },
      }),
    };
    const mockDeps = createMockDeps();
    const next = vi.fn();

    await authenticateSocket(
      { ...mockDeps.stores, sessions } as unknown as BazaarStores,
      mockDeps.appData as unknown as AppData,
      mockGetDbName,
      86_400_000,
    )(createMockSocket("token"), next);

    expect(next.mock.calls[0][0].data).toEqual({
      type: ErrorTypes.Unspecified,
    });
  });

  it("a failed look-up of the user is marked as the server's failure", async () => {
    const mockDeps = createMockDeps();
    mockDeps.stores.users.getById.mockResolvedValue({
      success: false,
      error: { type: "INTERNAL", message: "DB down" },
    });
    const next = vi.fn();

    await authenticateSocket(
      {
        ...mockDeps.stores,
        sessions: createMockSessions(true),
      } as unknown as BazaarStores,
      mockDeps.appData as unknown as AppData,
      mockGetDbName,
      86_400_000,
    )(createMockSocket("token"), next);

    expect(next.mock.calls[0][0]).toMatchObject({
      message: "DB down",
      data: { type: ErrorTypes.Unspecified },
    });
  });

  it("a refused token isn't marked as the server's failure", async () => {
    const mockDeps = createMockDeps();
    const next = vi.fn();

    await authenticateSocket(
      {
        ...mockDeps.stores,
        sessions: createMockSessions(false),
      } as unknown as BazaarStores,
      mockDeps.appData as unknown as AppData,
      mockGetDbName,
      86_400_000,
    )(createMockSocket("token"), next);

    expect(next.mock.calls[0][0].data).toBeUndefined();
  });

  it("calls appData.acquire for valid token", async () => {
    const sessions = createMockSessions(true, {
      userId: "user-123",
      appId: "app-456",
    });
    const mockDeps = createMockDeps();
    const socket = createMockSocket("valid-token");
    const next = vi.fn();

    await authenticateSocket(
      { ...mockDeps.stores, sessions } as unknown as BazaarStores,
      mockDeps.appData as unknown as AppData,
      mockGetDbName,
      86_400_000,
    )(socket, next);

    expect(mockDeps.appData.acquire).toHaveBeenCalledWith(
      "user-123_app-456",
      "mock-socket-id",
      { createFor: "user-123" },
    );
  });

  it("sets socket.userId, appId, scope, accessTokenExpiresAt for valid token", async () => {
    // Not due for extending: the socket ends with the login
    const expiresAt = new Date(Date.now() + 86_000_000);
    const sessions = createMockSessions(true, {
      userId: "user-123",
      appId: "app-456",
      scope: "read write delete",
      accessTokenExpiresAt: expiresAt,
    });
    const mockDeps = createMockDeps();
    const socket = createMockSocket("valid-token");
    const next = vi.fn();

    await authenticateSocket(
      { ...mockDeps.stores, sessions } as unknown as BazaarStores,
      mockDeps.appData as unknown as AppData,
      mockGetDbName,
      86_400_000,
    )(socket, next);

    expect(socket.userId).toBe("user-123");
    expect(socket.appId).toBe("app-456");
    expect(socket.scope).toEqual(["read", "write", "delete"]);
    expect(socket.accessTokenExpiresAt).toEqual(expiresAt);
  });

  it("initializes socket.changefeeds as empty object", async () => {
    const sessions = createMockSessions(true);
    const mockDeps = createMockDeps();
    const socket = createMockSocket("valid-token");
    const next = vi.fn();

    await authenticateSocket(
      { ...mockDeps.stores, sessions } as unknown as BazaarStores,
      mockDeps.appData as unknown as AppData,
      mockGetDbName,
      86_400_000,
    )(socket, next);

    expect(socket.changefeeds).toEqual({});
  });

  it("calls next() without error for valid authentication", async () => {
    const sessions = createMockSessions(true);
    const mockDeps = createMockDeps();
    const socket = createMockSocket("valid-token");
    const next = vi.fn();

    await authenticateSocket(
      { ...mockDeps.stores, sessions } as unknown as BazaarStores,
      mockDeps.appData as unknown as AppData,
      mockGetDbName,
      86_400_000,
    )(socket, next);

    expect(next).toHaveBeenCalledWith();
    expect(next).toHaveBeenCalledTimes(1);
  });

  it("handles scope with single value", async () => {
    const sessions = createMockSessions(true, {
      userId: "user-123",
      appId: "app-456",
      scope: "read",
    });
    const mockDeps = createMockDeps();
    const socket = createMockSocket("valid-token");
    const next = vi.fn();

    await authenticateSocket(
      { ...mockDeps.stores, sessions } as unknown as BazaarStores,
      mockDeps.appData as unknown as AppData,
      mockGetDbName,
      86_400_000,
    )(socket, next);

    expect(socket.scope).toEqual(["read"]);
  });

  it("returns error when appData.acquire fails", async () => {
    const sessions = createMockSessions(true);
    const mockDeps = createMockDeps(false);
    const socket = createMockSocket("valid-token");
    const next = vi.fn();

    await authenticateSocket(
      { ...mockDeps.stores, sessions } as unknown as BazaarStores,
      mockDeps.appData as unknown as AppData,
      mockGetDbName,
      86_400_000,
    )(socket, next);

    expect(next).toHaveBeenCalledWith(expect.any(Error));
    expect(next.mock.calls[0][0].message).toBe("CollectionDB acquire failed");
  });

  it("connects without an own DB this server doesn't keep", async () => {
    const mockDeps = createMockDeps();
    mockDeps.appData.acquire.mockResolvedValue({
      success: false,
      error: {
        type: ErrorTypes.DatabaseDoesNotExist,
        message: "Kept elsewhere",
      },
    });
    const next = vi.fn();

    await authenticateSocket(
      {
        ...mockDeps.stores,
        sessions: createMockSessions(true),
      } as unknown as BazaarStores,
      mockDeps.appData as unknown as AppData,
      mockGetDbName,
      86_400_000,
    )(createMockSocket("valid-token"), next);

    expect(next).toHaveBeenCalledWith();
  });

  it("refuses an incomplete profile before acquiring a database", async () => {
    const sessions = createMockSessions(true, { userId: "user-new" });
    const mockDeps = createMockDeps(true, {
      "user-new": { id: "user-new", name: "No Handle" },
    });
    const next = vi.fn();

    await authenticateSocket(
      { ...mockDeps.stores, sessions } as unknown as BazaarStores,
      mockDeps.appData as unknown as AppData,
      mockGetDbName,
      86_400_000,
    )(createMockSocket("valid-token"), next);

    expect(next.mock.calls[0][0].data).toEqual({
      type: ErrorTypes.ProfileIncomplete,
    });
    expect(mockDeps.appData.acquire).not.toHaveBeenCalled();
  });

  it("refuses a token whose user no longer exists", async () => {
    const sessions = createMockSessions(true, { userId: "user-gone" });
    const mockDeps = createMockDeps(true, { "user-gone": null });
    const next = vi.fn();

    await authenticateSocket(
      { ...mockDeps.stores, sessions } as unknown as BazaarStores,
      mockDeps.appData as unknown as AppData,
      mockGetDbName,
      86_400_000,
    )(createMockSocket("valid-token"), next);

    expect(next.mock.calls[0][0].message).toBe("User does not exist");
    expect(mockDeps.appData.acquire).not.toHaveBeenCalled();
  });
});

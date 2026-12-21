import "dotenv/config";
import {
  describe,
  it,
  expect,
  beforeEach,
  afterEach,
  beforeAll,
  afterAll,
} from "vitest";
import request from "supertest";

import { getTableDbCases, getDbCases } from "./helpers/db-cases.ts";
import { openTestDbs, type TestDbs, createAppDB } from "./helpers/context.ts";
import { migrateBazaar, migrateAuditDb } from "../db/lifecycle/migrate.ts";
import { collectionNames, auditTableNames, getDbName } from "../db/names.ts";
import { unwrap } from "../types/result.ts";
import type { TableDB } from "../db/table/types.ts";
import type { AuditLogRecord, AuditCategory } from "../types/db-records.ts";
import { createAuditLogger } from "../audit/logger.ts";
import type { AuditLogInput, AuditLogger } from "../audit/logger.ts";
import type { AuditLogConfig, ServerConfig } from "../types/config.ts";
import {
  categorizeSocketEvent,
  categorizeRestEvent,
} from "../audit/categories.ts";
import { resolveAuditRetention } from "../audit/retention.ts";
import type { BazaarStores } from "../bazaar/stores.ts";
import { server } from "../server.ts";
import { genAuthToken } from "../controllers/login.ts";
import { mockWatchdog } from "../utils/watchdog.ts";
import { mockEmail } from "../email/mock.ts";
import { envType } from "../utils/names.ts";
import { jwtPublicKey, jwtPrivateKey } from "./helpers/test-keys.ts";
import type { BlobStore } from "../blob/types.ts";
import { collectionInsertOne, collectionGetAll } from "../api/collection.ts";
import { collectionsCreate } from "../api/collections.ts";
import { permissionsCreate } from "../api/permissions.ts";
import type { ApiCallback, BazaarSocket } from "../types/api.ts";
import { bazaarDb } from "./helpers/bazaar-db.ts";

function defaultConfig(overrides?: Partial<AuditLogConfig>): AuditLogConfig {
  return {
    categories: ["mutation", "read", "ddl", "permission", "auth", "admin"],
    logFailures: true,
    internalRetentionDays: 90,
    cleanupIntervalMs: 6 * 60 * 60 * 1000,
    offloadIntervalMs: 60 * 60 * 1000,
    auditDbName: "audit",
    ...overrides,
  };
}

function baseInput(overrides?: Partial<AuditLogInput>): AuditLogInput {
  return {
    actorId: "user-1",
    source: "socket",
    event: "v1:collection:insertOne",
    category: "mutation",
    success: true,
    ...overrides,
  };
}

/** Wait for fire-and-forget async inserts to complete. */
const tick = () => new Promise((r) => setTimeout(r, 50));

/**
 * The audit rows once `arrived` holds, or after 2s. Logging is
 * fire-and-forget, and a fixed wait is too short on a slow Postgres.
 */
async function waitForAuditRows(
  tableDb: TableDB,
  arrived: (rows: AuditLogRecord[]) => boolean,
): Promise<AuditLogRecord[]> {
  const deadline = Date.now() + 2000;
  for (;;) {
    const rows = await getAllAuditRows(tableDb);
    if (arrived(rows) || Date.now() > deadline) return rows;
    await tick();
  }
}

async function getAllAuditRows(tableDb: TableDB): Promise<AuditLogRecord[]> {
  const result = await tableDb.query<AuditLogRecord>(
    auditTableNames.audit_logs,
  );
  return unwrap(result);
}

// ── Category classification tests (pure functions, no CollectionDB needed) ──

describe("categorizeSocketEvent", () => {
  it.each([
    ["v1:collection:insertOne", "mutation"],
    ["v1:collection:updateOne", "mutation"],
    ["v1:collection:replaceOne", "mutation"],
    ["v1:collection:deleteOne", "mutation"],
    ["v1:collection:deleteAll", "mutation"],
    ["v1:files:delete", "mutation"],
  ] as const)("%s → %s", (event, expected) => {
    expect(categorizeSocketEvent(event)).toBe(expected);
  });

  it.each([
    ["v1:collection:getOne", "read"],
    ["v1:collection:getAll", "read"],
    ["v1:files:getMetadata", "read"],
    ["v1:files:getUrl", "read"],
    ["v1:files:list", "read"],
  ] as const)("%s → %s", (event, expected) => {
    expect(categorizeSocketEvent(event)).toBe(expected);
  });

  it.each([
    ["v1:collections:create", "ddl"],
    ["v1:collections:drop", "ddl"],
    ["v1:collections:list", "ddl"],
    ["v1:tables:create", "ddl"],
    ["v1:tables:drop", "ddl"],
    ["v1:tables:list", "ddl"],
    ["v1:tables:describe", "ddl"],
    ["v1:tables:addColumn", "ddl"],
    ["v1:tables:removeColumn", "ddl"],
    ["v1:tables:renameColumn", "ddl"],
    ["v1:tables:alterColumn", "ddl"],
  ] as const)("%s → %s", (event, expected) => {
    expect(categorizeSocketEvent(event)).toBe(expected);
  });

  it.each([
    ["v1:permissions:create", "permission"],
    ["v1:permissions:delete", "permission"],
    ["v1:permissions:list", "permission"],
    ["v1:granted_permissions:list", "permission"],
    ["v1:links:create", "permission"],
    ["v1:links:delete", "permission"],
    ["v1:groups:create", "permission"],
    ["v1:groups:addMember", "permission"],
  ] as const)("%s → %s", (event, expected) => {
    expect(categorizeSocketEvent(event)).toBe(expected);
  });

  it.each([
    "v1:collection:subscribeOne",
    "v1:collection:subscribeAll",
    "v1:unsubscribe",
  ])("%s → null (not logged)", (event) => {
    expect(categorizeSocketEvent(event)).toBeNull();
  });
});

describe("categorizeRestEvent", () => {
  it.each([
    ["/auth/login", "auth"],
    ["/auth/callback", "auth"],
    ["/oauth2/authorize", "auth"],
  ] as const)("GET %s → %s", (path, expected) => {
    expect(categorizeRestEvent("GET", path)).toBe(expected);
  });

  it.each([
    ["POST", "/teams/create", "admin"],
    ["PUT", "/teams/123", "admin"],
    ["DELETE", "/organizations/456", "admin"],
  ] as const)("%s %s → %s", (method, path, expected) => {
    expect(categorizeRestEvent(method, path)).toBe(expected);
  });

  it.each([
    ["GET", "/teams/123", "read"],
    ["GET", "/organizations/456", "read"],
  ] as const)("%s %s → %s", (method, path, expected) => {
    expect(categorizeRestEvent(method, path)).toBe(expected);
  });

  it("POST on non-admin path → mutation", () => {
    expect(categorizeRestEvent("POST", "/apps")).toBe("mutation");
  });

  it("DELETE on non-admin path → mutation", () => {
    expect(categorizeRestEvent("DELETE", "/sessions/abc")).toBe("mutation");
  });

  it("GET on non-admin path → read", () => {
    expect(categorizeRestEvent("GET", "/apps")).toBe("read");
  });
});

// ── Logger + CollectionDB integration tests ──

const cases = getTableDbCases();

for (const t of cases) {
  describe(`Audit logging [${t.name}]`, () => {
    let dbs: TestDbs;
    let auditTableDb: TableDB;

    beforeEach(async () => {
      dbs = await openTestDbs(t.factory, t.factory, { auditDbName: "audit" });
      await migrateBazaar(dbs.bazaar);
      auditTableDb = dbs.auditDb!;
      expect(auditTableDb).toBeTruthy();
      await migrateAuditDb(auditTableDb);
    });

    afterEach(async () => {
      await dbs.reset();
    });

    // ── Logs arrive for each category ──

    describe("logs arrive in audit CollectionDB by category", () => {
      const categories: AuditCategory[] = [
        "mutation",
        "read",
        "ddl",
        "permission",
        "auth",
        "admin",
      ];

      for (const category of categories) {
        it(`logs ${category} events (user retention > 0)`, async () => {
          const config = defaultConfig({ categories: [category] });
          const logger = createAuditLogger(auditTableDb, config);

          logger.log(baseInput({ category }), 7);
          const rows = await waitForAuditRows(
            auditTableDb,
            (rows) => rows.length >= 2,
          );
          expect(rows.length).toBe(2);

          const internal = rows.find((r) => r.sink === "internal");
          const user = rows.find((r) => r.sink === "user");

          expect(internal).toBeTruthy();
          expect(internal!.category).toBe(category);
          expect(internal!.retentionDays).toBe(90);
          expect(internal!.actorId).toBe("user-1");

          expect(user).toBeTruthy();
          expect(user!.category).toBe(category);
          expect(user!.retentionDays).toBe(7);
        });

        it(`logs ${category} events (user retention = 0, internal only)`, async () => {
          const config = defaultConfig({ categories: [category] });
          const logger = createAuditLogger(auditTableDb, config);

          logger.log(baseInput({ category }), 0);
          const rows = await waitForAuditRows(
            auditTableDb,
            (rows) => rows.length >= 1,
          );
          expect(rows.length).toBe(1);
          expect(rows[0].sink).toBe("internal");
        });
      }
    });

    // ── Source field correctness ──

    describe("source field", () => {
      for (const source of ["socket", "rest", "sdk-rest"] as const) {
        it(`records source=${source}`, async () => {
          const config = defaultConfig();
          const logger = createAuditLogger(auditTableDb, config);

          logger.log(baseInput({ source }), 7);
          const rows = await waitForAuditRows(
            auditTableDb,
            (rows) => rows.length >= 2,
          );
          expect(rows.length).toBe(2);
          for (const row of rows) {
            expect(row.source).toBe(source);
          }
        });
      }
    });

    // ── Category filtering ──

    describe("category filtering", () => {
      it("only logs categories listed in config", async () => {
        const config = defaultConfig({ categories: ["mutation"] });
        const logger = createAuditLogger(auditTableDb, config);

        // This should be ignored
        logger.log(baseInput({ category: "read" }), 7);
        await tick();

        let rows = await getAllAuditRows(auditTableDb);
        expect(rows.length).toBe(0);

        // This should be logged
        logger.log(baseInput({ category: "mutation" }), 7);
        rows = await waitForAuditRows(auditTableDb, (rows) => rows.length >= 2);
        expect(rows.length).toBe(2);
      });
    });

    // ── Failure logging ──

    describe("failure logging", () => {
      it("logs failures when logFailures=true", async () => {
        const config = defaultConfig({ logFailures: true });
        const logger = createAuditLogger(auditTableDb, config);

        logger.log(baseInput({ success: false, errorType: "HTTP_403" }), 7);
        const rows = await waitForAuditRows(
          auditTableDb,
          (rows) => rows.length >= 2,
        );
        expect(rows.length).toBe(2);
        for (const row of rows) {
          expect(row.success).toBe(false);
          expect(row.errorType).toBe("HTTP_403");
        }
      });

      it("skips failures when logFailures=false", async () => {
        const config = defaultConfig({ logFailures: false });
        const logger = createAuditLogger(auditTableDb, config);

        logger.log(baseInput({ success: false }), 7);
        await tick();

        const rows = await getAllAuditRows(auditTableDb);
        expect(rows.length).toBe(0);
      });

      it("still logs successes when logFailures=false", async () => {
        const config = defaultConfig({ logFailures: false });
        const logger = createAuditLogger(auditTableDb, config);

        logger.log(baseInput({ success: true }), 7);
        const rows = await waitForAuditRows(
          auditTableDb,
          (rows) => rows.length >= 2,
        );
        expect(rows.length).toBe(2);
      });
    });

    // ── Dual sink correctness ──

    describe("dual sink", () => {
      it("creates 2 rows (internal + user) when retention > 0", async () => {
        const config = defaultConfig({ internalRetentionDays: 90 });
        const logger = createAuditLogger(auditTableDb, config);

        logger.log(baseInput(), 7);
        const rows = await waitForAuditRows(
          auditTableDb,
          (rows) => rows.length >= 2,
        );
        expect(rows.length).toBe(2);

        const internal = rows.find((r) => r.sink === "internal")!;
        const user = rows.find((r) => r.sink === "user")!;

        expect(internal.retentionDays).toBe(90);
        expect(internal.offloaded).toBe(false);

        expect(user.retentionDays).toBe(7);
        expect(user.offloaded).toBe(false);
      });

      it("creates 1 row (internal only) when retention = 0", async () => {
        const config = defaultConfig({ internalRetentionDays: 90 });
        const logger = createAuditLogger(auditTableDb, config);

        logger.log(baseInput(), 0);
        const rows = await waitForAuditRows(
          auditTableDb,
          (rows) => rows.length >= 1,
        );
        expect(rows.length).toBe(1);
        expect(rows[0].sink).toBe("internal");
        expect(rows[0].retentionDays).toBe(90);
      });
    });

    // ── Field correctness ──

    describe("field correctness", () => {
      it("stores all provided fields", async () => {
        const config = defaultConfig();
        const logger = createAuditLogger(auditTableDb, config);

        logger.log(
          {
            actorId: "actor-123",
            actorIp: "192.168.1.1",
            appId: "app-xyz",
            ownerId: "owner-456",
            orgId: "org-789",
            source: "rest",
            event: "POST /api/v1/apps",
            category: "mutation",
            collectionName: "items",
            docId: "doc-abc",
            success: true,
            metadata: { extra: "data" },
          },
          30,
        );
        const rows = await waitForAuditRows(
          auditTableDb,
          (rows) => rows.length >= 2,
        );
        const user = rows.find((r) => r.sink === "user")!;

        expect(user.actorId).toBe("actor-123");
        expect(user.actorIp).toBe("192.168.1.1");
        expect(user.appId).toBe("app-xyz");
        expect(user.ownerId).toBe("owner-456");
        expect(user.orgId).toBe("org-789");
        expect(user.source).toBe("rest");
        expect(user.event).toBe("POST /api/v1/apps");
        expect(user.category).toBe("mutation");
        expect(user.collectionName).toBe("items");
        expect(user.docId).toBe("doc-abc");
        expect(user.success).toBe(true);
        expect(user.ts).toBeTruthy();
        expect(user.retentionDays).toBe(30);
      });

      it("stores null for omitted optional fields", async () => {
        const config = defaultConfig();
        const logger = createAuditLogger(auditTableDb, config);

        logger.log(baseInput(), 7);
        const rows = await waitForAuditRows(
          auditTableDb,
          (rows) => rows.length >= 2,
        );
        const row = rows[0];
        expect(row.actorIp).toBeNull();
        expect(row.appId).toBeNull();
        expect(row.ownerId).toBeNull();
        expect(row.orgId).toBeNull();
        expect(row.collectionName).toBeNull();
        expect(row.docId).toBeNull();
        expect(row.errorType).toBeNull();
        expect(row.metadata).toBeNull();
      });
    });
  });
}

// ── API integration tests ──

function createMockBlobStore(): BlobStore {
  const store = new Map<string, { data: Buffer; contentType: string }>();
  return {
    async put(key: string, data: Buffer, contentType: string) {
      store.set(key, { data, contentType });
    },
    async get(key: string) {
      return store.get(key) ?? null;
    },
    async delete(key: string) {
      store.delete(key);
    },
    async exists(key: string) {
      return store.has(key);
    },
  };
}

/**
 * Simulate the socket audit middleware from server/routes/api.ts lines 130-175.
 * Wraps the callback to capture success/failure and log to audit CollectionDB.
 */
function applySocketAuditMiddleware(
  auditLogger: AuditLogger,
  auditCategories: AuditCategory[],
  stores: BazaarStores,
  socket: { userId: string; appId: string },
  packet: [string, Record<string, unknown> | undefined, ApiCallback],
): void {
  const [event, payload, originalCallback] = packet;
  const category = categorizeSocketEvent(event);
  if (!category || !auditCategories.includes(category)) {
    return;
  }

  packet[2] = ((response: Parameters<ApiCallback>[0]) => {
    const success = !response.error;
    void resolveAuditRetention(
      stores,
      socket.userId,
      payload?.ownerId as string | undefined,
    )
      .then((planInfo) => {
        if (!planInfo.shouldLog) return;
        auditLogger.log(
          {
            actorId: socket.userId,
            appId: socket.appId,
            ownerId: payload?.ownerId as string | undefined,
            orgId: planInfo.orgId,
            source: "socket",
            event,
            category,
            collectionName:
              (payload?.collectionName as string) ??
              (payload?.tableName as string),
            docId: payload?.docId as string | undefined,
            success,
            errorType: response.error?.type?.toString(),
          },
          planInfo.userRetentionDays,
        );
      })
      .catch(() => {});
    originalCallback(response);
  }) as ApiCallback;
}

// ── REST API audit integration ──

for (const { factory, name } of getDbCases())
  describe(`REST API → audit log – ${name}`, () => {
    let dbs: TestDbs;
    let auditTableDb: TableDB;
    let httpServer: ReturnType<typeof server>;

    const proUserId = "audit-int-rest-pro";
    const freeUserId = "audit-int-rest-free";

    beforeAll(async () => {
      dbs = await openTestDbs(factory, factory, { auditDbName: "audit" });
      await migrateBazaar(dbs.bazaar);
      auditTableDb = dbs.auditDb!;
      expect(auditTableDb).toBeTruthy();
      await migrateAuditDb(auditTableDb);

      const auditConfig = defaultConfig();
      const auditLogger = createAuditLogger(auditTableDb, auditConfig);

      // Insert pro user
      unwrap(
        await bazaarDb(dbs).insertOne(collectionNames.users, {
          id: proUserId,
          email: "audit-rest-pro@test.com",
          handle: "auditrestpro",
          name: "Audit REST Pro",
        }),
      );

      // Insert free user
      unwrap(
        await bazaarDb(dbs).insertOne(collectionNames.users, {
          id: freeUserId,
          email: "audit-rest-free@test.com",
          handle: "auditrestfree",
          name: "Audit REST Free",
        }),
      );

      httpServer = server({
        env: envType.test,
        stores: dbs.stores,
        appData: dbs.appData,
        auditDb: dbs.auditDb,
        watchdog: mockWatchdog(),
        email: mockEmail,
        jwtPublicKey,
        jwtPrivateKey,
        frontendDir: "./",
        version: "test",
        getDataLocation: async (_opts) => undefined,
        blobStore: createMockBlobStore(),
        auditLog: auditConfig,
        auditLogger,
      } as unknown as ServerConfig);
    });

    afterAll(async () => {
      if (httpServer != null) httpServer.close();
      await dbs.reset();
    });

    it("GET /api/v1/apps → read audit entry", async () => {
      const token = genAuthToken(proUserId, jwtPrivateKey);
      const res = await request(httpServer)
        .get("/api/v1/apps")
        .set("Authorization", `Bearer ${token}`);

      expect(res.status).toBe(200);
      // The user sink's row is written last
      const rows = await waitForAuditRows(auditTableDb, (rows) =>
        rows.some(
          (r) =>
            r.category === "read" &&
            r.actorId === proUserId &&
            r.sink === "user",
        ),
      );
      const readRows = rows.filter(
        (r) => r.category === "read" && r.actorId === proUserId,
      );
      expect(readRows.length).toBeGreaterThanOrEqual(1);

      const row = readRows[0];
      expect(row.source).toBe("rest");
      expect(row.category).toBe("read");
      expect(row.success).toBe(true);
      expect(row.actorId).toBe(proUserId);
      expect(row.event).toContain("GET");
      expect(row.event).toContain("/apps");
    });

    it("POST /api/v1/apps → mutation audit entry", async () => {
      const token = genAuthToken(proUserId, jwtPrivateKey);

      // Clear existing rows by reading current count
      const before = await getAllAuditRows(auditTableDb);
      const beforeCount = before.length;

      const res = await request(httpServer)
        .post("/api/v1/apps")
        .set("Authorization", `Bearer ${token}`)
        .send({
          name: "Audit Test App",
          url: "http://audit-test.local",
          redirectUris: ["https://audit-test.local"],
        });

      expect(res.status).toBe(201);
      const after = await waitForAuditRows(auditTableDb, (rows) =>
        rows
          .slice(beforeCount)
          .some(
            (r) =>
              r.category === "mutation" &&
              r.actorId === proUserId &&
              r.sink === "user",
          ),
      );
      const newRows = after.slice(beforeCount);
      const mutationRows = newRows.filter(
        (r) => r.category === "mutation" && r.actorId === proUserId,
      );
      expect(mutationRows.length).toBeGreaterThanOrEqual(1);

      const row = mutationRows[0];
      expect(row.source).toBe("rest");
      expect(row.category).toBe("mutation");
      expect(row.success).toBe(true);
      expect(row.event).toContain("POST");
      expect(row.event).toContain("/apps");
    });

    it("unauthenticated request → no audit entry", async () => {
      const before = await getAllAuditRows(auditTableDb);
      const beforeCount = before.length;

      const res = await request(httpServer).get("/api/v1/apps");
      expect(res.status).toBe(401);
      await tick();

      const after = await getAllAuditRows(auditTableDb);
      // No new rows: audit middleware skips when req.user is null
      expect(after.length).toBe(beforeCount);
    });

    it("4xx response → audit entry with success=false and errorType", async () => {
      const token = genAuthToken(proUserId, jwtPrivateKey);
      const before = await getAllAuditRows(auditTableDb);
      const beforeCount = before.length;

      // POST with invalid body to trigger a 400
      const res = await request(httpServer)
        .post("/api/v1/apps")
        .set("Authorization", `Bearer ${token}`)
        .send({ name: 123 }); // invalid name type

      expect(res.status).toBeGreaterThanOrEqual(400);
      const after = await waitForAuditRows(auditTableDb, (rows) =>
        rows
          .slice(beforeCount)
          .some((r) => r.actorId === proUserId && !r.success),
      );
      const newRows = after
        .slice(beforeCount)
        .filter((r) => r.actorId === proUserId && !r.success);
      expect(newRows.length).toBeGreaterThanOrEqual(1);

      const row = newRows[0];
      expect(row.success).toBe(false);
      expect(row.errorType).toMatch(/^HTTP_4/);
    });
  });

// ── Socket API audit integration (middleware simulation) ──

for (const singleCase of getDbCases())
  describe(`Socket API → audit log (middleware simulation) – ${singleCase.name}`, () => {
    let dbs: TestDbs;
    let auditTableDb: TableDB;
    let auditLogger: AuditLogger;
    let auditConfig: AuditLogConfig;

    const userId = "audit-int-sock-pro";
    const appId = "audit-sock-app";

    beforeEach(async () => {
      dbs = await openTestDbs(singleCase.factory, singleCase.factory, {
        auditDbName: "audit",
      });
      await migrateBazaar(dbs.bazaar);
      auditTableDb = dbs.auditDb!;
      expect(auditTableDb).toBeTruthy();
      await migrateAuditDb(auditTableDb);

      auditConfig = defaultConfig();
      auditLogger = createAuditLogger(auditTableDb, auditConfig);

      // Create pro user
      unwrap(
        await bazaarDb(dbs).insertOne(collectionNames.users, {
          id: userId,
          email: "audit-sock@test.com",
          handle: "auditsock",
          name: "Audit Socket Pro",
        }),
      );

      // Create user-owned team (needed for CollectionDB access)
      unwrap(
        await bazaarDb(dbs).insertOne(collectionNames.teams, {
          id: userId,
          name: "Me",
          ownerType: "user",
          ownerId: userId,
          primary: true,
          admins: [userId],
          members: [],
          requests: [],
          invites: [],
        }),
      );

      // Create app CollectionDB and a collection
      const appDb = await createAppDB(dbs, getDbName(userId, appId), userId);
      unwrap(await appDb.schema.createCollection("items"));
    });

    afterEach(async () => {
      await dbs.reset();
    });

    it("successful mutation → audit entry with source=socket", async () => {
      const mockSocket = { userId, appId };
      const payload: Record<string, unknown> = {
        collectionName: "items",
        doc: { id: "doc-1", value: "hello" },
      };

      const callback: ApiCallback = () => {};
      const packet: [string, Record<string, unknown>, ApiCallback] = [
        "v1:collection:insertOne",
        payload,
        callback,
      ];

      applySocketAuditMiddleware(
        auditLogger,
        auditConfig.categories,
        dbs.stores,
        mockSocket,
        packet,
      );

      // Call the handler through the wrapped callback
      await collectionInsertOne({
        env: envType.test,
        stores: dbs.stores,
        appData: dbs.appData,
        watchdog: mockWatchdog(),
        email: mockEmail,
        jwtPublicKey,
        jwtPrivateKey,
      } as unknown as ServerConfig).call(
        mockSocket as unknown as BazaarSocket,
        payload,
        packet[2], // wrapped callback
      );

      const rows = await waitForAuditRows(auditTableDb, (rows) =>
        rows.some((r) => r.category === "mutation" && r.actorId === userId),
      );
      const mutationRows = rows.filter(
        (r) => r.category === "mutation" && r.actorId === userId,
      );
      expect(mutationRows.length).toBeGreaterThanOrEqual(1);

      const row = mutationRows[0];
      expect(row.source).toBe("socket");
      expect(row.event).toBe("v1:collection:insertOne");
      expect(row.category).toBe("mutation");
      expect(row.collectionName).toBe("items");
      expect(row.appId).toBe(appId);
      expect(row.success).toBe(true);
      expect(row.actorId).toBe(userId);
    });

    it("failed socket event → audit entry with success=false", async () => {
      const mockSocket = { userId, appId };
      const payload: Record<string, unknown> = {
        collectionName: "nonexistent_collection",
        doc: { id: "doc-1", value: "hello" },
      };

      const packet: [string, Record<string, unknown>, ApiCallback] = [
        "v1:collection:insertOne",
        payload,
        () => {},
      ];

      applySocketAuditMiddleware(
        auditLogger,
        auditConfig.categories,
        dbs.stores,
        mockSocket,
        packet,
      );

      await collectionInsertOne({
        env: envType.test,
        stores: dbs.stores,
        appData: dbs.appData,
        watchdog: mockWatchdog(),
        email: mockEmail,
        jwtPublicKey,
        jwtPrivateKey,
      } as unknown as ServerConfig).call(
        mockSocket as unknown as BazaarSocket,
        payload,
        packet[2],
      );

      const rows = await waitForAuditRows(auditTableDb, (rows) =>
        rows.some((r) => r.actorId === userId && r.success === false),
      );
      const failRows = rows.filter(
        (r) => r.actorId === userId && r.success === false,
      );
      expect(failRows.length).toBeGreaterThanOrEqual(1);
      expect(failRows[0].errorType).toBeTruthy();
    });

    it("subscription event → not logged", async () => {
      const mockSocket = { userId, appId };
      const packet: [string, Record<string, unknown>, ApiCallback] = [
        "v1:collection:subscribeOne",
        { collectionName: "items", docId: "doc-1" },
        () => {},
      ];

      applySocketAuditMiddleware(
        auditLogger,
        auditConfig.categories,
        dbs.stores,
        mockSocket,
        packet,
      );

      // The callback should NOT have been wrapped (category is null)
      // Invoke it and confirm no audit rows
      packet[2]({ message: "ok" });
      await tick();

      const rows = await getAllAuditRows(auditTableDb);
      expect(rows.length).toBe(0);
    });

    it("DDL event → audit entry with category=ddl", async () => {
      const mockSocket = { userId, appId };
      const payload: Record<string, unknown> = {
        collectionName: "new_collection",
      };
      const packet: [string, Record<string, unknown>, ApiCallback] = [
        "v1:collections:create",
        payload,
        () => {},
      ];

      applySocketAuditMiddleware(
        auditLogger,
        auditConfig.categories,
        dbs.stores,
        mockSocket,
        packet,
      );

      await collectionsCreate({
        env: envType.test,
        stores: dbs.stores,
        appData: dbs.appData,
        watchdog: mockWatchdog(),
        email: mockEmail,
        jwtPublicKey,
        jwtPrivateKey,
      } as unknown as ServerConfig).call(
        mockSocket as unknown as BazaarSocket,
        payload,
        packet[2],
      );

      const rows = await waitForAuditRows(auditTableDb, (rows) =>
        rows.some((r) => r.category === "ddl" && r.actorId === userId),
      );
      const ddlRows = rows.filter(
        (r) => r.category === "ddl" && r.actorId === userId,
      );
      expect(ddlRows.length).toBeGreaterThanOrEqual(1);
      expect(ddlRows[0].event).toBe("v1:collections:create");
      expect(ddlRows[0].source).toBe("socket");
    });

    it("permission event → audit entry with category=permission", async () => {
      const mockSocket = { userId, appId };
      const payload: Record<string, unknown> = {
        permission: {
          collectionName: "items",
          granteeType: "any",
          types: ["read"],
        },
      };
      const packet: [string, Record<string, unknown>, ApiCallback] = [
        "v1:permissions:create",
        payload,
        () => {},
      ];

      applySocketAuditMiddleware(
        auditLogger,
        auditConfig.categories,
        dbs.stores,
        mockSocket,
        packet,
      );

      await permissionsCreate({
        env: envType.test,
        stores: dbs.stores,
        appData: dbs.appData,
        watchdog: mockWatchdog(),
        email: mockEmail,
        jwtPublicKey,
        jwtPrivateKey,
      } as unknown as ServerConfig).call(
        mockSocket as unknown as BazaarSocket,
        payload,
        packet[2],
      );

      const rows = await waitForAuditRows(auditTableDb, (rows) =>
        rows.some((r) => r.category === "permission" && r.actorId === userId),
      );
      const permRows = rows.filter(
        (r) => r.category === "permission" && r.actorId === userId,
      );
      expect(permRows.length).toBeGreaterThanOrEqual(1);
      expect(permRows[0].event).toBe("v1:permissions:create");
      expect(permRows[0].source).toBe("socket");
    });

    it("category not in config → not logged", async () => {
      // Create logger with only "mutation" category
      const restrictedConfig = defaultConfig({ categories: ["mutation"] });
      const restrictedLogger = createAuditLogger(
        auditTableDb,
        restrictedConfig,
      );

      const mockSocket = { userId, appId };
      const payload: Record<string, unknown> = {
        collectionName: "items",
      };
      const packet: [string, Record<string, unknown>, ApiCallback] = [
        "v1:collection:getAll",
        payload,
        () => {},
      ];

      applySocketAuditMiddleware(
        restrictedLogger,
        restrictedConfig.categories,
        dbs.stores,
        mockSocket,
        packet,
      );

      // "read" category should be skipped since only "mutation" is configured
      await collectionGetAll({
        env: envType.test,
        stores: dbs.stores,
        appData: dbs.appData,
        watchdog: mockWatchdog(),
        email: mockEmail,
        jwtPublicKey,
        jwtPrivateKey,
      } as unknown as ServerConfig).call(
        mockSocket as unknown as BazaarSocket,
        payload,
        packet[2],
      );

      await tick();

      const rows = await getAllAuditRows(auditTableDb);
      expect(rows.length).toBe(0);
    });
  });

import request from "supertest";
import type http from "http";

import { getDbCases } from "./helpers/db-cases.ts";
import { useTestContext, createAppDB } from "./helpers/context.ts";
import { collectionNames, getDbName } from "../db/names.ts";
import { unwrap } from "../types/result.ts";
import { server } from "../server.ts";
import { genAuthToken } from "../controllers/login.ts";
import { ioEvents } from "../routes/api.ts";
import {
  apiCallOwner,
  createApiUsage,
  monthTotals,
  usageMonth,
} from "../utils/api-usage.ts";
import { createBytesServed } from "../utils/bytes-served.ts";
import type { ApiCallback, BazaarSocket } from "../types/api.ts";
import type { ServerConfig } from "../types/config.ts";
import type { ApiUsageSummary } from "../types/api-responses.ts";

for (const { factory, name } of getDbCases()) {
  describe(name, () => {
    const me = "11111111-1111-4111-8111-111111111111";
    const other = "22222222-2222-4222-8222-222222222222";
    const orgId = "33333333-3333-4333-8333-333333333333";
    const appId = "usage-app";

    function team(id: string, fields: Record<string, unknown>) {
      return {
        id,
        admins: [],
        members: [],
        requests: [],
        invites: [],
        createdAt: new Date().toISOString(),
        ...fields,
      };
    }

    describe("apiCallOwner", () => {
      it.each([
        ["v1:collection:getAll", {}, false, me],
        ["v1:table:insertOne", { ownerId: orgId }, false, orgId],
        ["v1:files:list", { ownerId: "" }, false, me],
        ["v1:createContext", { ownerId: appId }, false, appId],
        ["v1:collection:getAll", { ownerId: orgId }, true, null],
        ["v1:contacts:list", {}, false, null],
        ["v1:products:create", { ownerId: orgId }, false, null],
        ["v1:collection:unsubscribe", "handle", false, me],
      ])("%s %j failed=%s → %s", (event, payload, failed, expected) => {
        expect(apiCallOwner(event, me, payload, failed)).toBe(expected);
      });
    });

    describe("monthTotals", () => {
      const now = new Date("2026-03-31T12:00:00Z");

      it("sums each month, newest first, across years and through gaps", () => {
        expect(
          monthTotals(
            [
              { month: "2025-12", count: 4 },
              { month: "2026-03", count: 1 },
              { month: "2026-03", count: 2 },
              { month: "2026-01", count: 5 },
            ],
            now,
          ),
        ).toEqual([
          { month: "2026-03", total: 3 },
          { month: "2026-02", total: 0 },
          { month: "2026-01", total: 5 },
          { month: "2025-12", total: 4 },
        ]);
      });

      it("is just this month at 0 without rows", () => {
        expect(monthTotals([], now)).toEqual([{ month: "2026-03", total: 0 }]);
      });
    });

    describe("API usage", () => {
      const ctx = useTestContext({ factory });

      beforeEach(async () => {
        const { db } = ctx();
        unwrap(
          await db.insertOne(collectionNames.users, {
            id: me,
            handle: "me",
            name: "Me",
            email: "me@example.com",
          }),
        );
        unwrap(
          await db.insertOne(collectionNames.users, {
            id: other,
            handle: "other",
            name: "Olga",
            email: "other@example.com",
          }),
        );
        unwrap(
          await db.insertOne(collectionNames.teams, {
            ...team(me, { name: "Me", ownerType: "user", ownerId: me }),
            primary: true,
            admins: [me],
          }),
        );
        unwrap(
          await db.insertOne(collectionNames.teams, {
            ...team(other, { name: "Olga", ownerType: "user", ownerId: other }),
            primary: true,
            admins: [other],
          }),
        );
        unwrap(
          await db.insertOne(collectionNames.organizations, {
            id: orgId,
            handle: "acme",
            name: "Acme",
          }),
        );
        unwrap(
          await db.insertOne(
            collectionNames.teams,
            team(orgId, {
              name: "Acme",
              ownerType: "org",
              ownerId: orgId,
              primary: true,
              members: [me],
            }),
          ),
        );
        unwrap(
          await db.insertOne(
            collectionNames.teams,
            team("sales-team", {
              name: "Sales",
              ownerType: "org",
              ownerId: orgId,
              primary: false,
            }),
          ),
        );
        unwrap(
          await db.insertOne(
            collectionNames.teams,
            team(appId, {
              name: "Usage App",
              ownerType: "user",
              ownerId: other,
              primary: false,
              kind: "app",
            }),
          ),
        );
        unwrap(
          await db.insertOne(collectionNames.apps, {
            id: appId,
            ownerId: other,
            name: "Usage App",
            url: "http://localhost:5199",
            redirectUris: [],
          }),
        );
      });

      it("adds counts across flushes and keeps contexts apart", async () => {
        const { dbs } = ctx();
        const usage = createApiUsage(dbs.stores);
        usage.record(me, appId, me);
        usage.record(me, appId, me);
        usage.record(me, appId, null);
        await usage.flush();
        usage.record(me, appId, me);
        await usage.flush();

        const rows = unwrap(await dbs.stores.apiUsage.of(me));
        const byOwner = Object.fromEntries(
          rows.map((r) => [r.ownerId ?? null, r.count]),
        );
        expect(byOwner).toEqual({ [me]: 3, null: 1 });
        expect(rows.every((r) => r.month === usageMonth())).toBe(true);
      });

      it("stamps each flush that adds calls as the row's lastAt", async () => {
        const { dbs } = ctx();
        const usage = createApiUsage(dbs.stores);
        const before = Date.now();
        usage.record(other, appId, other);
        await usage.flush();
        const [first] = unwrap(await dbs.stores.apiUsage.of(other));
        const firstAt = new Date(first!.lastAt!).getTime();
        expect(firstAt).toBeGreaterThanOrEqual(before);

        await new Promise((r) => setTimeout(r, 5));
        usage.record(other, appId, other);
        await usage.flush();
        const [second] = unwrap(await dbs.stores.apiUsage.of(other));
        expect(second!.count).toBe(2);
        expect(new Date(second!.lastAt!).getTime()).toBeGreaterThan(firstAt);
      });

      it("counts socket calls through the real middleware, failed ones without an owner", async () => {
        const { dbs, serverConfig } = ctx();
        const usage = createApiUsage(dbs.stores);
        const config = { ...serverConfig, apiUsage: usage } as ServerConfig;
        await createAppDB(dbs, getDbName(me, appId), me);

        // A socket that keeps what ioEvents registers
        const middlewares: ((p: unknown[], next: () => void) => void)[] = [];
        const handlers: Record<
          string,
          (payload: unknown, cb: ApiCallback) => unknown
        > = {};
        const socket = {
          id: "socket-1",
          userId: me,
          appId,
          changefeeds: {},
          join: () => {},
          use: (fn: (p: unknown[], next: () => void) => void) =>
            middlewares.push(fn),
          on: (
            event: string,
            fn: (payload: unknown, cb: ApiCallback) => unknown,
          ) => (handlers[event] = fn),
        };
        ioEvents(config)(socket as unknown as BazaarSocket);

        async function emit(event: string, payload: unknown) {
          const packet: unknown[] = [event, payload];
          let response: Parameters<ApiCallback>[0] | undefined;
          await new Promise<void>((resolve) => {
            packet[2] = ((r) => {
              response = r;
              resolve();
            }) as ApiCallback;
            let i = 0;
            const next = () => {
              const mw = middlewares[i++];
              if (mw) mw(packet, next);
              else
                void handlers[event]!.call(
                  socket,
                  packet[1],
                  packet[2] as ApiCallback,
                );
            };
            next();
          });
          return response!;
        }

        expect(
          (await emit("v1:collections:create", { collectionName: "notes" }))
            .error,
        ).toBeUndefined();
        expect(
          (await emit("v1:collection:getAll", { collectionName: "notes" }))
            .error,
        ).toBeUndefined();
        // The org's DB grants me nothing
        const denied = await emit("v1:collection:getAll", {
          collectionName: "notes",
          ownerId: orgId,
        });
        expect(denied.error).toBeDefined();
        await emit("v1:contacts:list", {});
        await usage.flush();

        const rows = unwrap(await dbs.stores.apiUsage.of(me));
        const byOwner = Object.fromEntries(
          rows.map((r) => [r.ownerId ?? null, r.count]),
        );
        expect(byOwner).toEqual({ [me]: 2, null: 2 });
        expect(rows.every((r) => r.appId === appId)).toBe(true);
      });

      describe("GET /api/v1/users/api-usage", () => {
        let app: http.Server;
        afterEach(() => app?.close());

        it("puts a context's downloads with its calls", async () => {
          const { dbs, serverConfig } = ctx();
          const usage = createApiUsage(dbs.stores);
          const served = createBytesServed(dbs.stores);
          usage.record(me, appId, other);
          usage.record(me, appId, other);
          usage.record(me, appId, me);
          served.record(me, other, appId, 500);
          await Promise.all([usage.flush(), served.flush()]);

          const sc = serverConfig as Record<string, unknown>;
          sc.frontendDir = "./";
          app = server(serverConfig);
          const res = await request(app)
            .get("/api/v1/users/api-usage")
            .set(
              "Authorization",
              `Bearer ${genAuthToken(me, serverConfig.jwtPrivateKey)}`,
            );
          const body = res.body as ApiUsageSummary;
          expect(
            body.contexts.map((c) => [c.kind, c.count, c.downloadBytes]),
          ).toEqual([
            ["user", 2, 500],
            ["own", 1, 0],
          ]);
        });

        describe("past months", () => {
          const thisMonth = usageMonth();
          const monthsAgo = (n: number) => {
            const d = new Date();
            d.setUTCDate(1);
            d.setUTCMonth(d.getUTCMonth() - n);
            return usageMonth(d);
          };

          async function get(query: string, userId = me) {
            const { serverConfig } = ctx();
            const sc = serverConfig as Record<string, unknown>;
            sc.frontendDir = "./";
            app = server(serverConfig);
            return request(app)
              .get(`/api/v1/users/api-usage${query}`)
              .set(
                "Authorization",
                `Bearer ${genAuthToken(userId, serverConfig.jwtPrivateKey)}`,
              );
          }

          beforeEach(async () => {
            const { apiUsage } = ctx().dbs.stores;
            for (const [userId, month, count] of [
              [me, thisMonth, 3],
              [me, monthsAgo(2), 8],
              [other, monthsAgo(4), 50],
            ] as const) {
              unwrap(
                await apiUsage.add({
                  id: `${userId}_${month}_${appId}_`,
                  userId,
                  month,
                  appId,
                  count,
                }),
              );
            }
          });

          it("lists your months with gaps at 0, not anyone else's", async () => {
            const res = await get("");
            const body = res.body as ApiUsageSummary;
            expect(body.month).toBe(thisMonth);
            expect(body.total).toBe(3);
            expect(body.months).toEqual([
              { month: thisMonth, total: 3, downloadBytes: 0 },
              { month: monthsAgo(1), total: 0, downloadBytes: 0 },
              { month: monthsAgo(2), total: 8, downloadBytes: 0 },
            ]);
          });

          it("breaks down the month asked for", async () => {
            const res = await get(`?month=${monthsAgo(2)}`);
            const body = res.body as ApiUsageSummary;
            expect(body.month).toBe(monthsAgo(2));
            expect(body.total).toBe(8);
            expect(body.contexts.map((c) => [c.appName, c.count])).toEqual([
              ["Usage App", 8],
            ]);
            expect(body.months).toHaveLength(3);
          });

          it("refuses a month that isn't YYYY-MM", async () => {
            const res = await get("?month=2026-13");
            expect(res.status).toBe(400);
            expect((res.body as { message: string }).message).toContain(
              "month",
            );
          });
        });
      });
    });
  });
}

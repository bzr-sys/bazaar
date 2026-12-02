import { getSqliteDbFactory } from "../db/factory/sqlite.ts";
import { useTestContext, createAppDB } from "./helpers/context.ts";
import { seedUserWithTeam } from "./helpers/seed.ts";
import { getDbName } from "../db/names.ts";
import { ioEvents } from "../routes/api.ts";
import { ErrorTypes } from "../errors/api.ts";
import type { ApiCallback, BazaarSocket } from "../types/api.ts";

const me = "11111111-1111-4111-8111-111111111111";
const appId = "errors-app";

describe("Socket errors", () => {
  const ctx = useTestContext({
    factory: getSqliteDbFactory({ path: "", inMemory: true }),
  });

  /** Register the handlers on a fake socket; return a way to call them. */
  async function connect() {
    const { db, dbs, serverConfig } = ctx();
    await seedUserWithTeam(db, me);
    await createAppDB(dbs, getDbName(me, appId), me);

    const handlers: Record<string, (...args: unknown[]) => Promise<void>> = {};
    const socket = {
      id: "socket-1",
      userId: me,
      appId,
      changefeeds: {},
      join: () => {},
      use: () => {},
      on: (event: string, fn: (...args: unknown[]) => Promise<void>) =>
        (handlers[event] = fn),
    };
    ioEvents(serverConfig)(socket as unknown as BazaarSocket);

    const emit = (event: string, payload: unknown) =>
      new Promise<Parameters<ApiCallback>[0]>((resolve, reject) => {
        handlers[event]!.call(socket, payload, resolve).catch(reject);
      });
    return { emit, serverConfig };
  }

  it("a handler that throws answers with an error", async () => {
    const { emit, serverConfig } = await connect();
    serverConfig.appData.openFor = () => Promise.reject(new Error("boom"));

    const reply = await emit("v1:collection:getAll", { collectionName: "c" });
    expect(reply).toEqual({
      error: { type: ErrorTypes.Unspecified, message: "Internal error" },
    });
  });

  it("a filter that doesn't fit the table says why", async () => {
    const { emit } = await connect();
    expect(
      await emit("v1:tables:create", {
        tableName: "notes",
        columns: [{ name: "v", type: "number" }],
      }),
    ).not.toHaveProperty("error");

    expect(
      await emit("v1:table:getAll", {
        tableName: "notes",
        filter: { nope: 1 },
      }),
    ).toEqual({
      error: {
        type: ErrorTypes.BadRequest,
        message: "Error getting rows: filter.nope: no column nope",
      },
    });
    expect(
      await emit("v1:table:getAll", { tableName: "notes", filter: { v: "1" } }),
    ).toEqual({
      error: {
        type: ErrorTypes.BadRequest,
        message:
          'Error getting rows: filter.v: "1" isn\'t a number (column v is number)',
      },
    });
  });

  it("an invalid filter is a bad request", async () => {
    const { emit } = await connect();
    const reply = await emit("v1:collection:getAll", {
      collectionName: "c",
      filter: { age: { $gte: 1 } },
    });
    expect(reply.error?.type).toBe(ErrorTypes.BadRequest);
    expect(reply.error?.message).toContain("filter.age.$gte: unknown operator");
  });
});

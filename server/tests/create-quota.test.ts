/** Creating a collection or table asks for DB storage, like a write */
import { getDbCases } from "./helpers/db-cases.ts";
import { useTestContext } from "./helpers/context.ts";
import { seedAppDB, seedUserWithTeam } from "./helpers/seed.ts";
import { collectionNames } from "../db/names.ts";
import { ErrorTypes } from "../errors/api.ts";
import { unwrap } from "../types/result.ts";
import { ioEvents } from "../routes/api.ts";
import { noLimits, neutralRefusals, setLimits } from "../limits/hooks.ts";
import type { ApiCallback, BazaarSocket } from "../types/api.ts";

const me = "u-create-quota";
const appTeam = "app-create-quota";
const appId = "create-quota-app";

for (const { factory, name } of getDbCases()) {
  describe(`Create asks for storage - ${name}`, () => {
    const ctx = useTestContext({ factory });

    beforeEach(async () => {
      const { db, dbs } = ctx();
      await seedUserWithTeam(db, me);
      // An app's team: its DB counts against its owner's app pool
      unwrap(
        await db.insertOne(collectionNames.teams, {
          id: appTeam,
          name: appTeam,
          ownerType: "user",
          ownerId: me,
          primary: false,
          kind: "app",
          admins: [me],
          members: [],
          requests: [],
          invites: [],
        }),
      );
      await seedAppDB(dbs, appTeam, appId);
    });

    afterEach(() => setLimits(noLimits));

    function socketClient() {
      const handlers: Record<
        string,
        (this: unknown, payload: unknown, cb: ApiCallback) => Promise<void>
      > = {};
      const socket = {
        id: "socket-1",
        userId: me,
        appId,
        changefeeds: {},
        join: () => {},
        use: () => {},
        on: (event: string, fn: (typeof handlers)[string]) =>
          (handlers[event] = fn),
      };
      ioEvents(ctx().serverConfig)(socket as unknown as BazaarSocket);
      return (event: string, payload: Record<string, unknown>) =>
        new Promise<Parameters<ApiCallback>[0]>((resolve, reject) => {
          handlers[`v1:${event}`]!.call(
            socket,
            { ...payload, ownerId: appTeam },
            resolve,
          ).catch(reject);
        });
    }

    const pool = (db: number) =>
      setLimits({ ...noLimits, appStoragePool: async () => ({ db, blob: 0 }) });

    it("refuses collections:create and tables:create in a DB with no room, creating nothing", async () => {
      pool(0);
      const emit = socketClient();

      const collection = await emit("collections:create", {
        collectionName: "labels",
      });
      expect(collection.error).toEqual({
        type: ErrorTypes.NoSpace,
        message: neutralRefusals.storage,
        limit: { name: "storage", whose: "app" },
      });
      const table = await emit("tables:create", {
        tableName: "items",
        columns: [{ name: "t", type: "string" }],
      });
      expect(table.error).toEqual({
        type: ErrorTypes.NoSpace,
        message: neutralRefusals.storage,
        limit: { name: "storage", whose: "app" },
      });

      expect((await emit("collections:list", {})).data).not.toContain("labels");
      expect((await emit("tables:list", {})).data).not.toContain("items");
    });

    it("creates them in a DB with room", async () => {
      pool(1024 ** 3);
      const emit = socketClient();

      expect(
        await emit("collections:create", { collectionName: "labels" }),
      ).toEqual({ message: "Created collection: labels" });
      expect(
        await emit("tables:create", {
          tableName: "items",
          columns: [{ name: "t", type: "string" }],
        }),
      ).toEqual({ message: "Created table: items" });
    });
  });
}

import { describe, it, expect } from "vitest";
import { releaseContext } from "../api/common.ts";
import { ErrorTypes } from "../errors/api.ts";
import { getDbName } from "../db/names.ts";
import type { ApiCallback, BazaarSocket } from "../types/index.ts";
import { getDbCases } from "./helpers/db-cases.ts";
import { useTestContext, createAppDB } from "./helpers/context.ts";

const appId = "app1";
const owner = "fc8ebcd5-5751-4bd0-9266-2ae5bfdb0587";
const caller = "d41e0efe-3455-4df2-9a57-5075ce843f78";

for (const t of getDbCases()) {
  describe(`releaseContext – ${t.name}`, () => {
    const ctx = useTestContext({ factory: t.factory });

    const release = (socketId: string, payload: unknown) =>
      new Promise<Parameters<ApiCallback>[0]>((resolve) => {
        void releaseContext(ctx().serverConfig).call(
          { id: socketId, userId: caller, appId } as BazaarSocket,
          payload,
          resolve,
        );
      });

    /** Whether the server has the DB open */
    const isOpen = (dbName: string) =>
      (
        ctx().appData as unknown as { entries: Map<string, unknown> }
      ).entries.has(dbName);

    it("closes another owner's DB when no socket holds it any more", async () => {
      const { dbs, appData } = ctx();
      const dbName = getDbName(owner, appId);
      await createAppDB(dbs, dbName, owner);
      await appData.acquire(dbName, "s1");
      await appData.acquire(dbName, "s2");

      expect(await release("s1", { ownerId: owner })).toEqual({
        message: "Released",
      });
      expect(isOpen(dbName)).toBe(true);

      await release("s2", { ownerId: owner });
      expect(isOpen(dbName)).toBe(false);
    });

    it("keeps the caller's own DB", async () => {
      const { dbs, appData } = ctx();
      const dbName = getDbName(caller, appId);
      await createAppDB(dbs, dbName, caller);
      await appData.acquire(dbName, "s1");

      expect(await release("s1", { ownerId: caller })).toEqual({
        message: "Released",
      });
      expect(isOpen(dbName)).toBe(true);
    });

    it("needs an owner", async () => {
      expect(await release("s1", {})).toMatchObject({
        error: { type: ErrorTypes.BadRequest },
      });
    });
  });
}

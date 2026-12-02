import { describe, it, expect } from "vitest";
import { permissionsCreate } from "../api/permissions.ts";
import {
  grantedPermissionsList,
  grantedPermissionsSubscribe,
} from "../api/granted_permissions.ts";
import { collectionNames, getDbName } from "../db/names.ts";
import { unwrap } from "../types/result.ts";
import { getDbCases } from "./helpers/db-cases.ts";
import { useTestContext, createAppDB } from "./helpers/context.ts";
import type { BazaarSocket } from "../types/api.ts";

function callApi<T>(
  fn: {
    call: (
      socket: BazaarSocket,
      payload: unknown,
      callback: (data: T) => void,
    ) => void | Promise<void>;
  },
  socket: BazaarSocket,
  payload: unknown,
): Promise<T> {
  return new Promise((resolve) => {
    void fn.call(socket, payload, resolve);
  });
}

const testCases = getDbCases();

for (const t of testCases) {
  describe(`granted permissions legacy payload – ${t.name}`, () => {
    const ctx = useTestContext({ factory: t.factory });

    const userIdOwner = "fc8ebcd5-5751-4bd0-9266-2ae5bfdb0587";
    const userIdGrantee = "d41e0efe-3455-4df2-9a57-5075ce843f78";
    const appId = "battleship";
    const gamesCollection = "games";
    const otherCollection = "chat";

    const socketOwner = {
      id: "sock-owner",
      userId: userIdOwner,
      appId,
      changefeeds: {},
      nsp: { adapter: { rooms: new Map() }, sockets: new Map() },
    } as unknown as BazaarSocket;

    const socketGrantee = {
      id: "sock-grantee",
      userId: userIdGrantee,
      appId,
      changefeeds: {},
      nsp: { adapter: { rooms: new Map() }, sockets: new Map() },
    } as unknown as BazaarSocket;

    async function seed() {
      const { db, dbs, serverConfig } = ctx();
      await createAppDB(dbs, getDbName(userIdOwner, appId), userIdOwner);
      await createAppDB(dbs, getDbName(userIdGrantee, appId), userIdGrantee);

      for (const userId of [userIdOwner, userIdGrantee]) {
        unwrap(
          await db.insertOne(collectionNames.users, {
            id: userId,
            name: userId,
            handle: userId.slice(0, 8),
            email: `${userId}@bazaar.test`,
          }),
        );
        unwrap(
          await db.insertOne(collectionNames.teams, {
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
      }

      for (const collectionName of [gamesCollection, otherCollection]) {
        const created = await callApi(
          permissionsCreate(serverConfig),
          socketOwner,
          {
            permission: {
              collectionName,
              granteeType: "user",
              granteeId: userIdGrantee,
              types: ["read"],
            },
          },
        );
        expect(created).toEqual({ id: expect.any(String) });
      }
    }

    it("subscribes when collectionName is a top-level field", async () => {
      await seed();
      const { serverConfig } = ctx();

      const response = await callApi<{
        data?: string;
        error?: { message: string };
      }>(grantedPermissionsSubscribe(serverConfig), socketGrantee, {
        collectionName: gamesCollection,
      });

      expect(response.error).toBeUndefined();
      expect(response.data).toEqual(expect.any(String));
      expect(socketGrantee.changefeeds[response.data!]).toBeDefined();
    });

    it("lists only the named collection when collectionName is top-level", async () => {
      await seed();
      const { serverConfig } = ctx();

      const response = await callApi<{
        data?: { permission: { collectionName: string } }[];
        error?: { message: string };
      }>(grantedPermissionsList(serverConfig), socketGrantee, {
        collectionName: gamesCollection,
      });

      expect(response.error).toBeUndefined();
      expect(
        response.data?.map((row) => row.permission.collectionName),
      ).toEqual([gamesCollection]);
    });

    it("still accepts collectionName nested under query", async () => {
      await seed();
      const { serverConfig } = ctx();

      const subscribed = await callApi<{
        data?: string;
        error?: { message: string };
      }>(grantedPermissionsSubscribe(serverConfig), socketGrantee, {
        query: { collectionName: gamesCollection },
      });
      expect(subscribed.error).toBeUndefined();
      expect(subscribed.data).toEqual(expect.any(String));

      const listed = await callApi<{
        data?: { permission: { collectionName: string } }[];
        error?: { message: string };
      }>(grantedPermissionsList(serverConfig), socketGrantee, {
        query: { collectionName: otherCollection },
      });
      expect(listed.error).toBeUndefined();
      expect(listed.data?.map((row) => row.permission.collectionName)).toEqual([
        otherCollection,
      ]);
    });
  });
}

import {
  collectionInsertOne,
  collectionSubscribeAll,
} from "../api/collection.ts";
import { permissionsCreate, permissionsDelete } from "../api/permissions.ts";
import { collectionNames, getDbName } from "../db/names.ts";
import { unwrap } from "../types/result.ts";
import type { ApiCallback, BazaarSocket } from "../types/index.ts";
import { getDbCases } from "./helpers/db-cases.ts";
import { useTestContext, createAppDB } from "./helpers/context.ts";

for (const t of getDbCases()) {
  describe(`A subscription after its permission is deleted - ${t.name}`, () => {
    const ctx = useTestContext({ factory: t.factory });
    const appId = "app1";
    const owner = "sr-owner";
    const reader = "sr-reader";

    const socket = (userId: string) => {
      const emitted: unknown[] = [];
      return {
        id: `socket-${userId}`,
        userId,
        appId,
        changefeeds: {},
        // Joined to no room: the per-user subscription cap sees this one only
        nsp: { adapter: { rooms: new Map() }, sockets: new Map() },
        emit: (_event: string, changes: unknown) => emitted.push(changes),
        emitted,
      } as unknown as BazaarSocket & { emitted: unknown[] };
    };
    type Handler = (
      config: ReturnType<typeof ctx>["serverConfig"],
    ) => (this: BazaarSocket, payload: unknown, cb: ApiCallback) => unknown;
    const call = (handler: Handler, s: BazaarSocket, payload: unknown) =>
      new Promise<Record<string, unknown>>((resolve) => {
        void handler(ctx().serverConfig).call(s, payload, resolve as never);
      });
    const settled = () => new Promise((r) => setTimeout(r, 100));

    beforeEach(async () => {
      const { dbs, db } = ctx();
      const appDb = await createAppDB(dbs, getDbName(owner, appId), owner);
      for (const id of [owner, reader]) {
        unwrap(
          await db.insertOne(collectionNames.users, {
            id,
            name: id,
            handle: id.replace("-", ""),
            email: `${id}@bazaar.test`,
          }),
        );
        unwrap(
          await db.insertOne(collectionNames.teams, {
            id,
            name: "Me",
            ownerType: "user",
            ownerId: id,
            primary: true,
            admins: [id],
            members: [],
            requests: [],
            invites: [],
          }),
        );
      }
      unwrap(await appDb.schema.createCollection("notes"));
    });

    it("sends no more changes", async () => {
      const ownerSocket = socket(owner);
      const readerSocket = socket(reader);
      const insert = (id: string) =>
        call(collectionInsertOne, ownerSocket, {
          collectionName: "notes",
          doc: { id, text: id },
        });

      const created = await call(permissionsCreate, ownerSocket, {
        permission: {
          collectionName: "notes",
          granteeType: "user",
          granteeId: reader,
          types: ["read"],
        },
      });
      const sub = await call(collectionSubscribeAll, readerSocket, {
        collectionName: "notes",
        ownerId: owner,
      });
      expect(sub.data).toBeTypeOf("string");

      await insert("1");
      await settled();
      expect(readerSocket.emitted).toHaveLength(1);

      expect(
        await call(permissionsDelete, ownerSocket, {
          permissionId: created.id,
        }),
      ).not.toHaveProperty("error");
      await insert("2");
      await settled();

      // Told it ended, not sent the change
      expect(readerSocket.emitted).toEqual([
        expect.objectContaining({ newDoc: expect.anything() }),
        { ended: true },
      ]);
      expect(readerSocket.changefeeds).toEqual({});
    });
  });
}

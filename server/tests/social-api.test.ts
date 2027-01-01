import { getDbName, collectionNames } from "../db/names.ts";
import { usersGet, usersGetMany } from "../api/users.ts";
import { contactsList, contactsSubscribe } from "../api/contacts.ts";
import type { ApiCallback, BazaarSocket } from "../types/api.ts";
import { getDbCases } from "./helpers/db-cases.ts";
import { useTestContextOnce, createAppDB } from "./helpers/context.ts";
import { asyncTest } from "./helpers/fixtures.ts";

const testCases = getDbCases();

for (const t of testCases) {
  describe(t.name, () => {
    const ctx = useTestContextOnce({ factory: t.factory });

    const userId1 = "fc8ebcd5-5751-4bd0-9266-2ae5bfdb0587";
    const userId2 = "d41e0efe-3455-4df2-9a57-5075ce843f78";
    const userId3 = "f877c926-a1ca-4d0b-b404-1512ddce106b";
    const userId4 = "76f9fe9b-4a0b-420f-abd9-40b7ad75e5bf";

    beforeAll(async () => {
      const { db, dbs } = ctx();

      // Create users
      await db.insertOne(collectionNames.users, {
        id: userId1,
        email: "email1",
        handle: "user.1",
        name: "User 1",
        emailVerified: true,
      });
      await db.insertOne(collectionNames.users, {
        id: userId2,
        email: "email2",
        handle: "user.2",
        name: "User 2",
        emailVerified: true,
      });
      await db.insertOne(collectionNames.users, {
        id: userId3,
        email: "email3",
        handle: "user.3",
        name: "User 3",
        emailVerified: true,
      });
      await db.insertOne(collectionNames.users, {
        id: userId4,
        email: "email4",
        handle: "user.4",
        name: "User 4",
        emailVerified: true,
      });

      // Create contacts
      await db.insertOne(collectionNames.contacts, {
        id: "a8b0bee9-bb6e-47f7-a5e2-1de7d7137488",
        userId: userId1,
        contactUserId: userId3,
        connected: false,
      });
      await db.insertOne(collectionNames.contacts, {
        id: "c1858a2c-82c3-40b6-8251-6a3417ce233b",
        userId: userId1,
        contactUserId: userId4,
        connected: true,
      });

      await createAppDB(dbs, getDbName(userId1, "app1"), userId1);
      return;
    });

    test(
      "get own user info works",
      asyncTest((done) => {
        const { serverConfig } = ctx();
        const socket = {
          userId: userId1,
          appId: "app1",
        };

        const payload = {};

        function callback(data) {
          try {
            expect(data).toStrictEqual({
              data: {
                id: userId1,
                email: "email1",
                handle: "user.1",
                name: "User 1",
              },
            });
            done();
          } catch (error) {
            done(error);
          }
        }

        void usersGet(serverConfig).call(socket, payload, callback);
      }),
    );

    test(
      "get stranger user info works",
      asyncTest((done) => {
        const { serverConfig } = ctx();
        const socket = {
          userId: userId1,
          appId: "app1",
        };

        const payload = {
          userId: userId2,
        };

        function callback(data) {
          try {
            expect(data).toStrictEqual({
              data: {
                id: userId2,
                handle: "user.2",
                name: "User 2",
              },
            });
            done();
          } catch (error) {
            done(error);
          }
        }

        void usersGet(serverConfig).call(socket, payload, callback);
      }),
    );

    test(
      "get contact user info works",
      asyncTest((done) => {
        const { serverConfig } = ctx();
        const socket = {
          userId: userId1,
          appId: "app1",
        };

        const payload = {
          userId: userId3,
        };

        function callback(data) {
          try {
            expect(data).toStrictEqual({
              data: {
                id: userId3,
                handle: "user.3",
                name: "User 3",
              },
            });
            done();
          } catch (error) {
            done(error);
          }
        }

        void usersGet(serverConfig).call(socket, payload, callback);
      }),
    );

    test(
      "get connected user info works",
      asyncTest((done) => {
        const { serverConfig } = ctx();
        const socket = {
          userId: userId1,
          appId: "app1",
        };

        const payload = {
          userId: userId4,
        };

        function callback(data) {
          try {
            expect(data).toStrictEqual({
              data: {
                id: userId4,
                email: "email4",
                handle: "user.4",
                name: "User 4",
              },
            });
            done();
          } catch (error) {
            done(error);
          }
        }

        void usersGet(serverConfig).call(socket, payload, callback);
      }),
    );

    test("get many users shows each as users:get does, in the order asked", async () => {
      const { serverConfig } = ctx();
      const socket = { userId: userId1, appId: "app1" };
      const reply = await new Promise<Parameters<ApiCallback>[0]>((resolve) => {
        void usersGetMany(serverConfig).call(
          socket,
          { userIds: [userId4, "nobody", userId2, userId1, userId3] },
          resolve,
        );
      });
      expect(reply).toStrictEqual({
        data: [
          { id: userId4, email: "email4", handle: "user.4", name: "User 4" },
          { id: userId2, handle: "user.2", name: "User 2" },
          { id: userId1, email: "email1", handle: "user.1", name: "User 1" },
          { id: userId3, handle: "user.3", name: "User 3" },
        ],
      });
    });

    test("get many users refuses more than 100 IDs", async () => {
      const { serverConfig } = ctx();
      const socket = { userId: userId1, appId: "app1" };
      const userIds = Array.from({ length: 101 }, (_, i) => `u${i}`);
      const reply = await new Promise<Parameters<ApiCallback>[0]>((resolve) => {
        void usersGetMany(serverConfig).call(socket, { userIds }, resolve);
      });
      expect(reply.error?.message).toMatch(
        /must contain less than or equal to 100 items/,
      );
    });

    test(
      "list contacts works",
      asyncTest((done) => {
        const { serverConfig } = ctx();
        const socket = {
          userId: userId1,
          appId: "app1",
        };

        const payload = {};

        function callback(data) {
          try {
            expect(data).toStrictEqual({
              data: expect.arrayContaining([
                expect.objectContaining({
                  userId: userId1,
                  contactUserId: userId3,
                  connected: false,
                  user: {
                    id: userId3,
                    handle: "user.3",
                    name: "User 3",
                  },
                }),
                expect.objectContaining({
                  userId: userId1,
                  contactUserId: userId4,
                  connected: true,
                  user: {
                    id: userId4,
                    handle: "user.4",
                    name: "User 4",
                    email: "email4",
                  },
                }),
              ]),
            });
            done();
          } catch (error) {
            done(error);
          }
        }

        void contactsList(serverConfig).call(socket, payload, callback);
      }),
    );

    test("contact changes show email only for connected users", async () => {
      const { serverConfig, dbs } = ctx();
      const emitted: { newDoc?: { contactUserId: string; user: unknown } }[] =
        [];
      const socket = {
        id: "contacts-sub-socket",
        userId: userId2,
        appId: "app1",
        changefeeds: {},
        nsp: { adapter: { rooms: new Map() }, sockets: new Map() },
        emit: (_handle: string, changes) => emitted.push(changes),
      } as unknown as BazaarSocket;
      const reply = await new Promise<Parameters<ApiCallback>[0]>((resolve) => {
        void contactsSubscribe(serverConfig).call(socket, {}, resolve);
      });
      expect(reply.error).toBeUndefined();

      await dbs.stores.contacts.insert({
        userId: userId2,
        contactUserId: userId3,
        connected: false,
      });
      await dbs.stores.contacts.insert({
        userId: userId2,
        contactUserId: userId4,
        connected: true,
      });
      const userOf = (id: string) =>
        emitted.find((c) => c.newDoc?.contactUserId === id)?.newDoc?.user;
      await vi.waitFor(() => {
        expect(userOf(userId3)).toBeDefined();
        expect(userOf(userId4)).toBeDefined();
      });
      expect(userOf(userId3)).toStrictEqual({
        id: userId3,
        handle: "user.3",
        name: "User 3",
      });
      expect(userOf(userId4)).toStrictEqual({
        id: userId4,
        handle: "user.4",
        name: "User 4",
        email: "email4",
      });
      socket.changefeeds[reply.data].close();
    });
  });
}

import { describe, it, expect, beforeEach, afterEach } from "vitest";
import { migrateBazaar } from "../db/lifecycle/migrate.ts";
import { openTestDbs, type TestDbs } from "./helpers/context.ts";
import { unwrap } from "../types/result.ts";
import { getTableDbCases } from "./helpers/db-cases.ts";
import type { SubscriptionChange } from "../types/api.ts";
import { localStores } from "../bazaar/stores.ts";
import { emailKey } from "../utils/email-key.ts";

for (const t of getTableDbCases()) {
  describe(`Bazaar stores - ${t.name}`, () => {
    let dbs: TestDbs;

    beforeEach(async () => {
      dbs = await openTestDbs(t.factory, t.factory);
      unwrap(await migrateBazaar(dbs.bazaar));
    });

    afterEach(async () => {
      await dbs.reset();
    });

    it("returns rows as documents: unset fields are absent", async () => {
      const { users } = localStores(dbs.stores);
      unwrap(await users.insert({ id: "u1", email: "u1@bazaar.test" }));
      unwrap(await users.update({ id: "u1", name: null as never }));

      const user = unwrap(await users.getById("u1"));
      expect(user).toEqual({
        id: "u1",
        email: "u1@bazaar.test",
        emailVerified: false,
      });
      expect(unwrap(await users.getAll())).toEqual([user]);
    });

    it("refuses a field the table has no column for", async () => {
      const { users } = localStores(dbs.stores);
      const doc = { id: "u1", email: "u1@bazaar.test", features: ["beta"] };
      const inserted = await users.insert(doc as never);
      expect(inserted.success).toBe(false);
      if (!inserted.success) {
        expect(inserted.error.message).toBe(
          "Table `users` has no column `features`",
        );
      }
      expect(unwrap(await users.getById("u1"))).toBeNull();
    });

    it("leaves out columns an old table has and the schema doesn't", async () => {
      // As the removed email-code login left them on users
      unwrap(
        await dbs.bazaar.schema.addColumn("users", {
          name: "code",
          type: "string",
        }),
      );
      unwrap(
        await dbs.bazaar.insert("users", {
          id: "u1",
          email: "u1@bazaar.test",
          code: "hash",
        }),
      );
      const { users } = localStores(dbs.stores);
      const user = unwrap(await users.getById("u1"));
      expect(user).toEqual({
        id: "u1",
        email: "u1@bazaar.test",
        emailVerified: false,
      });
      expect(unwrap(await users.getAll())).toEqual([user]);
      // A row read is a row that can be written back, here or elsewhere
      unwrap(await users.update({ ...user!, name: "U" }));
      unwrap(await users.delete("u1"));
      unwrap(await users.insert({ ...user!, name: "U" }));
    });

    it("looks users up by email and handle", async () => {
      const { users } = dbs.stores;
      const local = localStores(dbs.stores);
      for (const [id, email, handle] of [
        ["u1", "a@x.test", "a"],
        ["u2", "b@x.test", "b"],
      ] as const) {
        unwrap(await local.users.insert({ id, email, handle }));
        unwrap(await local.emails.insert({ id: emailKey(email), userId: id }));
        unwrap(
          await local.handles.insert({
            id: handle,
            ownerId: id,
            ownerType: "user",
          }),
        );
      }

      expect(unwrap(await users.byEmail("b@x.test"))?.id).toBe("u2");
      expect(unwrap(await users.byHandle("a"))?.id).toBe("u1");
      expect(unwrap(await users.byEmail("c@x.test"))).toBeNull();
      expect(unwrap(await users.byHandle("c"))).toBeNull();
    });

    it("finds a contact entry by its direction", async () => {
      const { contacts } = dbs.stores;
      unwrap(
        await contacts.insert({
          userId: "u1",
          contactUserId: "u2",
          connected: true,
        }),
      );

      expect(unwrap(await contacts.between("u1", "u2"))).toMatchObject({
        userId: "u1",
        contactUserId: "u2",
        connected: true,
      });
      expect(unwrap(await contacts.between("u2", "u1"))).toBeNull();
    });

    it("leaves fields set to undefined unchanged", async () => {
      const { users } = localStores(dbs.stores);
      unwrap(
        await users.insert({ id: "u1", email: "u1@bazaar.test", name: "A" }),
      );
      unwrap(await users.update({ id: "u1", name: undefined, handle: "a" }));
      expect(unwrap(await users.getById("u1"))).toMatchObject({
        name: "A",
        handle: "a",
      });
    });

    it("finds no authorization code once it is used", async () => {
      const { appAuths } = dbs.stores;
      unwrap(
        await dbs.stores.appAuths.insert({
          id: "a1",
          appId: "app1",
          userId: "u1",
          authorizationCode: "code1",
          expiresAt: new Date(Date.now() + 60_000),
          redirectUri: "https://app/",
          scope: [],
        }),
      );
      expect(unwrap(await appAuths.byCode("code1"))).toMatchObject({
        id: "a1",
      });

      // As the token endpoint uses it: null clears a column
      unwrap(
        await appAuths.update({
          id: "a1",
          userId: "u1",
          authorizationCode: null,
          expiresAt: null,
          redirectUri: null,
        }),
      );
      expect(unwrap(await appAuths.byCode("code1"))).toBeNull();
      expect(unwrap(await dbs.stores.appAuths.getById("a1"))).toEqual({
        id: "a1",
        appId: "app1",
        userId: "u1",
        scope: [],
      });
    });

    it("sends subscribers documents", async () => {
      const { contacts } = localStores(dbs.stores);
      const changes: SubscriptionChange[] = [];
      const cursor = unwrap(
        await contacts.subscribeAll({ filter: { userId: "u1" } }),
      );
      cursor.each((_e, change) => changes.push(change));

      unwrap(
        await contacts.insert({
          id: "c1",
          userId: "u1",
          contactUserId: "u2",
        }),
      );
      unwrap(await contacts.delete("c1"));
      cursor.close();

      expect(changes).toEqual([
        {
          oldDoc: null,
          newDoc: {
            id: "c1",
            userId: "u1",
            contactUserId: "u2",
            connected: false,
          },
        },
        {
          oldDoc: {
            id: "c1",
            userId: "u1",
            contactUserId: "u2",
            connected: false,
          },
          newDoc: null,
        },
      ]);
    });
  });
}

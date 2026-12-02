/**
 * A filtered grant checks the doc a write leaves, not only the one it finds:
 * collections, tables and files, as a grantee over the socket and SDK REST.
 */
import { describe, it, expect, beforeEach } from "vitest";
import {
  collectionGetOne,
  collectionInsertOne,
  collectionReplaceOne,
  collectionUpdateOne,
} from "../api/collection.ts";
import { collectionsCreate } from "../api/collections.ts";
import { filesGetMetadata, filesUpdateMetadata } from "../api/files.ts";
import {
  groupsAddMember,
  groupsCreate,
  groupsGet,
  groupsRemoveMember,
} from "../api/groups.ts";
import { permissionsCreate } from "../api/permissions.ts";
import {
  tableGetAll,
  tableGetOne,
  tableInsertOne,
  tableReplaceOne,
  tableUpdateOne,
} from "../api/table.ts";
import { tablesCreate } from "../api/tables.ts";
import { replaceFile } from "../controllers/files.ts";
import { collectionNames, getDbName } from "../db/names.ts";
import { ErrorTypes } from "../errors/api.ts";
import type { BlobStore } from "../blob/types.ts";
import type { Request, Response } from "../types/index.ts";
import { unwrap } from "../types/result.ts";
import { getDbCases } from "./helpers/db-cases.ts";
import { useTestContext, createAppDB } from "./helpers/context.ts";

const ownerId = "fc8ebcd5-5751-4bd0-9266-2ae5bfdb0587";
const otherId = "d41e0efe-3455-4df2-9a57-5075ce843f78";
const appId = "app1";
const socketOwner = { userId: ownerId, appId };
const socketOther = { userId: otherId, appId };

type Reply = { error?: { type: string; message: string }; data?: unknown };
type Handler = (config: never) => (payload: never, cb: never) => unknown;

const refused = (message: string) => ({
  error: { type: ErrorTypes.NoPermission, message },
});

for (const t of getDbCases()) {
  describe(`Writes through a filtered grant – ${t.name}`, () => {
    const ctx = useTestContext({ factory: t.factory });

    function call(
      socket: typeof socketOwner,
      handler: Handler,
      payload: unknown,
    ): Promise<Reply> {
      const fn = (
        handler as unknown as (
          c: unknown,
        ) => (p: unknown, cb: (r: Reply) => void) => void
      )(ctx().serverConfig);
      return new Promise((resolve) => {
        fn.call(socket, payload, resolve);
      });
    }
    const asOwner = (h: Handler, p: Record<string, unknown>) =>
      call(socketOwner, h, p);
    const asOther = (h: Handler, p: Record<string, unknown>) =>
      call(socketOther, h, { ownerId, ...p });

    async function grant(
      target: { collectionName: string } | { tableName: string },
      filter?: Record<string, unknown>,
    ) {
      const reply = await asOwner(permissionsCreate as Handler, {
        permission: {
          ...target,
          granteeType: "user",
          granteeId: otherId,
          types: ["read", "insert", "update", "delete"],
          ...(filter ? { filter } : {}),
        },
      });
      expect(reply.error).toBeUndefined();
    }

    beforeEach(async () => {
      const { dbs, db } = ctx();
      await createAppDB(dbs, getDbName(ownerId, appId), ownerId);
      for (const id of [ownerId, otherId]) {
        unwrap(
          await db.insertOne(collectionNames.users, {
            id,
            name: id,
            handle: `u${id.slice(0, 6)}`,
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
    });

    describe("collections", () => {
      const collectionName = "notes";
      const moved = "Updated doc does not match permission filter";

      const seed = async (doc: Record<string, unknown>) => {
        const reply = await asOwner(collectionInsertOne as Handler, {
          collectionName,
          doc,
        });
        expect(reply.error).toBeUndefined();
      };
      const read = async (docId: string) =>
        (await asOwner(collectionGetOne as Handler, { collectionName, docId }))
          .data;
      const update = (docId: string, doc: Record<string, unknown>) =>
        asOther(collectionUpdateOne as Handler, { collectionName, docId, doc });
      const replace = (docId: string, doc: Record<string, unknown>) =>
        asOther(collectionReplaceOne as Handler, {
          collectionName,
          docId,
          doc,
        });

      beforeEach(async () => {
        const reply = await asOwner(collectionsCreate as Handler, {
          collectionName,
        });
        expect(reply.error).toBeUndefined();
      });

      it("updateOne can't move a doc out of the filter", async () => {
        await grant({ collectionName }, { authorId: "$user" });
        const doc = { id: "n1", authorId: otherId, text: "mine" };
        await seed(doc);

        expect(await update("n1", { authorId: ownerId })).toEqual(
          refused(`Error updating doc: ${moved}`),
        );
        expect(await read("n1")).toEqual(doc);
      });

      it("updateOne is checked merged: a partial doc without the field passes", async () => {
        await grant({ collectionName }, { authorId: "$user" });
        await seed({ id: "n1", authorId: otherId, text: "mine" });

        expect((await update("n1", { text: "edit" })).error).toBeUndefined();
        expect(await read("n1")).toEqual({
          id: "n1",
          authorId: otherId,
          text: "edit",
        });
      });

      it("updateOne merges nested fields as the backends do", async () => {
        await grant({ collectionName }, { "meta.author": "$user" });
        await seed({ id: "n1", meta: { author: otherId, note: "a" } });

        expect(
          (await update("n1", { meta: { note: "b" } })).error,
        ).toBeUndefined();
        expect(await read("n1")).toEqual({
          id: "n1",
          meta: { author: otherId, note: "b" },
        });

        expect(await update("n1", { meta: { author: ownerId } })).toEqual(
          refused(`Error updating doc: ${moved}`),
        );
      });

      it("updateOne replaces arrays as the backends do", async () => {
        await grant({ collectionName }, { tags: { $contains: "keep" } });
        const doc = { id: "n1", tags: ["a", "keep"] };
        await seed(doc);

        // lodash's own merge would leave ["b", "keep"], which matches
        expect(await update("n1", { tags: ["b"] })).toEqual(
          refused(`Error updating doc: ${moved}`),
        );
        expect(await read("n1")).toEqual(doc);
      });

      it("$now is checked as the string it's stored as", async () => {
        await grant({ collectionName }, { at: { $startsWith: "20" } });

        const inserted = await asOther(collectionInsertOne as Handler, {
          collectionName,
          doc: { id: "n1", at: "$now" },
        });
        expect(inserted.error).toBeUndefined();
        expect((await update("n1", { at: "$now" })).error).toBeUndefined();
        expect((await replace("n1", { at: "$now" })).error).toBeUndefined();

        const seen = await asOther(collectionGetOne as Handler, {
          collectionName,
          docId: "n1",
        });
        expect((seen.data as { at: unknown }).at).toMatch(/^20.*Z$/);
      });

      it("replaceOne can't move a doc out of the filter", async () => {
        await grant({ collectionName }, { authorId: "$user" });
        const doc = { id: "n1", authorId: otherId, text: "mine" };
        await seed(doc);

        // A replaced doc is what's sent, nothing is kept: no author, no match
        expect(await replace("n1", { text: "gone" })).toEqual(
          refused(`Error replacing doc: ${moved}`),
        );
        expect(await replace("n1", { authorId: ownerId })).toEqual(
          refused(`Error replacing doc: ${moved}`),
        );
        expect(await read("n1")).toEqual(doc);

        expect(
          (await replace("n1", { authorId: otherId, text: "new" })).error,
        ).toBeUndefined();
        expect(await read("n1")).toEqual({
          id: "n1",
          authorId: otherId,
          text: "new",
        });
      });

      it("a doc outside the filter is refused for that, before the new doc counts", async () => {
        await grant({ collectionName }, { authorId: "$user" });
        const doc = { id: "n1", authorId: ownerId };
        await seed(doc);

        expect(await update("n1", { authorId: otherId })).toEqual(
          refused("Error updating doc: Doc does not match permission filter"),
        );
        expect(await replace("n1", { authorId: otherId })).toEqual(
          refused("Error replacing doc: Doc does not match permission filter"),
        );
        expect(await read("n1")).toEqual(doc);
      });

      it("moving between grants' filters stays allowed", async () => {
        await grant({ collectionName }, { authorId: "$user" });
        await grant({ collectionName }, { shared: true });
        await seed({ id: "n1", authorId: otherId });

        expect(
          (await update("n1", { authorId: ownerId, shared: true })).error,
        ).toBeUndefined();
        expect(await read("n1")).toEqual({
          id: "n1",
          authorId: ownerId,
          shared: true,
        });
      });

      it("an unfiltered grant can still move a doc anywhere", async () => {
        await grant({ collectionName });
        await seed({ id: "n1", authorId: otherId });

        expect(
          (await update("n1", { authorId: ownerId })).error,
        ).toBeUndefined();
        expect(await read("n1")).toEqual({ id: "n1", authorId: ownerId });
        expect((await replace("n1", { text: "t" })).error).toBeUndefined();
        expect(await read("n1")).toEqual({ id: "n1", text: "t" });
      });

      describe("taking yourself out of a list", () => {
        const member = { members: { $contains: "$user" } };

        it("is allowed, and nothing else with it", async () => {
          await grant({ collectionName }, member);
          const doc = {
            id: "n1",
            members: [ownerId, otherId, "third"],
            text: "t",
          };
          await seed(doc);
          const refusal = refused(`Error updating doc: ${moved}`);

          // Out of the filter, with something else in the same write
          expect(
            await update("n1", { members: [ownerId, "third", "new"] }),
          ).toEqual(refusal);
          expect(await update("n1", { members: ["third"] })).toEqual(refusal);
          expect(
            await update("n1", { members: [ownerId, "third"], text: "x" }),
          ).toEqual(refusal);
          expect(await read("n1")).toEqual(doc);

          // Only taking someone else out stays in the filter
          expect(
            (await update("n1", { members: [ownerId, otherId] })).error,
          ).toBeUndefined();

          expect(
            (await update("n1", { members: [ownerId] })).error,
          ).toBeUndefined();
          expect(await read("n1")).toEqual({
            id: "n1",
            members: [ownerId],
            text: "t",
          });
          expect(
            await asOther(collectionGetOne as Handler, {
              collectionName,
              docId: "n1",
            }),
          ).toEqual(
            refused(
              "Error getting doc: Requested doc does not match permission filter",
            ),
          );
        });

        it("works on replaceOne and nested lists", async () => {
          await grant({ collectionName }, member);
          await grant(
            { collectionName },
            { "share.users": { $contains: "$user" } },
          );
          await seed({ id: "n1", members: [ownerId, otherId] });
          await seed({ id: "n2", share: { users: [ownerId, otherId], x: 1 } });

          expect(
            (await replace("n1", { members: [ownerId] })).error,
          ).toBeUndefined();
          expect(await read("n1")).toEqual({ id: "n1", members: [ownerId] });

          expect(
            await update("n2", { share: { users: [ownerId], x: 2 } }),
          ).toEqual(refused(`Error updating doc: ${moved}`));
          expect(
            (await update("n2", { share: { users: [ownerId] } })).error,
          ).toBeUndefined();
          expect(await read("n2")).toEqual({
            id: "n2",
            share: { users: [ownerId], x: 1 },
          });
        });

        it("can't empty the list", async () => {
          await grant({ collectionName }, member);
          const doc = { id: "n1", members: [otherId] };
          await seed(doc);

          expect(await update("n1", { members: [] })).toEqual(
            refused(`Error updating doc: ${moved}`),
          );
          expect(await read("n1")).toEqual(doc);
        });

        it("doesn't cover a single value: that orphans the doc", async () => {
          await grant({ collectionName }, { authorId: "$user" });
          const doc = { id: "n1", authorId: otherId };
          await seed(doc);

          expect(await update("n1", { authorId: null })).toEqual(
            refused(`Error updating doc: ${moved}`),
          );
          expect(await read("n1")).toEqual(doc);
        });

        it("doesn't cover joining", async () => {
          await grant(
            { collectionName },
            {
              $not: { members: { $contains: "$user" } },
            },
          );
          const doc = { id: "n1", members: [ownerId] };
          await seed(doc);

          expect(await update("n1", { members: [ownerId, otherId] })).toEqual(
            refused(`Error updating doc: ${moved}`),
          );
          expect(await read("n1")).toEqual(doc);
        });
      });

      it("the owner isn't held to a grantee's filter", async () => {
        await grant({ collectionName }, { authorId: "$user" });
        await seed({ id: "n1", authorId: otherId });

        const reply = await asOwner(collectionUpdateOne as Handler, {
          collectionName,
          docId: "n1",
          doc: { authorId: ownerId },
        });
        expect(reply.error).toBeUndefined();
        expect(await read("n1")).toEqual({ id: "n1", authorId: ownerId });
      });
    });

    describe("tables", () => {
      const tableName = "tasks";
      const moved = "Updated row does not match permission filter";
      const columns = [
        { name: "authorId", type: "string" },
        { name: "text", type: "string" },
        { name: "status", type: "string", default: "open" },
        { name: "at", type: "datetime" },
        { name: "members", type: "json" },
      ];
      const payload = (rowId: string, row: Record<string, unknown>) => ({
        tableName,
        rowId,
        row,
      });

      const seed = async (row: Record<string, unknown>) => {
        const reply = await asOwner(tableInsertOne as Handler, {
          tableName,
          row,
        });
        expect(reply.error).toBeUndefined();
      };
      const read = async (rowId: string) =>
        (await asOwner(tableGetOne as Handler, { tableName, rowId })).data;

      beforeEach(async () => {
        const reply = await asOwner(tablesCreate as Handler, {
          tableName,
          columns,
        });
        expect(reply.error).toBeUndefined();
      });

      it("update can't move a row out of the filter", async () => {
        await grant({ tableName }, { authorId: "$user" });
        await seed({ id: "r1", authorId: otherId, text: "mine" });
        const before = await read("r1");

        expect(
          await asOther(
            tableUpdateOne as Handler,
            payload("r1", { authorId: ownerId }),
          ),
        ).toEqual(refused(`Error updating row: ${moved}`));
        expect(await read("r1")).toEqual(before);

        expect(
          (
            await asOther(
              tableUpdateOne as Handler,
              payload("r1", { text: "edit" }),
            )
          ).error,
        ).toBeUndefined();
        expect(await read("r1")).toEqual({
          ...(before as object),
          text: "edit",
        });
      });

      it("update is checked with the value as stored", async () => {
        await grant({ tableName }, { at: "2026-01-01T00:00:00.000Z" });
        await seed({ id: "r1", at: "2026-01-01T00:00:00.000Z" });

        const reply = await asOther(
          tableUpdateOne as Handler,
          payload("r1", { at: "2026-01-01" }),
        );
        expect(reply.error).toBeUndefined();
      });

      it("changes that don't fit get the backend's refusal", async () => {
        await grant({ tableName }, { authorId: "$user" });
        await seed({ id: "r1", authorId: otherId });

        const reply = await asOther(
          tableUpdateOne as Handler,
          payload("r1", { nope: 1 }),
        );
        expect(reply.error?.message).toContain("no column nope");
      });

      it("replace can't move a row out of the filter", async () => {
        await grant({ tableName }, { authorId: "$user" });
        await seed({ id: "r1", authorId: otherId, text: "mine" });
        const before = await read("r1");

        for (const row of [{ authorId: ownerId }, { text: "no author" }]) {
          expect(
            await asOther(tableReplaceOne as Handler, payload("r1", row)),
          ).toEqual(refused(`Error replacing row: ${moved}`));
        }
        expect(await read("r1")).toEqual(before);

        expect(
          (
            await asOther(
              tableReplaceOne as Handler,
              payload("r1", { authorId: otherId, text: "new" }),
            )
          ).error,
        ).toBeUndefined();
      });

      it("taking yourself out of a list is allowed, alone", async () => {
        await grant({ tableName }, { members: { $contains: "$user" } });
        await seed({ id: "r1", members: [ownerId, otherId], text: "t" });
        const before = await read("r1");

        expect(
          await asOther(
            tableUpdateOne as Handler,
            payload("r1", { members: [ownerId], text: "x" }),
          ),
        ).toEqual(refused(`Error updating row: ${moved}`));
        expect(await read("r1")).toEqual(before);

        expect(
          (
            await asOther(
              tableUpdateOne as Handler,
              payload("r1", { members: [ownerId] }),
            )
          ).error,
        ).toBeUndefined();
        expect(await read("r1")).toEqual({
          ...(before as object),
          members: [ownerId],
        });
      });

      describe("replaceOne replaces, it doesn't create", () => {
        // Allowed to update, not to insert
        const grantUpdate = (filter?: Record<string, unknown>) =>
          asOwner(permissionsCreate as Handler, {
            permission: {
              tableName,
              granteeType: "user",
              granteeId: otherId,
              types: ["read", "update"],
              ...(filter ? { filter } : {}),
            },
          });
        const rows = async () =>
          (await asOwner(tableGetAll as Handler, { tableName })).data;
        const cantChangeId = {
          error: {
            type: ErrorTypes.BadRequest,
            message: "Error replacing row: row.id can't change",
          },
        };

        for (const filter of [undefined, { authorId: "$user" }]) {
          const grantName = filter ? "filtered" : "unfiltered";

          it(`row.id can't differ from the row's: ${grantName}`, async () => {
            await grantUpdate(filter);
            await seed({ id: "r1", authorId: otherId });
            await seed({ id: "r2", authorId: otherId });
            const before = await rows();

            for (const id of [null, "", "r2", "new"]) {
              expect(
                await asOther(
                  tableReplaceOne as Handler,
                  payload("r1", { id, authorId: otherId, text: "x" }),
                ),
              ).toEqual(cantChangeId);
            }
            expect(await rows()).toEqual(before);
          });

          it(`a missing row stays missing: ${grantName}`, async () => {
            await grantUpdate(filter);
            await seed({ id: "r1", authorId: otherId });
            const before = await rows();

            const reply = await asOther(
              tableReplaceOne as Handler,
              payload("nope", { authorId: otherId }),
            );
            expect(reply.error).toBeUndefined();
            expect(await rows()).toEqual(before);
          });
        }

        it("the row's own id in the payload is fine", async () => {
          await grantUpdate();
          await seed({ id: "r1", authorId: otherId });

          const reply = await asOther(
            tableReplaceOne as Handler,
            payload("r1", { id: "r1", authorId: otherId, text: "new" }),
          );
          expect(reply.error).toBeUndefined();
          expect(await read("r1")).toMatchObject({ id: "r1", text: "new" });
        });

        it("the owner gets the same", async () => {
          await seed({ id: "r1", authorId: otherId });
          const before = await rows();

          expect(
            await asOwner(tableReplaceOne as Handler, {
              ...payload("r1", { id: "r2" }),
            }),
          ).toEqual(cantChangeId);
          expect(
            (
              await asOwner(tableReplaceOne as Handler, {
                ...payload("nope", {}),
              })
            ).error,
          ).toBeUndefined();
          expect(await rows()).toEqual(before);
        });
      });

      it("a column default counts, on insert and replace", async () => {
        await grant({ tableName }, { status: { $ne: "open" } });
        await seed({ id: "r1", status: "closed" });
        const before = await read("r1");

        // Left out, status is "open": out of the filter
        expect(
          await asOther(tableInsertOne as Handler, {
            tableName,
            row: { id: "r2" },
          }),
        ).toEqual(
          refused(
            "Error inserting row: Inserted row does not match permission filter",
          ),
        );
        expect(
          await asOther(tableReplaceOne as Handler, payload("r1", {})),
        ).toEqual(refused(`Error replacing row: ${moved}`));
        expect(await read("r1")).toEqual(before);
      });

      it("a row outside the filter is refused for that", async () => {
        await grant({ tableName }, { authorId: "$user" });
        await seed({ id: "r1", authorId: ownerId });

        expect(
          await asOther(
            tableUpdateOne as Handler,
            payload("r1", { authorId: otherId }),
          ),
        ).toEqual(
          refused("Error updating row: Row does not match permission filter"),
        );
        expect(
          await asOther(
            tableReplaceOne as Handler,
            payload("r1", { authorId: otherId }),
          ),
        ).toEqual(
          refused(
            "Error replacing row: Requested row does not match permission filter",
          ),
        );
      });

      it("an unfiltered grant and the owner can still move a row", async () => {
        await grant({ tableName });
        await seed({ id: "r1", authorId: otherId });
        expect(
          (
            await asOther(
              tableUpdateOne as Handler,
              payload("r1", { authorId: ownerId }),
            )
          ).error,
        ).toBeUndefined();
        expect(
          (
            await asOwner(
              tableUpdateOne as Handler,
              payload("r1", { authorId: otherId }),
            )
          ).error,
        ).toBeUndefined();
        expect(await read("r1")).toMatchObject({ authorId: otherId });
      });
    });

    describe("files", () => {
      const fileId = "f1";
      const record = {
        id: fileId,
        filename: "a.txt",
        contentType: "text/plain",
        size: 3,
        path: "docs/",
        createdBy: ownerId,
      };

      function fakeBlobs(put?: () => void) {
        const blobs = new Map<string, Buffer>();
        (ctx().serverConfig as unknown as { blobStore: BlobStore }).blobStore =
          {
            async put(key: string, data: Buffer) {
              put?.();
              blobs.set(key, data);
            },
            async get() {
              return null;
            },
            async delete() {},
            async exists() {
              return false;
            },
          };
        return blobs;
      }

      async function replaceAs(contentType: string) {
        const sent: { status?: number; body?: unknown } = {};
        const res = {
          status(code: number) {
            sent.status = code;
            return res;
          },
          json(body: unknown) {
            sent.body = body;
          },
        };
        const data = Buffer.from("new content");
        await replaceFile(ctx().serverConfig)(
          {
            user: otherId,
            appId,
            params: { fileId },
            query: {},
            body: { ownerId },
            file: { buffer: data, mimetype: contentType, size: data.length },
          } as unknown as Request,
          res as unknown as Response,
        );
        return sent;
      }

      const metadata = async () =>
        (await asOwner(filesGetMetadata as Handler, { fileId })).data;

      beforeEach(async () => {
        const db = await createAppDB(
          ctx().dbs,
          getDbName(ownerId, appId),
          ownerId,
        );
        unwrap(await db.insertOne(collectionNames.files, record));
      });

      it("replacing a file out of the filter is refused, blob untouched", async () => {
        await grant(
          { collectionName: collectionNames.files },
          { contentType: "text/plain" },
        );
        const blobs = fakeBlobs();

        expect(await replaceAs("image/png")).toEqual({
          status: 403,
          body: refused(
            "Error updating file: Updated doc does not match permission filter",
          ).error,
        });
        expect(blobs.size).toBe(0);
        expect(await metadata()).toMatchObject({
          contentType: "text/plain",
          size: 3,
        });
      });

      it("replacing a file inside the filter writes metadata and blob", async () => {
        await grant(
          { collectionName: collectionNames.files },
          { path: { $startsWith: "docs/" } },
        );
        const blobs = fakeBlobs();

        const sent = await replaceAs("image/png");
        expect(sent.status).toBe(200);
        expect(blobs.size).toBe(1);
        expect(await metadata()).toMatchObject({
          contentType: "image/png",
          size: 11,
          path: "docs/",
        });
      });

      it("a failed blob write puts the metadata back", async () => {
        await grant(
          { collectionName: collectionNames.files },
          { path: { $startsWith: "docs/" } },
        );
        fakeBlobs(() => {
          throw new Error("blob store down");
        });

        const sent = await replaceAs("image/png");
        expect(sent.status).toBe(500);
        expect(await metadata()).toMatchObject({
          contentType: "text/plain",
          size: 3,
        });
      });

      describe("files:updateMetadata", () => {
        const setMetadata = (metadata: Record<string, unknown>) =>
          asOwner(filesUpdateMetadata as Handler, { fileId, metadata });
        const updateAsOther = (metadata: Record<string, unknown>) =>
          asOther(filesUpdateMetadata as Handler, { fileId, metadata });

        it("metadata out of the filter is refused", async () => {
          await setMetadata({ tier: "a" });
          await grant(
            { collectionName: collectionNames.files },
            { "metadata.tier": "a" },
          );

          expect(await updateAsOther({ tier: "b" })).toEqual(
            refused("Updated doc does not match permission filter"),
          );
          expect(await metadata()).toMatchObject({ metadata: { tier: "a" } });
        });

        it("metadata inside the filter is written", async () => {
          await setMetadata({ tier: "a" });
          await grant(
            { collectionName: collectionNames.files },
            { "metadata.tier": "a" },
          );

          const reply = await updateAsOther({ tier: "a", note: "x" });
          expect(reply.error).toBeUndefined();
          expect(await metadata()).toMatchObject({
            metadata: { tier: "a", note: "x" },
          });
        });

        it("the caller can leave a list in the metadata, nothing more", async () => {
          await setMetadata({ members: [ownerId, otherId] });
          await grant(
            { collectionName: collectionNames.files },
            { "metadata.members": { $contains: "$user" } },
          );

          expect(
            await updateAsOther({ members: [ownerId], note: "x" }),
          ).toEqual(refused("Updated doc does not match permission filter"));
          const left = await updateAsOther({ members: [ownerId] });
          expect(left.error).toBeUndefined();
          expect(await metadata()).toMatchObject({
            metadata: { members: [ownerId] },
          });
        });
      });
    });

    describe("groups", () => {
      it("a member can leave under the default grant, which then stops applying", async () => {
        const created = await asOwner(groupsCreate as Handler, {
          group: { label: "g", members: [ownerId, otherId] },
        });
        expect(created.error).toBeUndefined();
        const groupId = (created as unknown as { id: string }).id;

        const left = await asOther(groupsRemoveMember as Handler, {
          groupId,
          userId: otherId,
        });
        expect(left).toEqual({ message: "Successfully removed member" });

        const seen = await asOwner(groupsGet as Handler, { groupId });
        expect((seen.data as { members: string[] }).members).toEqual([ownerId]);
        expect(await asOther(groupsGet as Handler, { groupId })).toEqual(
          refused("Error getting group: Doc does not match permission filter"),
        );
      });

      it("the rule is the same as a collection's: joining out of a filter is refused", async () => {
        const db = await createAppDB(
          ctx().dbs,
          getDbName(ownerId, appId),
          ownerId,
        );
        // Without the default grant, which would match once they've joined
        const seeded = unwrap(
          await db.getAll<{ id: string; granteeType: string }>(
            collectionNames.permissions,
            { filter: { collectionName: collectionNames.groups } },
          ),
        );
        for (const p of seeded.filter((p) => p.granteeType === "any")) {
          unwrap(await db.deleteOne(collectionNames.permissions, p.id));
        }
        const created = await asOwner(groupsCreate as Handler, {
          group: { label: "g", members: [ownerId] },
        });
        const groupId = (created as unknown as { id: string }).id;
        await grant(
          { collectionName: collectionNames.groups },
          { $not: { members: { $contains: "$user" } } },
        );

        expect(
          await asOther(groupsAddMember as Handler, {
            groupId,
            userId: otherId,
          }),
        ).toEqual(
          refused(
            "Error updating group: Updated doc does not match permission filter",
          ),
        );
      });
    });
  });
}

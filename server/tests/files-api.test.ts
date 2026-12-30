import { describe, it, expect, beforeEach, vi } from "vitest";
import {
  filesGetMetadata,
  filesList,
  filesDelete,
  filesUpdateMetadata,
} from "../api/files.ts";
import { permissionsCreate } from "../api/permissions.ts";
import {
  downloadFile,
  uploadFile,
  MAX_PATH_LENGTH,
} from "../controllers/files.ts";
import { ErrorTypes } from "../errors/api.ts";
import type { Request, Response } from "../types/index.ts";
import { collectionNames, getDbName } from "../db/names.ts";
import { unwrap } from "../types/result.ts";
import { getDbCases } from "./helpers/db-cases.ts";
import { useTestContext, createAppDB } from "./helpers/context.ts";
import type { BlobStore } from "../blob/types.ts";

function createMockBlobStore(): BlobStore & {
  store: Map<string, { data: Buffer; contentType: string }>;
} {
  const store = new Map<string, { data: Buffer; contentType: string }>();
  return {
    store,
    async put(key: string, data: Buffer, contentType: string) {
      store.set(key, { data, contentType });
    },
    async get(key: string) {
      return store.get(key) ?? null;
    },
    async copy(from: string, to: string) {
      const blob = store.get(from);
      if (blob == null) return false;
      store.set(to, blob);
      return true;
    },
    async delete(key: string) {
      store.delete(key);
    },
    async exists(key: string) {
      return store.has(key);
    },
  };
}

function callApi<T>(
  fn: (payload: unknown, callback: (data: T) => void) => void | Promise<void>,
  payload: unknown,
): Promise<T> {
  return new Promise((resolve) => {
    void fn(payload, resolve);
  });
}

const testCases = getDbCases();

for (const t of testCases) {
  describe(`Files API – ${t.name}`, () => {
    const ctx = useTestContext({ factory: t.factory });
    let blobStore: ReturnType<typeof createMockBlobStore>;

    const userIdOwner = "fc8ebcd5-5751-4bd0-9266-2ae5bfdb0587";
    const userIdOther = "d41e0efe-3455-4df2-9a57-5075ce843f78";
    const appId = "app1";

    const socketOwner = {
      id: "sock-owner",
      userId: userIdOwner,
      appId,
      changefeeds: {} as Record<string, unknown>,
      emit: vi.fn(),
    };
    const socketOther = {
      id: "sock-other",
      userId: userIdOther,
      appId,
      changefeeds: {} as Record<string, unknown>,
      emit: vi.fn(),
    };

    beforeEach(async () => {
      const { db, dbs, serverConfig } = ctx();
      blobStore = createMockBlobStore();
      (serverConfig as unknown as Record<string, unknown>).blobStore =
        blobStore;

      // Create app CollectionDB
      await createAppDB(dbs, getDbName(userIdOwner, appId), userIdOwner);

      // Create users & teams
      unwrap(
        await db.insertOne(collectionNames.users, {
          id: userIdOwner,
          name: "Owner",
          handle: "owner",
          email: "owner@test.com",
        }),
      );
      unwrap(
        await db.insertOne(collectionNames.teams, {
          id: userIdOwner,
          name: "Me",
          ownerType: "user",
          ownerId: userIdOwner,
          primary: true,
          admins: [userIdOwner],
          members: [],
          requests: [],
          invites: [],
        }),
      );
      unwrap(
        await db.insertOne(collectionNames.users, {
          id: userIdOther,
          name: "Other",
          handle: "other",
          email: "other@test.com",
        }),
      );
      unwrap(
        await db.insertOne(collectionNames.teams, {
          id: userIdOther,
          name: "Me",
          ownerType: "user",
          ownerId: userIdOther,
          primary: true,
          admins: [userIdOther],
          members: [],
          requests: [],
          invites: [],
        }),
      );
    });

    // Helper: insert a file record directly into the _files collection and blob store
    async function insertFile(opts: {
      id: string;
      filename: string;
      contentType: string;
      data: Buffer;
      path?: string;
      metadata?: Record<string, unknown>;
    }) {
      const appDbName = getDbName(userIdOwner, appId);
      const appDb = unwrap(await ctx().appData.open(appDbName)).db;
      const record = {
        id: opts.id,
        filename: opts.filename,
        contentType: opts.contentType,
        size: opts.data.length,
        path: opts.path ?? "",
        createdAt: new Date().toISOString(),
        createdBy: userIdOwner,
        ...(opts.metadata === undefined ? {} : { metadata: opts.metadata }),
      };
      unwrap(await appDb.insertOne(collectionNames.files, record));
      await blobStore.put(
        `${appDbName}/${opts.id}`,
        opts.data,
        opts.contentType,
      );
      return record;
    }

    describe("filesGetMetadata", () => {
      it("returns file metadata for existing file", async () => {
        const file = await insertFile({
          id: "file-1",
          filename: "test.txt",
          contentType: "text/plain",
          data: Buffer.from("hello"),
        });

        const result = await callApi(
          filesGetMetadata(ctx().serverConfig).bind(socketOwner),
          { fileId: "file-1" },
        );

        expect(result).toHaveProperty("data");
        expect(
          (result as { data: Record<string, unknown> }).data,
        ).toMatchObject({
          id: "file-1",
          filename: "test.txt",
          contentType: "text/plain",
          size: file.size,
        });
      });

      it("returns null for non-existent file", async () => {
        const result = await callApi(
          filesGetMetadata(ctx().serverConfig).bind(socketOwner),
          { fileId: "nonexistent" },
        );

        expect((result as { data: unknown }).data).toBeNull();
      });
    });

    describe("filesList", () => {
      it("lists files at root path", async () => {
        await insertFile({
          id: "f1",
          filename: "a.txt",
          contentType: "text/plain",
          data: Buffer.from("a"),
        });
        await insertFile({
          id: "f2",
          filename: "b.txt",
          contentType: "text/plain",
          data: Buffer.from("b"),
        });

        const result = (await callApi(
          filesList(ctx().serverConfig).bind(socketOwner),
          {},
        )) as { data: { files: unknown[]; directories: string[] } };

        expect(result.data.files).toHaveLength(2);
      });

      it("lists files filtered by path", async () => {
        await insertFile({
          id: "f1",
          filename: "a.txt",
          contentType: "text/plain",
          data: Buffer.from("a"),
          path: "images/",
        });
        await insertFile({
          id: "f2",
          filename: "b.txt",
          contentType: "text/plain",
          data: Buffer.from("b"),
          path: "docs/",
        });

        const result = (await callApi(
          filesList(ctx().serverConfig).bind(socketOwner),
          { path: "images/", depth: "one" },
        )) as { data: { files: unknown[]; directories: string[] } };

        expect(result.data.files).toHaveLength(1);
        expect((result.data.files[0] as { id: string }).id).toBe("f1");
      });

      it("lists all files recursively with depth 'all'", async () => {
        await insertFile({
          id: "f1",
          filename: "a.txt",
          contentType: "text/plain",
          data: Buffer.from("a"),
          path: "images/",
        });
        await insertFile({
          id: "f2",
          filename: "b.txt",
          contentType: "text/plain",
          data: Buffer.from("b"),
          path: "images/avatars/",
        });

        const result = (await callApi(
          filesList(ctx().serverConfig).bind(socketOwner),
          { path: "images/", depth: "all" },
        )) as { data: { files: unknown[]; directories: string[] } };

        expect(result.data.files).toHaveLength(2);
        expect(result.data.directories).toEqual([]);
      });

      it("derives subdirectories with depth 'one'", async () => {
        await insertFile({
          id: "f1",
          filename: "a.txt",
          contentType: "text/plain",
          data: Buffer.from("a"),
          path: "images/avatars/",
        });
        await insertFile({
          id: "f2",
          filename: "b.txt",
          contentType: "text/plain",
          data: Buffer.from("b"),
          path: "images/photos/",
        });

        const result = (await callApi(
          filesList(ctx().serverConfig).bind(socketOwner),
          { path: "images/", depth: "one" },
        )) as { data: { files: unknown[]; directories: string[] } };

        expect(result.data.files).toHaveLength(0);
        expect(result.data.directories).toEqual(["avatars/", "photos/"]);
      });
    });

    describe("filesDelete", () => {
      it("deletes an existing file, its blob to the trash", async () => {
        await insertFile({
          id: "del-1",
          filename: "delete-me.txt",
          contentType: "text/plain",
          data: Buffer.from("bye"),
        });

        const result = await callApi(
          filesDelete(ctx().serverConfig).bind(socketOwner),
          { fileId: "del-1" },
        );

        expect(result).toMatchObject({ message: "Deleted" });

        const dbName = getDbName(userIdOwner, appId);
        expect(await blobStore.exists(`${dbName}/del-1`)).toBe(false);
        expect(blobStore.store.get(`trash/${dbName}/del-1`)?.data).toEqual(
          Buffer.from("bye"),
        );

        // Verify metadata is gone
        const meta = await callApi(
          filesGetMetadata(ctx().serverConfig).bind(socketOwner),
          { fileId: "del-1" },
        );
        expect((meta as { data: unknown }).data).toBeNull();
      });

      it("deletes the row before the blob", async () => {
        await insertFile({
          id: "del-2",
          filename: "order.txt",
          contentType: "text/plain",
          data: Buffer.from("x"),
        });
        const dbName = getDbName(userIdOwner, appId);
        const { stores } = unwrap(await ctx().appData.open(dbName));
        let rowAtBlobMove: unknown = "not called";
        vi.spyOn(blobStore, "copy").mockImplementationOnce(async () => {
          rowAtBlobMove = await stores.files.getById("del-2");
          return true;
        });

        const result = await callApi(
          filesDelete(ctx().serverConfig).bind(socketOwner),
          { fileId: "del-2" },
        );

        expect(result).toMatchObject({ message: "Deleted" });
        expect(rowAtBlobMove).toEqual({ success: true, value: null });
      });

      it("a blob that can't be moved leaves the file deleted", async () => {
        await insertFile({
          id: "del-3",
          filename: "stuck.txt",
          contentType: "text/plain",
          data: Buffer.from("x"),
        });
        vi.spyOn(blobStore, "copy").mockRejectedValueOnce(
          new Error("storage down"),
        );

        const result = await callApi(
          filesDelete(ctx().serverConfig).bind(socketOwner),
          { fileId: "del-3" },
        );

        expect(result).toMatchObject({ message: "Deleted" });
        const meta = await callApi(
          filesGetMetadata(ctx().serverConfig).bind(socketOwner),
          { fileId: "del-3" },
        );
        expect((meta as { data: unknown }).data).toBeNull();
      });

      it("returns error for non-existent file", async () => {
        const result = await callApi(
          filesDelete(ctx().serverConfig).bind(socketOwner),
          { fileId: "nonexistent" },
        );

        expect(result).toHaveProperty("message", "File not found");
      });
    });

    describe("custom metadata", () => {
      it("a filter on it selects files on every backend", async () => {
        const data = Buffer.from("art");
        const file = (id: string, tiers: string[]) =>
          insertFile({
            id,
            filename: `${id}.png`,
            contentType: "image/png",
            data,
            metadata: { tiers },
          });
        await file("meta-a", ["t1", "t2"]);
        await file("meta-b", ["t3"]);

        const result = await callApi(
          filesList(ctx().serverConfig).bind(socketOwner),
          { filter: { "metadata.tiers": { $containsAny: ["t2", "t9"] } } },
        );
        expect(
          (result as { data: { files: { id: string }[] } }).data.files.map(
            (f) => f.id,
          ),
        ).toEqual(["meta-a"]);
      });

      it("a grant filtered on it lets through only what matches", async () => {
        const data = Buffer.from("art");
        await insertFile({
          id: "meta-mine",
          filename: "mine.png",
          contentType: "image/png",
          data,
          metadata: { fans: [userIdOther] },
        });
        await insertFile({
          id: "meta-theirs",
          filename: "theirs.png",
          contentType: "image/png",
          data,
          metadata: { fans: ["someone"] },
        });
        await callApi(permissionsCreate(ctx().serverConfig).bind(socketOwner), {
          permission: {
            collectionName: collectionNames.files,
            granteeType: "any",
            types: ["read"],
            filter: { "metadata.fans": { $contains: "$user" } },
          },
        });

        const get = (fileId: string) =>
          callApi(filesGetMetadata(ctx().serverConfig).bind(socketOther), {
            fileId,
            ownerId: userIdOwner,
          });
        expect(await get("meta-mine")).toMatchObject({
          data: { id: "meta-mine" },
        });
        expect(await get("meta-theirs")).toMatchObject({
          error: { type: ErrorTypes.NoPermission },
        });

        // The file exists for the REST download as for the socket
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
        await downloadFile(ctx().serverConfig)(
          {
            user: userIdOther,
            appId,
            params: { fileId: "meta-theirs" },
            query: { ownerId: userIdOwner },
            body: {},
          } as unknown as Request,
          res as unknown as Response,
        );
        expect(sent).toMatchObject({
          status: 403,
          body: { type: ErrorTypes.NoPermission },
        });
      });

      it("updates, keeping the rest of the file", async () => {
        await insertFile({
          id: "meta-up",
          filename: "up.png",
          contentType: "image/png",
          data: Buffer.from("art"),
          metadata: { a: 1, b: 2 },
        });
        const result = await callApi(
          filesUpdateMetadata(ctx().serverConfig).bind(socketOwner),
          { fileId: "meta-up", metadata: { a: 3 } },
        );
        expect(result).toMatchObject({
          data: { id: "meta-up", filename: "up.png", metadata: { a: 3 } },
        });
        expect(
          await callApi(
            filesGetMetadata(ctx().serverConfig).bind(socketOwner),
            {
              fileId: "meta-up",
            },
          ),
        ).toMatchObject({ data: { metadata: { a: 3 } } });
      });

      it("refuses an update without permission, changing nothing", async () => {
        await insertFile({
          id: "meta-no",
          filename: "no.png",
          contentType: "image/png",
          data: Buffer.from("art"),
          metadata: { a: 1 },
        });
        await callApi(permissionsCreate(ctx().serverConfig).bind(socketOwner), {
          permission: {
            collectionName: collectionNames.files,
            granteeType: "user",
            granteeId: userIdOther,
            types: ["read"],
          },
        });
        const result = await callApi(
          filesUpdateMetadata(ctx().serverConfig).bind(socketOther),
          { fileId: "meta-no", ownerId: userIdOwner, metadata: { a: 2 } },
        );
        expect(result).toMatchObject({
          error: { type: ErrorTypes.NoPermission },
        });
        expect(
          await callApi(
            filesGetMetadata(ctx().serverConfig).bind(socketOwner),
            {
              fileId: "meta-no",
            },
          ),
        ).toMatchObject({ data: { metadata: { a: 1 } } });
      });

      it("refuses metadata over 4 KB", async () => {
        const result = await callApi(
          filesUpdateMetadata(ctx().serverConfig).bind(socketOwner),
          { fileId: "any", metadata: { a: "x".repeat(5000) } },
        );
        expect(result).toMatchObject({
          error: { type: ErrorTypes.BadRequest },
        });
      });
    });

    describe("DB storage of file records", () => {
      async function upload(body: Record<string, unknown>) {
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
        await uploadFile(ctx().serverConfig)(
          {
            user: userIdOwner,
            appId,
            params: {},
            query: {},
            body,
            file: {
              originalname: "empty.txt",
              mimetype: "text/plain",
              size: 0,
              buffer: Buffer.alloc(0),
            },
          } as unknown as Request,
          res as unknown as Response,
        );
        return sent;
      }

      const ownerFiles = async () =>
        unwrap(
          await unwrap(
            await ctx().appData.open(getDbName(userIdOwner, appId)),
          ).db.getAll(collectionNames.files),
        );

      it("refuses a path that's too long", async () => {
        expect(await upload({ path: "p".repeat(MAX_PATH_LENGTH + 1) })).toEqual(
          {
            status: 400,
            body: {
              type: ErrorTypes.BadRequest,
              message: `path must be a string of at most ${MAX_PATH_LENGTH} characters`,
            },
          },
        );
        expect(blobStore.store.size).toBe(0);
        expect(await ownerFiles()).toEqual([]);
      });

      it("takes a path at the limit", async () => {
        const path = "p".repeat(MAX_PATH_LENGTH - 1) + "/";
        expect(await upload({ path })).toMatchObject({
          status: 201,
          body: { data: { path } },
        });
      });
    });

    describe("uploading through a grant filtered on metadata", () => {
      async function uploadTier(tier: string) {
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
        const data = Buffer.from("art");
        await uploadFile(ctx().serverConfig)(
          {
            user: userIdOther,
            appId,
            params: {},
            query: {},
            body: {
              ownerId: userIdOwner,
              metadata: JSON.stringify({ tier }),
            },
            file: {
              originalname: "art.png",
              mimetype: "image/png",
              size: data.length,
              buffer: data,
            },
          } as unknown as Request,
          res as unknown as Response,
        );
        return sent;
      }

      const ownerFiles = async () =>
        unwrap(
          await unwrap(
            await ctx().appData.open(getDbName(userIdOwner, appId)),
          ).db.getAll(collectionNames.files),
        );

      beforeEach(async () => {
        await callApi(permissionsCreate(ctx().serverConfig).bind(socketOwner), {
          permission: {
            collectionName: collectionNames.files,
            granteeType: "user",
            granteeId: userIdOther,
            types: ["insert"],
            filter: { "metadata.tier": "a" },
          },
        });
      });

      it("metadata out of the filter is refused, blob deleted", async () => {
        const put = vi.spyOn(blobStore, "put");

        expect(await uploadTier("b")).toEqual({
          status: 403,
          body: {
            type: ErrorTypes.NoPermission,
            message:
              "Error uploading file: Inserted doc does not match permission filter",
          },
        });
        expect(put).toHaveBeenCalledOnce();
        expect(blobStore.store.size).toBe(0);
        expect(await ownerFiles()).toEqual([]);
      });

      it("metadata in the filter is saved, blob kept", async () => {
        expect(await uploadTier("a")).toMatchObject({
          status: 201,
          body: { data: { metadata: { tier: "a" } } },
        });
        expect(blobStore.store.size).toBe(1);
        expect(await ownerFiles()).toMatchObject([{ metadata: { tier: "a" } }]);
      });

      it("any other failed save stays 500, blob deleted", async () => {
        const { appData } = ctx().serverConfig;
        const openFor = appData.openFor.bind(appData);
        vi.spyOn(appData, "openFor").mockImplementationOnce(async (req) => {
          const opened = unwrap(await openFor(req));
          opened.stores.files.insert = async () => ({
            success: false,
            error: { type: "EXTERNAL_ERROR", message: "connection lost" },
          });
          return { success: true, value: opened };
        });

        expect(await uploadTier("a")).toEqual({
          status: 500,
          body: {
            type: ErrorTypes.Unspecified,
            message: "Failed to save file metadata",
          },
        });
        expect(blobStore.store.size).toBe(0);
      });
    });

    describe("permissions", () => {
      it("other user cannot access files without permission", async () => {
        await insertFile({
          id: "priv-1",
          filename: "private.txt",
          contentType: "text/plain",
          data: Buffer.from("secret"),
        });

        const result = await callApi(
          filesGetMetadata(ctx().serverConfig).bind(socketOther),
          { fileId: "priv-1", ownerId: userIdOwner },
        );

        expect(result).toHaveProperty("error");
      });

      it("REST and socket refuse the same read the same way", async () => {
        await insertFile({
          id: "priv-2",
          filename: "private.txt",
          contentType: "text/plain",
          data: Buffer.from("secret"),
        });
        const refusal = `No (read) permissions set for this user and this collection (${collectionNames.files})`;

        const socketResult = await callApi(
          filesGetMetadata(ctx().serverConfig).bind(socketOther),
          { fileId: "priv-2", ownerId: userIdOwner },
        );
        expect(socketResult).toEqual({
          error: { type: ErrorTypes.NoPermission, message: refusal },
        });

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
        const req = {
          user: userIdOther,
          appId,
          params: { fileId: "priv-2" },
          query: { ownerId: userIdOwner },
          body: {},
        };
        await downloadFile(ctx().serverConfig)(
          req as unknown as Request,
          res as unknown as Response,
        );
        expect(sent).toEqual({
          status: 403,
          body: { type: ErrorTypes.NoPermission, message: refusal },
        });
      });

      it("other user can access files after being granted read permission", async () => {
        await insertFile({
          id: "shared-1",
          filename: "shared.txt",
          contentType: "text/plain",
          data: Buffer.from("shared"),
        });

        // Grant read permission on _files to other user
        await callApi(permissionsCreate(ctx().serverConfig).bind(socketOwner), {
          permission: {
            collectionName: collectionNames.files,
            granteeType: "user",
            granteeId: userIdOther,
            types: ["read"],
          },
        });

        const result = await callApi(
          filesGetMetadata(ctx().serverConfig).bind(socketOther),
          { fileId: "shared-1", ownerId: userIdOwner },
        );

        expect(result).toHaveProperty("data");
        expect(
          (result as { data: Record<string, unknown> }).data,
        ).toMatchObject({
          id: "shared-1",
          filename: "shared.txt",
        });
      });

      it("other user cannot delete files with only read permission", async () => {
        await insertFile({
          id: "no-del-1",
          filename: "nodelete.txt",
          contentType: "text/plain",
          data: Buffer.from("nope"),
        });

        // Grant only read
        await callApi(permissionsCreate(ctx().serverConfig).bind(socketOwner), {
          permission: {
            collectionName: collectionNames.files,
            granteeType: "user",
            granteeId: userIdOther,
            types: ["read"],
          },
        });

        const result = await callApi(
          filesDelete(ctx().serverConfig).bind(socketOther),
          { fileId: "no-del-1", ownerId: userIdOwner },
        );

        expect(result).toHaveProperty("error");
      });
    });
  });
}

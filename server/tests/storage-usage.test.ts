import request from "supertest";
import type http from "http";

import { getDbCases } from "./helpers/db-cases.ts";
import { useTestContext, createAppDB } from "./helpers/context.ts";
import { collectionNames, getDbName } from "../db/names.ts";
import { unwrap } from "../types/result.ts";
import { server } from "../server.ts";
import { loginToken } from "./helpers/login.ts";
import type { StorageItem } from "../types/api-responses.ts";

const mb = 1024 * 1024;

for (const { factory, name } of getDbCases()) {
  describe(`GET /users/storage - ${name}`, () => {
    const ctx = useTestContext({ factory });
    const me = "5a0a6e00-5707-4a6e-8a6e-000000000001";
    const other = "5a0a6e00-5707-4a6e-8a6e-000000000002";
    let app: http.Server | undefined;
    afterEach(() => app?.close());

    function team(id: string, fields: Record<string, unknown>) {
      return {
        id,
        admins: [],
        members: [],
        requests: [],
        invites: [],
        primary: false,
        createdAt: new Date().toISOString(),
        ...fields,
      };
    }

    async function withFile(dbName: string, size: number) {
      const { dbs } = ctx();
      const appDb = await createAppDB(dbs, dbName, me);
      unwrap(
        await appDb.insertOne(collectionNames.files, {
          id: "f1",
          filename: "a.bin",
          contentType: "application/octet-stream",
          size,
          path: "",
          createdAt: new Date().toISOString(),
          createdBy: me,
        }),
      );
    }

    beforeEach(async () => {
      const { db } = ctx();
      for (const [id, handle] of [
        [me, "me"],
        [other, "other"],
      ] as const) {
        unwrap(
          await db.insertOne(collectionNames.users, {
            id,
            handle,
            name: handle,
            email: `${handle}@example.com`,
          }),
        );
        unwrap(
          await db.insertOne(
            collectionNames.teams,
            team(id, {
              name: handle,
              ownerType: "user",
              ownerId: id,
              primary: true,
            }),
          ),
        );
      }
      unwrap(
        await db.insertOne(
          collectionNames.teams,
          team("proj", { name: "Project", ownerType: "user", ownerId: me }),
        ),
      );
      unwrap(
        await db.insertOne(
          collectionNames.teams,
          team("my-app", {
            name: "My App",
            ownerType: "user",
            ownerId: me,
            kind: "app",
          }),
        ),
      );
      unwrap(
        await db.insertOne(collectionNames.apps, {
          id: "my-app",
          ownerId: me,
          name: "My App",
          url: "http://localhost:5199",
          redirectUris: [],
          site: {
            slug: "my-app",
            deployId: "d2",
            deploys: [
              { id: "d1", createdAt: "2026-12-01", files: 2, bytes: 3000 },
              { id: "d2", createdAt: "2026-12-02", files: 1, bytes: 1000 },
            ],
          },
        }),
      );
      unwrap(
        await db.insertOne(collectionNames.apps, {
          id: "their-app",
          ownerId: other,
          name: "Their App",
          url: "http://localhost:5198",
          redirectUris: [],
        }),
      );
      await withFile(getDbName(me, "their-app"), 5 * mb);
      await withFile(getDbName("my-app", "my-app"), 2 * mb);
      await withFile(getDbName("proj", "their-app"), 1 * mb);
      await withFile(getDbName(other, "their-app"), 9 * mb);
    });

    it("lists your DBs with their files and your sites, biggest first", async () => {
      const { serverConfig } = ctx();
      (serverConfig as Record<string, unknown>).frontendDir = "./";
      app = server(serverConfig);
      const res = await request(app)
        .get("/api/v1/users/storage")
        .set(
          "Authorization",
          `Bearer ${await loginToken(serverConfig.stores, me)}`,
        );
      expect(res.status).toBe(200);
      const items = res.body as StorageItem[];
      expect(
        items.map((i) => [i.kind, i.appName, i.teamName, i.fileBytes]),
      ).toEqual([
        ["own", "Their App", undefined, 5 * mb],
        ["app", "My App", undefined, 2 * mb],
        ["team", "Their App", "Project", 1 * mb],
        ["site", "My App", undefined, 4000],
      ]);
      expect(items[3]!.dbBytes).toBe(0);
      for (const i of items.slice(0, 3)) {
        if (i.dbBytes !== null) expect(i.dbBytes).toBeGreaterThan(0);
      }
    });
  });
}

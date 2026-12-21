/** Core has no limits: nothing is limited by account */
import request from "supertest";
import type http from "http";

import { server } from "../server.ts";
import { loginToken } from "./helpers/login.ts";
import {
  checkBlobStorageQuota,
  checkStorageQuota,
} from "../db/lifecycle/quota.ts";
import { collectionNames } from "../db/names.ts";
import { unwrap } from "../types/result.ts";
import { fillClaims } from "../bazaar/fill.ts";
import { localStores } from "../bazaar/stores.ts";
import { getDbCases } from "./helpers/db-cases.ts";
import { useTestContext } from "./helpers/context.ts";
import {
  seedOrganization,
  seedOrgTeam,
  seedUserWithTeam,
} from "./helpers/seed.ts";
import { GB } from "./helpers/fixtures.ts";

for (const { factory, name } of getDbCases()) {
  describe(`No limits - ${name}`, () => {
    const ctx = useTestContext({ factory });
    const ana = "ana-no-limits";
    const ben = "ben-no-limits";
    const orgId = "org-no-limits";
    let app: http.Server;

    const as = async (userId: string) =>
      `Bearer ${await loginToken(ctx().serverConfig.stores, userId)}`;

    beforeEach(async () => {
      const { db, serverConfig } = ctx();
      await seedUserWithTeam(db, ana, { handle: "ananolimit" });
      await seedUserWithTeam(db, ben, { handle: "bennolimit" });
      await seedOrganization(db, orgId, [ana]);
      await seedOrgTeam(db, orgId, orgId, { admins: [ana] });
      // Invites find users by their claimed handle
      unwrap(await fillClaims(localStores(ctx().stores)));
      app = server({ ...serverConfig, frontendDir: "./" });
    });

    afterEach(() => {
      app.close();
    });

    it("lets a user write however much they store", async () => {
      const { db, stores } = ctx();
      unwrap(
        await db.updateOne(collectionNames.users, {
          id: ana,
          dbStorageUsedBytes: 100 * GB,
          blobStorageUsedBytes: 100 * GB,
        }),
      );
      expect(await checkStorageQuota(stores, ana, ana)).toEqual({
        success: true,
        value: undefined,
      });
      expect(await checkBlobStorageQuota(stores, ana, ana)).toEqual({
        success: true,
        value: undefined,
      });
    });

    it("lets an org without a subscription take members", async () => {
      const invited = await request(app)
        .put(`/api/v1/teams/${orgId}/inviteMember`)
        .set("Authorization", await as(ana))
        .send({ query: "bennolimit" });
      expect(invited.status, invited.text).toBe(200);
      const accepted = await request(app)
        .put(`/api/v1/teams/${orgId}/acceptInvite`)
        .set("Authorization", await as(ben));
      expect(accepted.status, accepted.text).toBe(200);
      const team = unwrap(await ctx().stores.teams.getById(orgId));
      expect(team?.members).toEqual([ben]);
    });

    it("lets any user create teams", async () => {
      for (const teamName of ["One", "Two", "Three"]) {
        const res = await request(app)
          .post("/api/v1/teams")
          .set("Authorization", await as(ana))
          .send({ name: teamName, ownerId: ana });
        expect(res.status, res.text).toBe(200);
      }
    });

    it("takes no fee on sales: there are none", async () => {
      const res = await request(app)
        .post("/api/v1/apps")
        .set("Authorization", await as(ana))
        .send({
          name: "Fee app",
          url: "http://localhost:8080",
          redirectUris: ["http://localhost:8080"],
          feePercent: 1,
        });
      expect(res.status).toBe(400);
      expect(res.body.message).toBe("feePercent must be at most 0");
    });
  });
}

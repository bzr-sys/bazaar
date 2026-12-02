import request from "supertest";
import type http from "http";

import { genAuthToken } from "../controllers/login.ts";
import { server } from "../server.ts";
import { getDbCases } from "./helpers/db-cases.ts";
import { useTestContextOnce } from "./helpers/context.ts";
import type { ServerConfig } from "../types/config.ts";
import {
  seedOrgTeam,
  seedOrganization,
  seedUserWithTeam,
} from "./helpers/seed.ts";

for (const { factory, name } of getDbCases()) {
  describe(name, () => {
    /** Fields of a user or org record no client gets */
    const secret = ["workosUserId", "authProvider"];

    /** What the dashboard gets of user and org records */
    describe("user and org records sent to clients", () => {
      const ctx = useTestContextOnce({ factory });
      const api = "/api/v1";
      const [admin, teamAdmin, member, invited, outsider, requester, joining] =
        [
          "sr-admin",
          "sr-team-admin",
          "sr-member",
          "sr-invited",
          "sr-outsider",
          "sr-requester",
          "sr-joining",
        ];
      const org = "sr-org";
      let httpServer: http.Server;

      const get = (userId: string, path: string) =>
        request(httpServer)
          .get(`${api}${path}`)
          .set(
            "Authorization",
            `Bearer ${genAuthToken(userId, ctx().serverConfig.jwtPrivateKey)}`,
          );

      beforeAll(async () => {
        const { db, serverConfig } = ctx();
        const sc = serverConfig as Record<string, unknown>;
        sc.frontendDir = "./";
        httpServer = server(serverConfig as unknown as ServerConfig);

        for (const id of [
          admin,
          teamAdmin,
          member,
          invited,
          outsider,
          requester,
          joining,
        ]) {
          await seedUserWithTeam(db, id, {
            workosUserId: `workos-${id}`,
            authProvider: "workos",
            emailVerified: true,
          });
        }
        await seedOrganization(db, org, [admin], {
          createdAt: new Date().toISOString(),
        });
        await seedOrgTeam(db, org, org, {
          admins: [admin, teamAdmin],
          members: [member],
          invites: [invited],
          requests: [requester],
        });
      });

      afterAll(() => {
        httpServer?.close();
      });

      const keysOf = (row: object) => Object.keys(row);

      it("sends you your own record without provider IDs", async () => {
        const me = await get(admin, "/users");
        expect(me.status).toBe(200);
        expect(me.body).toMatchObject({
          id: admin,
          email: `${admin}@bazaar.test`,
        });
        for (const key of secret) expect(keysOf(me.body)).not.toContain(key);
      });

      const publicKeys = ["id", "handle", "name", "primaryTeam"];
      const inviteeKeys = [...publicKeys, "admins"];
      const memberKeys = [...inviteeKeys, "createdAt"];
      const fullTeam = {
        admins: [admin, teamAdmin],
        members: [member],
        invites: [invited],
        requests: [requester],
      };
      const teamShownToStrangers = {
        admins: [],
        members: [],
        invites: [],
        requests: [],
      };

      it("sends an org by the viewer's tier", async () => {
        const mine = async (userId: string) => {
          const res = await get(userId, "/organizations");
          expect(res.status).toBe(200);
          return res.body.find((o: { id: string }) => o.id === org);
        };

        const asOwner = await mine(admin);
        expect(asOwner).toMatchObject({
          primaryTeam: fullTeam,
        });
        for (const key of secret) expect(keysOf(asOwner)).not.toContain(key);

        const asTeamAdmin = await mine(teamAdmin);
        expect(keysOf(asTeamAdmin).sort()).toEqual(memberKeys.sort());
        expect(asTeamAdmin.primaryTeam).toMatchObject(fullTeam);

        const asMember = await mine(member);
        expect(keysOf(asMember).sort()).toEqual(memberKeys.sort());
        expect(asMember).toMatchObject({
          admins: [admin],
          primaryTeam: { ...fullTeam, invites: [], requests: [] },
        });

        const asInvited = await mine(invited);
        expect(keysOf(asInvited).sort()).toEqual(inviteeKeys.sort());
        expect(asInvited.primaryTeam).toMatchObject({
          ...teamShownToStrangers,
          admins: [admin, teamAdmin],
          invites: [invited],
        });

        const asRequester = await mine(requester);
        expect(keysOf(asRequester).sort()).toEqual(publicKeys.sort());
        expect(asRequester.primaryTeam).toMatchObject({
          ...teamShownToStrangers,
          requests: [requester],
        });
      });

      it("shows a stranger only an org's name", async () => {
        const res = await get(outsider, `/organizations/${org}`);
        expect(res.status).toBe(200);
        expect(keysOf(res.body).sort()).toEqual(publicKeys.sort());
        expect(res.body.primaryTeam).toMatchObject(teamShownToStrangers);
      });

      const find = (userId: string) =>
        request(httpServer)
          .post(`${api}/organizations/find`)
          .set(
            "Authorization",
            `Bearer ${genAuthToken(userId, ctx().serverConfig.jwtPrivateKey)}`,
          )
          .send({ query: org });

      it("finding an org tells a stranger no more of it", async () => {
        const res = await find(outsider);
        expect(res.status).toBe(200);
        expect(res.body).toHaveLength(1);
        expect(keysOf(res.body[0]).sort()).toEqual(publicKeys.sort());
        expect(res.body[0].primaryTeam).toMatchObject(teamShownToStrangers);
      });

      it("finding an org tells someone invited the team's admins and their own invite, and its owner everything", async () => {
        expect((await find(invited)).body[0].primaryTeam).toMatchObject({
          ...teamShownToStrangers,
          admins: [admin, teamAdmin],
          invites: [invited],
        });
        expect((await find(admin)).body[0].primaryTeam).toMatchObject(fullTeam);
      });

      it("listing your teams tells each viewer what their tier shows", async () => {
        const team = async (userId: string, path: string) => {
          const res = await get(userId, path);
          expect(res.status).toBe(200);
          const found = res.body.find((t: { id: string }) => t.id === org);
          return path === "/teams" ? found : found.primaryTeam;
        };
        for (const path of ["/teams", "/organizations"]) {
          expect(await team(invited, path)).toMatchObject({
            ...teamShownToStrangers,
            admins: [admin, teamAdmin],
            invites: [invited],
          });
          expect(await team(requester, path)).toMatchObject({
            ...teamShownToStrangers,
            requests: [requester],
          });
          expect(await team(member, path)).toMatchObject({
            ...fullTeam,
            invites: [],
            requests: [],
          });
          expect(await team(teamAdmin, path)).toMatchObject(fullTeam);
        }
      });

      it("asking to join tells the asker no more of the team", async () => {
        const res = await request(httpServer)
          .put(`${api}/teams/${org}/requestMembership`)
          .set(
            "Authorization",
            `Bearer ${genAuthToken(joining, ctx().serverConfig.jwtPrivateKey)}`,
          );
        expect(res.status).toBe(200);
        expect(res.body).toMatchObject({
          ...teamShownToStrangers,
          requests: [joining],
        });
      });
    });
  });
}

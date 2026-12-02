import { collectionNames } from "../db/names.ts";
import { getDbCases } from "./helpers/db-cases.ts";
import { useTestContext } from "./helpers/context.ts";
import type { Request, Response } from "../types/express.ts";
import type { TeamRecord } from "../types/index.ts";
import {
  inviteMember,
  acceptInvite,
  requestMembership,
  acceptRequest,
} from "../controllers/teams.ts";
import { unwrap } from "../types/result.ts";

function mockReq(
  user: string,
  params: Record<string, string> = {},
  body: unknown = {},
  query: Record<string, string> = {},
): Request {
  return { user, params, body, query } as unknown as Request;
}

function mockRes(): Response & { statusCode: number; body: unknown } {
  const res = {
    statusCode: 200,
    body: null as unknown,
    status(code: number) {
      res.statusCode = code;
      return res;
    },
    json(data: unknown) {
      res.body = data;
      return res;
    },
    send(data: unknown) {
      res.body = data;
      return res;
    },
  };
  return res as unknown as Response & { statusCode: number; body: unknown };
}

const testCases = getDbCases();

const adminUser = "ept-admin";
const userA = "ept-user-a";
const userB = "ept-user-b";
const orgId = "ept-org";
const primaryTeamId = orgId; // primary team ID === org ID
const subTeamId = "ept-sub-team";

for (const t of testCases) {
  describe(`ensureInPrimaryTeam - ${t.name}`, () => {
    const ctx = useTestContext({
      factory: t.factory,
    });

    beforeEach(async () => {
      const { db } = ctx();

      // Create users
      for (const [id, name, handle] of [
        [adminUser, "Admin", "admin"],
        [userA, "User A", "usera"],
        [userB, "User B", "userb"],
      ] as const) {
        await db.insertOne(collectionNames.users, {
          id,
          name,
          handle,
          email: `${handle}@test.com`,
        });
        // The claims, as users get them on onboarding
        await db.insertOne(collectionNames.handles, {
          id: handle,
          ownerId: id,
          ownerType: "user",
        });
      }

      // Create org with active subscription
      await db.insertOne(collectionNames.organizations, {
        id: orgId,
        name: "Test Org",
        handle: "testorg",
        admins: [adminUser],
      });

      await db.insertOne(collectionNames.handles, {
        id: "testorg",
        ownerId: orgId,
        ownerType: "org",
      });

      // Primary org team — admin is the only member
      await db.insertOne(collectionNames.teams, {
        id: primaryTeamId,
        name: "Primary Team",
        ownerType: "org",
        ownerId: orgId,
        primary: true,
        admins: [adminUser],
        members: [],
        requests: [],
        invites: [],
      });

      // Sub-team — admin is admin, no members yet
      await db.insertOne(collectionNames.teams, {
        id: subTeamId,
        name: "Sub Team",
        ownerType: "org",
        ownerId: orgId,
        primary: false,
        admins: [adminUser],
        members: [],
        requests: [],
        invites: [],
      });
    });

    async function getTeam(teamId: string): Promise<TeamRecord> {
      return unwrap(
        await ctx().db.getOne<TeamRecord>(collectionNames.teams, teamId),
      )!;
    }

    // --- acceptInvite on sub-team ---

    test("acceptInvite on sub-team adds user to primary team", async () => {
      // Setup: invite userA to sub-team
      const subTeam = await getTeam(subTeamId);
      subTeam.invites.push(userA);
      unwrap(await ctx().db.updateOne(collectionNames.teams, subTeam));

      const req = mockReq(userA, { teamId: subTeamId });
      const res = mockRes();
      await acceptInvite(ctx().serverConfig)(req, res);

      expect(res.statusCode).toBe(200);

      // userA should be in sub-team members
      const updatedSub = await getTeam(subTeamId);
      expect(updatedSub.members).toContain(userA);
      expect(updatedSub.invites).not.toContain(userA);

      // userA should also be in primary team members
      const updatedPrimary = await getTeam(primaryTeamId);
      expect(updatedPrimary.members).toContain(userA);
    });

    test("acceptInvite on sub-team does not duplicate if already in primary team", async () => {
      const { db, serverConfig } = ctx();
      // Setup: userA already in primary team
      const primary = await getTeam(primaryTeamId);
      primary.members.push(userA);
      unwrap(await db.updateOne(collectionNames.teams, primary));

      // Invite userA to sub-team
      const subTeam = await getTeam(subTeamId);
      subTeam.invites.push(userA);
      unwrap(await db.updateOne(collectionNames.teams, subTeam));

      const req = mockReq(userA, { teamId: subTeamId });
      const res = mockRes();
      await acceptInvite(serverConfig)(req, res);

      expect(res.statusCode).toBe(200);

      // Primary team should still have userA exactly once
      const updatedPrimary = await getTeam(primaryTeamId);
      expect(updatedPrimary.members.filter((m) => m === userA).length).toBe(1);
    });

    // --- acceptRequest on sub-team ---

    test("acceptRequest on sub-team adds user to primary team", async () => {
      const { db, serverConfig } = ctx();
      // Setup: userA has pending request on sub-team
      const subTeam = await getTeam(subTeamId);
      subTeam.requests.push(userA);
      unwrap(await db.updateOne(collectionNames.teams, subTeam));

      const req = mockReq(adminUser, { teamId: subTeamId }, { userId: userA });
      const res = mockRes();
      await acceptRequest(serverConfig)(req, res);

      expect(res.statusCode).toBe(200);

      const updatedSub = await getTeam(subTeamId);
      expect(updatedSub.members).toContain(userA);
      expect(updatedSub.requests).not.toContain(userA);

      const updatedPrimary = await getTeam(primaryTeamId);
      expect(updatedPrimary.members).toContain(userA);
    });

    // --- inviteMember auto-resolve (user had pending request) ---

    test("inviteMember auto-resolve adds user to primary team", async () => {
      const { db, serverConfig } = ctx();
      // Setup: userA has pending request on sub-team
      const subTeam = await getTeam(subTeamId);
      subTeam.requests.push(userA);
      unwrap(await db.updateOne(collectionNames.teams, subTeam));

      // Admin invites userA — should auto-resolve the request
      const req = mockReq(adminUser, { teamId: subTeamId }, { query: "usera" });
      const res = mockRes();
      await inviteMember(serverConfig)(req, res);

      expect(res.statusCode).toBe(200);

      const updatedSub = await getTeam(subTeamId);
      expect(updatedSub.members).toContain(userA);
      expect(updatedSub.requests).not.toContain(userA);

      const updatedPrimary = await getTeam(primaryTeamId);
      expect(updatedPrimary.members).toContain(userA);
    });

    // --- requestMembership auto-resolve (user had pending invite) ---

    test("requestMembership auto-resolve adds user to primary team", async () => {
      const { db, serverConfig } = ctx();
      // Setup: userA has pending invite on sub-team
      const subTeam = await getTeam(subTeamId);
      subTeam.invites.push(userA);
      unwrap(await db.updateOne(collectionNames.teams, subTeam));

      // userA requests membership — should auto-resolve the invite
      const req = mockReq(userA, { teamId: subTeamId });
      const res = mockRes();
      await requestMembership(serverConfig)(req, res);

      expect(res.statusCode).toBe(200);

      const updatedSub = await getTeam(subTeamId);
      expect(updatedSub.members).toContain(userA);
      expect(updatedSub.invites).not.toContain(userA);

      const updatedPrimary = await getTeam(primaryTeamId);
      expect(updatedPrimary.members).toContain(userA);
    });

    // --- No-op for primary team ---
  });
}

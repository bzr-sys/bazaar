/**
 * The REST half of the API spec (rules.ts): every case of the team table
 * over HTTP, with the team read back; org and user answers against the
 * permission spec's visible fields.
 */
import request from "supertest";
import type http from "http";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { loginToken } from "../helpers/login.ts";
import { getHandle } from "../../controllers/profiles.ts";
import { mockReq, mockRes } from "../helpers/mocks.ts";
import { server } from "../../server.ts";
import { localStores } from "../../bazaar/stores.ts";
import { unwrap } from "../../types/result.ts";
import type { ServerConfig } from "../../types/config.ts";
import type { TeamRecord } from "../../types/db-records.ts";
import { getDbCases } from "../helpers/db-cases.ts";
import { createTestContext, type TestContext } from "../helpers/context.ts";
import { cases, checkRules, decide, type Case } from "../spec/decide.ts";
import {
  orgPool,
  orgRules,
  ownUserFields,
  ownUserPool,
  secretFields,
} from "../perm-spec/rules.ts";
import { rules, teamDims, teamRules } from "./rules.ts";

/** Who's who: each caller, and the users actions name */
const people = {
  admin: "u-admin",
  admin2: "u-admin2",
  member: "u-member",
  invited: "u-invited",
  requested: "u-requested",
  owner: "u-owner",
  stranger: "u-stranger",
  newcomer: "u-new",
  orgTeamAdmin: "u-org-team-admin",
} as const;
const org = "org1";

/** Each team kind's record, as every case starts it */
function team(kind: (typeof teamDims.team)[number]): TeamRecord {
  const lists = {
    admins: [people.admin, people.admin2],
    members: [people.member],
    invites: [people.invited],
    requests: [people.requested],
  };
  const base = { name: kind, createdAt: new Date(), ...lists };
  switch (kind) {
    case "primaryUser":
      return {
        ...base,
        id: "t-primary",
        ownerType: "user",
        ownerId: people.admin,
        primary: true,
      };
    case "userTeam":
      return {
        ...base,
        id: "t-user",
        ownerType: "user",
        ownerId: people.owner,
        primary: false,
      };
    case "orgTeam":
      return {
        ...base,
        id: "t-org",
        ownerType: "org",
        ownerId: org,
        primary: false,
      };
  }
}

/** Each action's route and body, for a caller */
function route(c: Case<typeof teamDims>, caller: string): [string, object] {
  switch (c.action) {
    case "promoteSelf":
      return ["promoteAdmin", { userId: caller }];
    case "promoteMember":
      return ["promoteAdmin", { userId: people.member }];
    case "demoteAdmin":
      return ["demoteAdmin", { userId: people.admin2 }];
    case "invite":
      return ["inviteMember", { query: "newcomer" }];
    case "rescind":
      return ["rescindInvite", { userId: people.invited }];
    case "acceptRequest":
      return ["acceptRequest", { userId: people.requested }];
    case "remove":
      return ["removeMember", { userId: people.member }];
    case "acceptInvite":
      return ["acceptInvite", {}];
    case "request":
      return ["requestMembership", {}];
    case "leave":
      return ["leaveMembership", {}];
  }
}

type Lists = Pick<TeamRecord, "admins" | "members" | "invites" | "requests">;
const sorted = (l: Lists) =>
  Object.fromEntries(
    (["admins", "members", "invites", "requests"] as const).map((k) => [
      k,
      [...l[k]].sort(),
    ]),
  );

/** The team after an action that went through */
function after(c: Case<typeof teamDims>, caller: string, t: Lists): Lists {
  const l = structuredClone(t);
  const move = (
    who: string,
    from: keyof Lists | null,
    to: keyof Lists | null,
  ) => {
    if (from != null) l[from] = l[from].filter((x) => x !== who);
    if (to != null && !l[to].includes(who)) l[to].push(who);
  };
  switch (c.action) {
    case "promoteSelf":
      move(caller, "members", "admins");
      break;
    case "promoteMember":
      move(people.member, "members", "admins");
      break;
    case "demoteAdmin":
      move(people.admin2, "admins", "members");
      break;
    case "invite":
      move(people.newcomer, null, "invites");
      break;
    case "rescind":
      move(people.invited, "invites", null);
      break;
    case "acceptRequest":
      move(people.requested, "requests", "members");
      break;
    case "remove":
      move(people.member, "members", null);
      break;
    case "acceptInvite":
      move(caller, "invites", "members");
      break;
    case "request":
      if (l.invites.includes(caller)) move(caller, "invites", "members");
      else move(caller, null, "requests");
      break;
    case "leave":
      move(caller, "members", null);
      break;
  }
  return l;
}

describe("API spec - team rules", () => {
  it("exactly one team rule holds for every case", () => {
    checkRules(teamDims, teamRules);
  });
});

for (const t of getDbCases()) {
  describe(`API spec: REST - ${t.name}`, () => {
    const context = createTestContext({
      factory: t.factory,
      bazaarDbName: "api_spec",
    });
    let ctx: TestContext;
    let app: http.Server;
    const token = async (userId: string) =>
      `Bearer ${await loginToken(ctx.serverConfig.stores, userId)}`;

    beforeAll(async () => {
      ctx = await context.setup();
      const sc = ctx.serverConfig as unknown as Record<string, unknown>;
      sc.frontendDir = "./";
      app = server(ctx.serverConfig as unknown as ServerConfig);
      const local = localStores(ctx.stores);
      for (const [handle, id] of Object.entries(people)) {
        unwrap(
          await local.users.insert({
            id,
            handle,
            name: handle,
            email: `${handle}@bazaar.test`,
            emailVerified: true,
            createdAt: new Date(),
            workosUserId: `wos_${handle}`,
          } as never),
        );
        unwrap(
          await local.handles.insert({
            id: handle,
            ownerId: id,
            ownerType: "user",
          }),
        );
      }
      unwrap(
        await local.orgs.insert({
          id: org,
          handle: org,
          name: org,
          admins: [people.owner],
          createdAt: new Date(),
        } as never),
      );
      unwrap(
        await local.teams.insert({
          id: org,
          name: org,
          ownerType: "org",
          ownerId: org,
          primary: true,
          admins: [people.owner, people.orgTeamAdmin],
          members: [people.member],
          invites: [people.invited],
          requests: [people.requested],
          createdAt: new Date(),
        }),
      );
    });

    afterAll(async () => {
      app.close();
      await context.teardown();
    });

    it(
      rules.team,
      async () => {
        const local = localStores(ctx.stores);
        for (const c of cases(teamDims)) {
          const start = team(c.team);
          await local.teams.delete(start.id);
          unwrap(await local.teams.insert(start));
          const caller = people[c.caller];
          const [path, body] = route(c, caller);
          const res = await request(app)
            .put(`/api/v1/teams/${start.id}/${path}`)
            .set("Authorization", await token(caller))
            .send(body);
          const said = JSON.stringify(c);
          const want = decide(teamRules, c).then;
          const now = unwrap(await local.teams.getById(start.id))!;
          if ("ok" in want) {
            expect(res.status, `${said}: ${JSON.stringify(res.body)}`).toBe(
              200,
            );
            expect(sorted(now), said).toEqual(sorted(after(c, caller, start)));
          } else {
            expect(
              {
                status: res.status,
                message: (res.body as { message?: string }).message,
              },
              said,
            ).toEqual(want);
            expect(sorted(now), `${said}: unchanged`).toEqual(sorted(start));
          }
        }
      },
      600_000,
    );

    it(rules.answers, async () => {
      const find = async (query: string) =>
        request(app)
          .post("/api/v1/organizations/find")
          .set("Authorization", await token(people.stranger))
          .send({ query })
          .timeout(5000);
      expect((await find("nobody")).body).toEqual([]);
      // By ID, which no handle names
      const byId = await find(org);
      expect((byId.body as { id: string }[]).map((o) => o.id)).toEqual([org]);
      const res = mockRes();
      await getHandle(ctx.serverConfig)(mockReq("", { handle: "nobody" }), res);
      expect(res.statusCode).toBe(404);
    });

    it(`${rules.shown}: your user record`, async () => {
      const res = await request(app)
        .get("/api/v1/users")
        .set("Authorization", await token(people.admin));
      expect(res.status).toBe(200);
      const keys = Object.keys(res.body as object);
      expect(
        keys.filter((k) => ![...ownUserFields, ...ownUserPool].includes(k)),
      ).toEqual([]);
      expect(keys.filter((k) => secretFields.includes(k))).toEqual([]);
    });

    it(`${rules.shown}: an org, by viewer`, async () => {
      const viewers = [
        [people.owner, { owner: "yes", primaryTeam: "admin" }],
        [people.orgTeamAdmin, { owner: "no", primaryTeam: "admin" }],
        [people.member, { owner: "no", primaryTeam: "member" }],
        [people.invited, { owner: "no", primaryTeam: "invited" }],
        [people.requested, { owner: "no", primaryTeam: "requested" }],
        [people.stranger, { owner: "no", primaryTeam: "none" }],
      ] as const;
      const local = localStores(ctx.stores);
      const record = unwrap(await local.orgs.getById(org))!;
      // Accepting into an org team (cases above) joins its primary team
      const lists = {
        admins: [people.owner, people.orgTeamAdmin],
        members: [people.member],
        invites: [people.invited],
        requests: [people.requested],
      };
      const team = { ...unwrap(await local.teams.getById(org))!, ...lists };
      unwrap(await local.teams.update(team));
      /** The org's fields and primary team lists `viewer` should get */
      const check = (
        viewer: string,
        got: Record<string, unknown>,
        v: (typeof viewers)[number][1],
      ) => {
        const { primaryTeam, ...shown } = got as {
          primaryTeam: Record<string, string[]>;
        } & Record<string, unknown>;
        const { org: fields, team: seen } = decide(orgRules, v).then;
        expect(Object.keys(shown).sort(), viewer).toEqual(
          [
            ...new Set([
              ...Object.keys(record).filter((k) => fields.includes(k)),
              // GET adds the org's storage for owners
              ...(v.owner === "yes" ? orgPool : []),
            ]),
          ].sort(),
        );
        for (const list of [
          "admins",
          "members",
          "invites",
          "requests",
        ] as const) {
          const all = team[list];
          expect(primaryTeam[list], `${viewer} ${list}`).toEqual(
            { all, own: all.filter((id) => id === viewer), none: [] }[
              seen[list]
            ],
          );
        }
      };
      for (const [viewer, v] of viewers) {
        const res = await request(app)
          .get(`/api/v1/organizations/${org}`)
          .set("Authorization", await token(viewer));
        expect(res.status, viewer).toBe(200);
        check(viewer, res.body as Record<string, unknown>, v);
      }
      const found = await request(app)
        .post("/api/v1/organizations/find")
        .set("Authorization", await token(people.stranger))
        .send({ query: org });
      for (const o of found.body as Record<string, unknown>[]) {
        check(people.stranger, o, { owner: "no", primaryTeam: "none" });
      }
      expect((found.body as unknown[]).length).toBe(1);
    });
  });
}

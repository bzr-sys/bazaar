/**
 * The permission spec (rules.ts), checked: every case of the access and
 * grant tables, then random grant sets, against `resolvePermissions` on
 * each DB backend; every viewer of generated user and org records.
 */
import * as fc from "fast-check";
import { PurchaseType } from "@bzr/bazaar-types";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { resolvePermissions } from "../../appdata/permissions.ts";
import { localStores } from "../../bazaar/stores.ts";
import { getDbName } from "../../db/names.ts";
import { ErrorTypes } from "../../errors/api.ts";
import {
  appTier,
  orgTier,
  orgView,
  ownUser,
  publicUser,
  teamFor,
  userFor,
  type OrgTier,
} from "../../utils/shown.ts";
import { unwrap } from "../../types/result.ts";
import type {
  Organization,
  TeamRecord,
  UserRecord,
} from "../../types/db-records.ts";
import { getTableDbCases } from "../helpers/db-cases.ts";
import { createTestContext, type TestContext } from "../helpers/context.ts";
import { cases, checkRules, decide } from "../spec/decide.ts";
import {
  accessDims,
  accessRules,
  appOrgRules,
  defaultGrants,
  grantDims,
  grantRules,
  orgRules,
  orgViewerDims,
  ownUserFields,
  secretFields,
  userRules,
  userViewerDims,
} from "./rules.ts";
import {
  appIds,
  collections,
  expected,
  filters,
  grantRecord,
  groups,
  me,
  orgs,
  ownerIds,
  purchases,
  targets,
  teams,
  types,
  type Grant,
  type Request,
} from "./model.ts";

const RUNS = Number(process.env.SPEC_RUNS) || 100;
const errorName = Object.fromEntries(
  Object.entries(ErrorTypes).map(([name, n]) => [n, name]),
);

/** Lists and keys in any order: filter lists and `$or` have none */
function norm(v: unknown): unknown {
  if (Array.isArray(v)) {
    return v
      .map(norm)
      .sort((a, b) => (JSON.stringify(a) < JSON.stringify(b) ? -1 : 1));
  }
  if (v != null && typeof v === "object") {
    // Keys in one order: Postgres has its own
    return Object.fromEntries(
      Object.entries(v)
        .sort(([a], [b]) => (a < b ? -1 : 1))
        .map(([k, x]) => [k, norm(x)]),
    );
  }
  return v;
}

describe("Permission spec - rules", () => {
  it("exactly one access rule holds for every request", () => {
    checkRules(accessDims, accessRules);
  });
  it("exactly one grant rule holds for every grant", () => {
    checkRules(grantDims, grantRules);
  });
  it("exactly one org rule holds for every viewer", () => {
    checkRules(orgViewerDims, orgRules);
    checkRules(orgViewerDims, appOrgRules);
  });
  it("exactly one user rule holds for every viewer", () => {
    checkRules(userViewerDims, userRules);
  });
  it("no viewer sees a secret field", () => {
    for (const fields of [
      ownUserFields,
      ...[...orgRules, ...appOrgRules].map((r) => r.then.org),
      ...userRules.map((r) => r.then),
    ]) {
      expect(fields.filter((f) => secretFields.includes(f))).toEqual([]);
    }
  });
});

/** Not Postgres in schema mode: it holds one DB, and the spec needs several */
const backends = getTableDbCases().filter((t) => !t.name.includes("schema"));

for (const t of backends) {
  describe(`Permission spec - ${t.name}`, () => {
    const context = createTestContext({
      factory: t.factory,
      bazaarDbName: "perm_spec",
    });
    let ctx: TestContext;

    beforeAll(async () => {
      ctx = await context.setup();
      const local = localStores(ctx.stores);
      for (const [id, ownerId, primary, members, admins, kind] of teams) {
        unwrap(
          await local.teams.insert({
            id,
            name: id,
            ownerType: orgs.includes(ownerId) ? "org" : "user",
            ownerId,
            primary,
            members,
            admins,
            requests: [],
            invites: [],
            createdAt: new Date(),
            ...(kind ? { kind } : {}),
          }),
        );
      }
      for (const [
        i,
        [buyerId, appId, productId, status],
      ] of purchases.entries()) {
        unwrap(
          await local.purchases.insert({
            id: `pu-${i}`,
            buyerId,
            appId,
            productId,
            status,
            type: PurchaseType.SINGLE,
          }),
        );
      }
      for (const owner of new Set(Object.values(ownerIds))) {
        if (owner == null || owner === "" || owner === "nobody") continue;
        const { db, stores } = unwrap(
          await ctx.appData.open(getDbName(owner, appIds.exists), {
            createFor: owner,
          }),
        );
        for (const name of collections) {
          unwrap(await db.schema.createCollection(name));
        }
        for (const [id, members] of groups) {
          unwrap(await stores.groups.insert({ id, label: id, members }));
        }
      }
    });

    afterAll(() => context.teardown());

    /** What `resolvePermissions` answers, with only `grants` in the DB */
    async function actual(req: Request, grants: Grant[]) {
      const ownerId = ownerIds[req.owner];
      const target = targets[req.target];
      if (
        req.db === "exists" &&
        ownerId != null &&
        ownerId !== "" &&
        ownerId !== me
      ) {
        const opened = await ctx.appData.open(
          getDbName(ownerId!, appIds.exists),
        );
        if (opened.success) {
          const { permissions } = opened.value.stores;
          unwrap(await permissions.deleteAll());
          for (const g of grants) {
            unwrap(await permissions.insert(grantRecord(g, target) as never));
          }
        }
      }
      const r = await resolvePermissions(
        ctx.stores,
        (name, opts) => ctx.appData.open(name, opts),
        {
          userId: me,
          appId: appIds[req.db],
          ownerId,
          target,
          type: req.type,
        },
      );
      if (!r.success) {
        return { error: errorName[r.error.type], message: r.error.message };
      }
      return r.value.permissionFilter == null
        ? { ok: "full" }
        : { ok: "filtered", filter: norm(r.value.permissionFilter) };
    }

    async function check(req: Request, grants: Grant[]) {
      const want = expected(req, grants);
      const got = await actual(req, grants);
      const said = `${JSON.stringify(req)} with ${JSON.stringify(grants)}`;
      if ("error" in want) {
        expect(got, said).toEqual({
          error: want.error,
          message: expect.toBeOneOf(want.messages),
        });
      } else if (want.ok === "filtered") {
        expect(got, said).toEqual({
          ok: "filtered",
          filter: norm(want.filter),
        });
      } else {
        expect(got, said).toEqual(want);
      }
    }

    it("every access case: one grant of each kind, or none", async () => {
      for (const c of cases(accessDims)) {
        const grant = {
          none: [],
          invalid: [{ filter: "operator" }],
          filtered: [{ filter: "user" }],
          full: [{ filter: "none" }],
        }[c.grants].map(
          (g): Grant => ({
            id: "p1",
            grantee: "me",
            target: "same",
            types: ["read"],
            filter: g.filter as Grant["filter"],
          }),
        );
        await check(
          { owner: c.owner, db: c.db, target: c.target, type: "read" },
          grant,
        );
      }
    }, 600_000);

    it("every grant case, for a collection and a table", async () => {
      for (const c of cases(grantDims)) {
        for (const target of ["collection", "table"] as const) {
          const grant: Grant = {
            id: "p1",
            grantee: c.grantee,
            target: c.target,
            types: c.type === "has" ? ["read", "update"] : ["insert", "delete"],
            filter: "user",
          };
          const owner = c.caller === "ownerAdmin" ? "adminTeam" : "user";
          await check({ owner, db: "exists", target, type: "read" }, [grant]);
        }
      }
    }, 600_000);

    it("every filter, each token resolved (rules.ts → tokens)", async () => {
      for (const filter of Object.keys(filters) as Grant["filter"][]) {
        await check(
          { owner: "user", db: "exists", target: "collection", type: "read" },
          [
            {
              id: "p1",
              grantee: "me",
              target: "same",
              types: ["read"],
              filter,
            },
          ],
        );
      }
    });

    it("random grants: the answer is the rules'", async () => {
      const grant = fc.record({
        grantee: fc.constantFrom(...grantDims.grantee),
        target: fc.constantFrom(...grantDims.target),
        types: fc.subarray([...types], { minLength: 1 }),
        filter: fc.constantFrom(
          ...(Object.keys(filters) as (keyof typeof filters)[]),
        ),
      });
      const request = fc.record({
        owner: fc.constantFrom(...accessDims.owner),
        db: fc.constantFrom(...accessDims.db),
        target: fc.constantFrom(...accessDims.target),
        type: fc.constantFrom(...types),
      });
      await fc.assert(
        fc.asyncProperty(
          request,
          fc.array(grant, { maxLength: 4 }),
          async (req, gs) => {
            await check(
              req,
              gs.map((g, i) => ({ ...g, id: `p${i}` })),
            );
          },
        ),
        { numRuns: RUNS },
      );
    }, 600_000);

    it("a new DB starts with the default grants", async () => {
      const { stores } = unwrap(
        await ctx.appData.open(getDbName("t-out", "app3"), {
          createFor: "t-out",
        }),
      );
      const got = unwrap(await stores.permissions.getAll());
      const want = JSON.parse(
        JSON.stringify(defaultGrants).replaceAll("<owner>", "t-out"),
      ) as object[];
      expect(norm(got.map(({ id: _, ...p }) => p))).toEqual(norm(want));
    });
  });
}

describe("Permission spec - visible fields", () => {
  const field = fc.constantFrom(
    ...new Set([
      ...ownUserFields,
      ...orgRules.flatMap((r) => r.then.org),
      ...secretFields,
      "emailVerified",
      "lastLogin",
      "authProvider",
      "apiCalls",
      "maxTeams",
      "extra",
    ]),
  );
  const record = fc
    .dictionary(field, fc.oneof(fc.string(), fc.integer()))
    .map((r): Record<string, unknown> => ({ ...r, id: "x" }));
  /** The keys a client receives: JSON drops undefined values */
  const sent = (v: object) => Object.keys(JSON.parse(JSON.stringify(v)));

  it("your own user record: its fields of `ownUserFields`", () => {
    fc.assert(
      fc.property(record, (r) => {
        const want = Object.keys(r).filter((k) => ownUserFields.includes(k));
        const got = ownUser(r as unknown as UserRecord);
        expect(Object.keys(got).sort()).toEqual(want.sort());
        for (const k of want) expect(got[k as keyof typeof got]).toBe(r[k]);
      }),
      { numRuns: RUNS },
    );
  });

  it("another user: their fields of the viewer's rule", () => {
    const viewer = fc.record({
      self: fc.constantFrom(...userViewerDims.self),
      connected: fc.constantFrom(...userViewerDims.connected),
    });
    fc.assert(
      // Always an email: the field to leak
      fc.property(record, viewer, (rec, v) => {
        const r = { ...rec, email: "a@b.test" };
        const u = r as unknown as UserRecord;
        const fields = decide(userRules, v).then;
        const want = Object.keys(r).filter((k) => fields.includes(k));
        const got = userFor(
          u,
          v.self === "yes" ? "x" : me,
          v.connected === "yes",
        );
        expect(sent(got).sort(), JSON.stringify(v)).toEqual(want.sort());
        for (const k of want) expect(got[k as keyof typeof got]).toBe(r[k]);
        const anyone = decide(userRules, { self: "no", connected: "no" }).then;
        expect(sent(publicUser(u)).sort()).toEqual(
          Object.keys(r)
            .filter((k) => anyone.includes(k))
            .sort(),
        );
      }),
      { numRuns: RUNS },
    );
  });

  /** The primary team as each viewer stands with it; `null`: no team */
  const teamAs = {
    admin: {
      admins: [me, "carl"],
      members: ["dora"],
      invites: ["eve"],
      requests: ["fay"],
    },
    member: {
      admins: ["carl"],
      members: [me, "dora"],
      invites: ["eve"],
      requests: ["fay"],
    },
    invited: {
      admins: ["carl"],
      members: ["dora"],
      invites: [me, "eve"],
      requests: ["fay"],
    },
    requested: {
      admins: ["carl"],
      members: ["dora"],
      invites: ["eve"],
      requests: [me, "fay"],
    },
    none: {
      admins: ["carl"],
      members: ["dora"],
      invites: ["eve"],
      requests: ["fay"],
    },
    unknown: null,
  } as const;
  const subscription = fc.option(
    fc.record({ status: fc.constantFrom("active", "trialing", "canceled") }),
  );

  /** The org and its team as a viewer's tier shows them, as the handlers do */
  for (const [who, rules, cap] of [
    ["the dashboard", orgRules, (t: OrgTier) => t],
    ["an app", appOrgRules, appTier],
  ] as const) {
    it(`an org, to ${who}: its fields and team lists of the viewer's rule`, () => {
      const viewer = fc.record({
        owner: fc.constantFrom(...orgViewerDims.owner),
        primaryTeam: fc.constantFrom(...orgViewerDims.primaryTeam),
      });
      fc.assert(
        fc.property(record, subscription, viewer, (r, sub, v) => {
          const org = {
            ...r,
            ...(sub != null ? { subscription: sub } : {}),
            admins: v.owner === "yes" ? [me] : ["carl"],
          } as unknown as Organization;
          const lists = teamAs[v.primaryTeam];
          const team =
            lists == null
              ? null
              : ({
                  id: "x",
                  ...structuredClone(lists),
                } as unknown as TeamRecord);
          const tier = cap(orgTier(org, team, me));
          const said = JSON.stringify(v);

          const { org: fields, team: seen } = decide(rules, v).then;
          const got = orgView(org, tier);
          const want = Object.keys(org).filter((k) => fields.includes(k));
          expect(sent(got).sort(), said).toEqual(want.sort());
          for (const k of want) {
            expect(got[k as keyof typeof got], said).toEqual(
              org[k as keyof Organization],
            );
          }

          if (team == null || lists == null) return;
          const shown = teamFor(team, me, tier);
          for (const list of [
            "admins",
            "members",
            "invites",
            "requests",
          ] as const) {
            const all = lists[list] as readonly string[];
            const expected = {
              all,
              own: all.filter((id) => id === me),
              none: [],
            }[seen[list]];
            expect(shown[list], `${said} ${list}`).toEqual(expected);
          }
        }),
        { numRuns: RUNS },
      );
    });
  }
});

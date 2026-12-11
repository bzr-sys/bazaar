/**
 * The permission model: a small world, and what rules.ts says a request in
 * it gets. Which rule holds is looked up in the tables; the filter of a
 * `filtered` answer is worked out here.
 */
import { decide, type Case } from "../spec/decide.ts";
import {
  accessDims,
  accessRules,
  activePurchase,
  grantDims,
  grantRules,
  type Access,
} from "./rules.ts";

export const me = "ana";

/** Teams: [id, owner, primary, members, admins, kind] */
export const teams: [string, string, boolean, string[], string[], "app"?][] = [
  ["ana", "ana", true, [], ["ana"]],
  ["bob", "bob", true, [], ["bob"]],
  ["t-mem", "bob", false, ["ana"], ["bob"]],
  ["t-adm", "bob", false, [], ["ana", "bob"]],
  ["t-out", "bob", false, [], ["bob"]],
  ["acme", "acme", true, ["ana"], ["carl"]],
  ["boss", "boss", true, [], ["ana"]],
  ["corp", "corp", true, [], ["carl"]],
  ["t-corp", "corp", false, ["ana"], ["carl"]],
  ["zeta", "zeta", true, [], ["carl"]],
  ["app1", "bob", false, [], ["bob"], "app"],
];
export const orgs = ["acme", "boss", "corp", "zeta"];

/** Groups of every DB: [id, members] */
export const groups: [string, string[]][] = [
  ["g-mem", [me]],
  ["g-out", ["bob"]],
];

/** Purchases: [buyer, app, product, status] */
export const purchases: [string, string, string, string][] = [
  [me, "app1", "pr-a", "active"],
  [me, "app1", "pr-b", "trialing"],
  [me, "app1", "pr-c", "canceled"],
  [me, "app2", "pr-d", "active"],
  ["bob", "app1", "pr-e", "active"],
];

/** The ID each owner case asks for; undefined: none */
export const ownerIds: Record<
  (typeof accessDims.owner)[number],
  string | undefined
> = {
  none: undefined,
  empty: "",
  self: me,
  user: "bob",
  team: "t-out",
  myTeam: "t-mem",
  org: "zeta",
  myOrg: "acme",
  adminTeam: "t-adm",
  adminOrg: "boss",
  app: "app1",
  unknown: "nobody",
};
/** The grantee the default grants name for an owner: its team */
const defaultGrantee: Partial<
  Record<(typeof accessDims.owner)[number], Grant["grantee"]>
> = {
  myTeam: "teamMember",
  adminTeam: "teamAdmin",
  myOrg: "orgMember",
  adminOrg: "orgAdmin",
};
/** DBs exist in app1 (`exists`), none of another's in app2 */
export const appIds = { exists: "app1", missing: "app2" } as const;

export type Target =
  | { collectionName: string; tableName?: undefined }
  | { tableName: string; collectionName?: undefined };
export const targets: Record<(typeof accessDims.target)[number], Target> = {
  collection: { collectionName: "notes" },
  missingCollection: { collectionName: "drafts" },
  meta: { collectionName: "_meta_db" },
  reserved: { collectionName: "_secret" },
  table: { tableName: "notes" },
};
/** Collections every DB has */
export const collections = ["notes"];

/** Grantee cases: [granteeType, granteeId] */
export const grantees: Record<
  (typeof grantDims.grantee)[number],
  [string, string?]
> = {
  me: ["user", me],
  otherUser: ["user", "bob"],
  any: ["any"],
  teamMember: ["team", "t-mem"],
  teamAdmin: ["team", "t-adm"],
  otherTeam: ["team", "t-out"],
  orgMember: ["org", "acme"],
  orgAdmin: ["org", "boss"],
  orgOtherTeam: ["org", "corp"],
  otherOrg: ["org", "zeta"],
  groupMember: ["group", "g-mem"],
  otherGroup: ["group", "g-out"],
  admins: ["admins"],
};

export const types = ["read", "insert", "update", "delete"] as const;

/** Grant filters: the filter (undefined: none), and why it's invalid */
export const filters = {
  none: [undefined],
  all: [{}],
  user: [{ by: "$user" }],
  teams: [{ team: { $in: "$teams" } }],
  groups: [{ group: { $in: "$groups" } }],
  purchases: [{ productIds: { $containsAny: "$purchases" } }],
  operator: [{ n: { $gte: 1 } }, "filter.n.$gte: unknown operator"],
  list: [
    { team: "$teams" },
    'filter.team: $teams is a list, use { $in: "$teams" }',
  ],
} as const satisfies Record<string, readonly [object | undefined, string?]>;

export interface Grant {
  id: string;
  grantee: (typeof grantDims.grantee)[number];
  target: (typeof grantDims.target)[number];
  types: string[];
  filter: keyof typeof filters;
}

export interface Request {
  owner: (typeof accessDims.owner)[number];
  db: (typeof accessDims.db)[number];
  target: (typeof accessDims.target)[number];
  type: (typeof types)[number];
}

/** The grant's record, for a request's target */
export function grantRecord(g: Grant, target: Target) {
  const name = target.collectionName ?? target.tableName!;
  const kind = target.collectionName != null ? "collectionName" : "tableName";
  const other = kind === "collectionName" ? "tableName" : "collectionName";
  const [granteeType, granteeId] = grantees[g.grantee];
  const filter = filters[g.filter][0];
  return {
    id: g.id,
    ...(g.target === "same"
      ? { [kind]: name }
      : g.target === "otherName"
        ? { [kind]: `${name}-other` }
        : { [other]: name }),
    granteeType,
    ...(granteeId != null ? { granteeId } : {}),
    types: g.types,
    ...(filter != null ? { filter: structuredClone(filter) } : {}),
  };
}

const teamsOfMe = teams
  .filter(([, , , members, admins]) => [...members, ...admins].includes(me))
  .map(([id]) => id)
  .sort();

/** Tokens replaced, as rules.ts → tokens says */
function resolved(v: unknown, app: string): unknown {
  if (v === "$user") return me;
  if (v === "$teams") return teamsOfMe;
  if (v === "$groups") {
    return groups.filter(([, m]) => m.includes(me)).map(([id]) => id);
  }
  if (v === "$purchases") {
    return [
      ...new Set(
        purchases
          .filter(
            ([buyer, a, , status]) =>
              buyer === me && a === app && activePurchase.includes(status),
          )
          .map(([, , product]) => product),
      ),
    ].sort();
  }
  if (Array.isArray(v)) return v.map((x) => resolved(x, app));
  if (v != null && typeof v === "object") {
    return Object.fromEntries(
      Object.entries(v).map(([k, x]) => [k, resolved(x, app)]),
    );
  }
  return v;
}

export type Expected =
  | { ok: "full" }
  | { ok: "filtered"; filter: unknown }
  | { error: string; messages: string[] };

/** What a request gets with these grants in its DB */
export function expected(req: Request, grants: Grant[]): Expected {
  const applying = grants.filter(
    (g) =>
      decide(grantRules, {
        grantee: g.grantee,
        target: g.target,
        type: g.types.includes(req.type) ? "has" : "lacks",
        caller: ["adminTeam", "adminOrg"].includes(req.owner)
          ? "ownerAdmin"
          : "other",
      }).then,
  );
  const invalid = applying.filter((g) => filters[g.filter][1] != null);
  const valid = applying.filter((g) => filters[g.filter][1] == null);
  const c: Case<typeof accessDims> = {
    owner: req.owner,
    db: req.db,
    target: req.target,
    grants: valid.some((g) => g.filter === "none")
      ? "full"
      : valid.length > 0
        ? "filtered"
        : invalid.length > 0
          ? "invalid"
          : "none",
  };
  const then: Access = decide(accessRules, c).then;
  if ("asNew" in then) {
    // Only the reserved collections, and only the default grants (filter
    // `{}`): of these targets, they grant the owner's team reading
    // `_meta_db`, and its admins everything there
    const name = targets[req.target].collectionName;
    if (name != null && collections.includes(name)) {
      const { then } = accessRules.find((r) => r.id === "noCollection")!;
      const { error, message } = then as { error: string; message: string };
      return { error, messages: [message.replace("<name>", name)] };
    }
    const team = defaultGrantee[req.owner]!;
    const defaults: Grant[] =
      req.target === "meta"
        ? [
            {
              id: "d1",
              grantee: team,
              target: "same",
              types: ["read"],
              filter: "all",
            },
            {
              id: "d2",
              grantee: "admins",
              target: "same",
              types: [...types],
              filter: "all",
            },
          ]
        : [];
    return expected({ ...req, db: "exists" }, defaults);
  }
  if ("ok" in then) {
    if (then.ok === "full") return { ok: "full" };
    const app = appIds[req.db];
    return {
      ok: "filtered",
      filter: {
        $or: valid.map((g) => resolved(filters[g.filter][0], app)),
      },
    };
  }
  const target = targets[req.target];
  const fill = (message: string, g?: Grant) =>
    message
      .replace("<db>", `${ownerIds[req.owner]}_${appIds[req.db]}`)
      .replace("<type>", req.type)
      .replace("<kind>", target.collectionName != null ? "collection" : "table")
      .replace("<name>", target.collectionName ?? target.tableName!)
      .replace("<permission>", g?.id ?? "")
      .replace("<why>", g != null ? filters[g.filter][1]! : "");
  // Which invalid grant is named isn't set
  const messages =
    then.message.includes("<permission>") && invalid.length > 0
      ? invalid.map((g) => fill(then.message, g))
      : [fill(then.message)];
  return { error: then.error, messages };
}

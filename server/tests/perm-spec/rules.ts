/**
 * The permission spec: who may do what in an app DB (appdata/permissions.ts),
 * and what clients see of user and org records (utils/shown.ts).
 * perm.test.ts checks every case of each table, and random grant sets.
 */
import type { Rule } from "../spec/decide.ts";

/** A request: the DB's owner as seen by the caller, the DB, the target, and the grants that apply (`grantRules`) */
export const accessDims = {
  owner: [
    "none",
    "empty",
    "self",
    "user",
    "team",
    "myTeam",
    "org",
    "myOrg",
    "adminTeam",
    "adminOrg",
    "app",
    "unknown",
  ],
  db: ["exists", "missing"],
  target: ["collection", "missingCollection", "meta", "reserved", "table"],
  grants: ["none", "invalid", "filtered", "full"],
} as const;

/** The owners whose DB is another's: a user, team, org or app team, mine or not */
const others = [
  "user",
  "team",
  "myTeam",
  "org",
  "myOrg",
  "adminTeam",
  "adminOrg",
  "app",
] as const;
const there = ["collection", "meta", "reserved", "table"] as const;

export type Access =
  | { ok: "full" | "filtered" }
  | {
      error:
        | "TeamDoesNotExist"
        | "DatabaseDoesNotExist"
        | "NoPermission"
        | "CollectionDoesNotExist";
      message: string;
    };

/**
 * Message placeholders: <db> the DB's name, <type> the access asked for,
 * <kind> collection or table, <name> its name, <permission> a grant's ID,
 * <why> what is wrong with its filter
 */
export const accessRules: Rule<typeof accessDims, Access>[] = [
  {
    id: "own",
    text: "Your own DB (no owner, or your ID): full access; created on first use",
    when: { owner: ["none", "empty", "self"] },
    then: { ok: "full" },
  },
  {
    id: "noOwner",
    text: "An owner that isn't a user, team or org is refused",
    when: { owner: ["unknown"] },
    then: {
      error: "TeamDoesNotExist",
      message: "No user/team with this ID exists",
    },
  },
  {
    id: "noDb",
    text: "Another's DB that doesn't exist is refused; only its owner creates it",
    when: { owner: others, db: ["missing"] },
    then: {
      error: "DatabaseDoesNotExist",
      message: "Database `<db>` does not exist",
    },
  },
  {
    id: "noCollection",
    text: "A collection that doesn't exist is refused. Names starting `_` count as there; tables are checked where they're used",
    when: { owner: others, db: ["exists"], target: ["missingCollection"] },
    then: {
      error: "CollectionDoesNotExist",
      message: "Collection <name> does not exist",
    },
  },
  {
    id: "noGrant",
    text: "In another's DB, being in its team grants nothing by itself: without a grant that applies, no access",
    when: { owner: others, db: ["exists"], target: there, grants: ["none"] },
    then: {
      error: "NoPermission",
      message:
        "No (<type>) permissions set for this user and this <kind> (<name>)",
    },
  },
  {
    id: "invalid",
    text: "A grant whose filter isn't valid grants nothing; if no other applies, the refusal names it",
    when: {
      owner: others,
      db: ["exists"],
      target: there,
      grants: ["invalid"],
    },
    then: {
      error: "NoPermission",
      message: "Permission <permission> has an invalid <why>",
    },
  },
  {
    id: "filtered",
    text: "Grants that apply, each with a valid filter: the rows any of their filters match, tokens resolved (`tokens`). A write must also leave the row matching, unless it only takes the caller out of lists",
    when: {
      owner: others,
      db: ["exists"],
      target: there,
      grants: ["filtered"],
    },
    then: { ok: "filtered" },
  },
  {
    id: "full",
    text: "A grant that applies without a filter: full access",
    when: { owner: others, db: ["exists"], target: there, grants: ["full"] },
    then: { ok: "full" },
  },
];

/** A grant in the DB, against the caller and request */
export const grantDims = {
  grantee: [
    "me",
    "otherUser",
    "any",
    "teamMember",
    "teamAdmin",
    "otherTeam",
    "orgMember",
    "orgAdmin",
    "orgOtherTeam",
    "otherOrg",
    "groupMember",
    "otherGroup",
    "admins",
  ],
  target: ["same", "otherName", "otherKind"],
  type: ["has", "lacks"],
  caller: ["ownerAdmin", "other"],
} as const;

/**
 * Grantees: `team…`/`org…` by membership of the team or of the org's
 * primary team (`orgOtherTeam`: only another team of the org), `group…` a
 * group of this DB. Target: the collection or table asked for, another of
 * the same kind, or one of the other kind with its name. Caller: an admin of
 * the DB's owner or not
 */
export const grantRules: Rule<typeof grantDims, boolean>[] = [
  {
    id: "applies",
    text: "A grant applies if it is for the collection or table asked for, has the access asked for, and its grantee is you, anyone, a team you're a member or admin of, an org whose primary team you're in, or a group of this DB you're in",
    when: {
      target: ["same"],
      type: ["has"],
      grantee: [
        "me",
        "any",
        "teamMember",
        "teamAdmin",
        "orgMember",
        "orgAdmin",
        "groupMember",
      ],
    },
    then: true,
  },
  {
    id: "notYou",
    text: "A grant to another user, a team or group you're not in, or an org you're in only by another of its teams, doesn't apply",
    when: {
      target: ["same"],
      type: ["has"],
      grantee: [
        "otherUser",
        "otherTeam",
        "orgOtherTeam",
        "otherOrg",
        "otherGroup",
      ],
    },
    then: false,
  },
  {
    id: "admins",
    text: "A grant to `admins` applies if you're an admin of the DB's owner",
    when: {
      target: ["same"],
      type: ["has"],
      grantee: ["admins"],
      caller: ["ownerAdmin"],
    },
    then: true,
  },
  {
    id: "notAdmin",
    text: "A member of the owner's team isn't one, and neither is anyone else",
    when: {
      target: ["same"],
      type: ["has"],
      grantee: ["admins"],
      caller: ["other"],
    },
    then: false,
  },
  {
    id: "otherAccess",
    text: "A grant of other access doesn't apply",
    when: { target: ["same"], type: ["lacks"] },
    then: false,
  },
  {
    id: "otherTarget",
    text: "A grant for another collection or table doesn't apply, nor one for a table named like the collection (or back)",
    when: { target: ["otherName", "otherKind"] },
    then: false,
  },
];

/** What tokens in a grant's filter stand for, for the caller */
export const tokens = {
  $user: "your ID",
  $teams: "the IDs of the teams you're a member or admin of",
  $groups: "the IDs of this DB's groups you're in",
  $purchases:
    "the product IDs of your purchases in this app that are `active` or `trialing`",
} as const;
export const activePurchase = ["active", "trialing"];

/** The grants a new DB starts with; `<owner>` is its owner's ID */
export const defaultGrants = [
  {
    collectionName: "_meta_db",
    granteeType: "team",
    granteeId: "<owner>",
    types: ["read"],
    filter: {},
  },
  {
    collectionName: "_meta_db",
    granteeType: "admins",
    types: ["read", "insert", "update", "delete"],
    filter: {},
  },
  {
    collectionName: "_permissions",
    granteeType: "team",
    granteeId: "<owner>",
    types: ["read"],
    filter: {},
  },
  {
    collectionName: "_permissions",
    granteeType: "admins",
    types: ["read", "insert", "update", "delete"],
    filter: {},
  },
  {
    collectionName: "_groups",
    granteeType: "team",
    granteeId: "<owner>",
    types: ["insert"],
    filter: {},
  },
  {
    collectionName: "_groups",
    granteeType: "any",
    types: ["read", "update", "delete"],
    filter: { members: { $contains: "$user" } },
  },
  {
    collectionName: "_files",
    granteeType: "team",
    granteeId: "<owner>",
    types: ["read", "insert", "update", "delete"],
    filter: {},
  },
];

/**
 * Who sees an org: an owner (in its `admins`) or not, and how they stand
 * with its primary team (`unknown`: it has none)
 */
export const orgViewerDims = {
  owner: ["yes", "no"],
  primaryTeam: ["admin", "member", "invited", "requested", "none", "unknown"],
} as const;

/** Of a team's list: all of it, only the viewer's own entry, none */
export type Seen = "all" | "own" | "none";
/** What a viewer sees: the org's fields (when it has them), its primary team's lists */
export interface OrgView {
  org: string[];
  team: Record<"admins" | "members" | "invites" | "requests", Seen>;
}

const orgPublic = ["id", "handle", "name"];
const orgInvitee = [...orgPublic, "admins"];
const orgMember = [...orgInvitee, "createdAt"];
/** The org's storage used, its own and its app storage pool's */
const orgUsage = [
  "dbStorageUsedBytes",
  "blobStorageUsedBytes",
  "appDbStorageUsedBytes",
  "appBlobStorageUsedBytes",
];
const views = {
  public: {
    org: orgPublic,
    team: { admins: "none", members: "none", invites: "own", requests: "own" },
  },
  invitee: {
    org: orgInvitee,
    team: { admins: "all", members: "none", invites: "own", requests: "own" },
  },
  member: {
    org: orgMember,
    team: { admins: "all", members: "all", invites: "own", requests: "own" },
  },
  teamAdmin: {
    org: orgMember,
    team: { admins: "all", members: "all", invites: "all", requests: "all" },
  },
  owner: {
    org: [...orgMember, ...orgUsage],
    team: { admins: "all", members: "all", invites: "all", requests: "all" },
  },
} as const satisfies Record<string, OrgView>;

/**
 * What each viewer sees of an org, in the dashboard. Each tier adds to the
 * one before; a deployment may add fields (`Extensions.shown`)
 */
export const orgRules: Rule<typeof orgViewerDims, OrgView>[] = [
  {
    id: "owner",
    text: "Owners see what members see and its storage used, and manage it",
    when: { owner: ["yes"] },
    then: views.owner,
  },
  {
    id: "teamAdmin",
    text: "Admins of its primary team also see who's invited and who asked",
    when: { owner: ["no"], primaryTeam: ["admin"] },
    then: views.teamAdmin,
  },
  {
    id: "member",
    text: "Members also see its members and creation date",
    when: { owner: ["no"], primaryTeam: ["member"] },
    then: views.member,
  },
  {
    id: "invitee",
    text: "Invitees also see its owners and its team's admins",
    when: { owner: ["no"], primaryTeam: ["invited"] },
    then: views.invitee,
  },
  {
    id: "anyone",
    text: "Anyone, requesters too, sees its ID, handle, name, and their own request",
    when: { owner: ["no"], primaryTeam: ["requested", "none", "unknown"] },
    then: views.public,
  },
];

/** What an app sees of an org (`organizations:get`, `organizations:list`): managing it is the dashboard's */
export const appOrgRules: Rule<typeof orgViewerDims, OrgView>[] = [
  {
    id: "member",
    text: "Apps of owners, team admins and members see the member view",
    when: { primaryTeam: ["admin", "member"] },
    then: views.member,
  },
  {
    id: "owner",
    text: "Apps of owners outside its team too",
    when: {
      owner: ["yes"],
      primaryTeam: ["invited", "requested", "none", "unknown"],
    },
    then: views.member,
  },
  {
    id: "invitee",
    text: "Apps of invitees see the invitee view",
    when: { owner: ["no"], primaryTeam: ["invited"] },
    then: views.invitee,
  },
  {
    id: "anyone",
    text: "Apps of anyone else see the public view",
    when: { owner: ["no"], primaryTeam: ["requested", "none", "unknown"] },
    then: views.public,
  },
];

/** Who sees another user: they themselves, a connected contact */
export const userViewerDims = {
  self: ["yes", "no"],
  connected: ["yes", "no"],
} as const;

const userPublic = ["id", "handle", "name"];

/** The fields of another user each viewer sees (when the user has them) */
export const userRules: Rule<typeof userViewerDims, string[]>[] = [
  {
    id: "self",
    text: "You see your own email",
    when: { self: ["yes"] },
    then: [...userPublic, "email"],
  },
  {
    id: "connected",
    text: "Connected contacts see each other's email",
    when: { self: ["no"], connected: ["yes"] },
    then: [...userPublic, "email"],
  },
  {
    id: "anyone",
    text: "Anyone else sees a user's ID, handle and name",
    when: { self: ["no"], connected: ["no"] },
    then: userPublic,
  },
];

/** The fields of your own user record you see */
export const ownUserFields = [
  "id",
  "handle",
  "name",
  "email",
  "createdAt",
  "dbStorageUsedBytes",
  "blobStorageUsedBytes",
  "appDbStorageUsedBytes",
  "appBlobStorageUsedBytes",
];

/** What `/users` adds to your own record: the limits on your storage and app storage pool */
export const ownUserPool = [
  "dbStorageLimitBytes",
  "blobStorageLimitBytes",
  "appDbStorageLimitBytes",
  "appBlobStorageLimitBytes",
];

/** What `GET /organizations` (one or all yours) adds for owners: the org's storage used (0 before it's measured) and the limits on it and its app storage pool */
export const orgPool = [
  ...orgUsage,
  "dbStorageLimitBytes",
  "blobStorageLimitBytes",
  "appDbStorageLimitBytes",
  "appBlobStorageLimitBytes",
];

/** Fields no client sees, of any record */
export const secretFields = ["workosUserId"];

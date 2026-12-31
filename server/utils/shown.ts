/**
 * What clients see of user and org records. Allow-lists: login provider IDs
 * stay on the server, another user's email goes to
 * connected contacts only. A deployment adds its own fields
 * (`Extensions.shown`).
 */
import type {
  Organization,
  TeamRecord,
  UserRecord,
} from "../types/db-records.ts";
import { isAdmin, isMember } from "./auth-checks.ts";

function pick<T extends object, K extends keyof T>(
  row: T,
  keys: readonly K[],
): Pick<T, K> {
  return Object.fromEntries(
    keys.filter((k) => k in row).map((k) => [k, row[k]]),
  ) as Pick<T, K>;
}

/** Fields a deployment adds to what clients see, from the whole record */
export interface ShownFields {
  /** Of your own user */
  ownUser?(user: UserRecord): Record<string, unknown>;
  /** Of an org, at the viewer's tier */
  org?(org: Organization, tier: OrgTier): Record<string, unknown>;
  /** Of a user's or org's public profile */
  profile?(account: UserRecord | Organization): Record<string, unknown>;
}

/** Your own user record (`MyUser`) */
export function ownUser(user: UserRecord, shown?: ShownFields) {
  return {
    ...pick(user, [
      "id",
      "handle",
      "name",
      "email",
      "createdAt",
      "home",
      "dbStorageUsedBytes",
      "blobStorageUsedBytes",
      "appDbStorageUsedBytes",
      "appBlobStorageUsedBytes",
    ]),
    ...shown?.ownUser?.(user),
  };
}

/** Anyone's view of another user */
export function publicUser(u: Pick<UserRecord, "id" | "handle" | "name">) {
  return { id: u.id, handle: u.handle, name: u.name };
}

/**
 * A user as `viewerId` sees them: their email only to themselves or a
 * `connected` contact
 */
export function userFor(
  u: Pick<UserRecord, "id" | "handle" | "name" | "email">,
  viewerId: string,
  connected: boolean,
): { id: string; handle?: string; name?: string; email?: string } {
  const shown = u.id === viewerId || connected;
  return shown ? { ...publicUser(u), email: u.email } : publicUser(u);
}

/**
 * How far a user sees into an org (or team), each tier adding to the one
 * before: anyone (requesters too), invited, member of its primary team,
 * admin of it, owner (org admin)
 */
export const orgTiers = [
  "public",
  "invitee",
  "member",
  "teamAdmin",
  "owner",
] as const;
export type OrgTier = (typeof orgTiers)[number];

/** `userId`'s tier in an org whose primary team is `team` (null: none) */
export function orgTier(
  org: { admins: string[] },
  team: TeamRecord | null,
  userId: string,
): OrgTier {
  if (isAdmin(org, userId)) return "owner";
  return team == null ? "public" : teamTier(team, userId);
}

/** `userId`'s tier in a team */
export function teamTier(team: TeamRecord, userId: string): OrgTier {
  if (isAdmin(team, userId)) return "teamAdmin";
  if (isMember(team, userId)) return "member";
  if (team.invites.includes(userId)) return "invitee";
  return "public";
}

/** Apps see at most this far: managing an org is the dashboard's */
export function appTier(tier: OrgTier): OrgTier {
  return orgTiers.indexOf(tier) > orgTiers.indexOf("member") ? "member" : tier;
}

const inviteeFields = ["id", "handle", "name", "admins"] as const;
const memberFields = [...inviteeFields, "createdAt"] as const;
const orgFields = {
  public: ["id", "handle", "name"],
  invitee: inviteeFields,
  member: memberFields,
  teamAdmin: memberFields,
  owner: [
    ...memberFields,
    "dbStorageUsedBytes",
    "blobStorageUsedBytes",
    "appDbStorageUsedBytes",
    "appBlobStorageUsedBytes",
  ],
} as const satisfies Record<OrgTier, readonly (keyof Organization)[]>;

/** An org at a tier */
export function orgView(org: Organization, tier: OrgTier, shown?: ShownFields) {
  const fields: readonly (keyof Organization)[] = orgFields[tier];
  return { ...pick(org, fields), ...shown?.org?.(org, tier) };
}

/**
 * A team at `userId`'s tier: its admins from invitees on, its members from
 * members on, who's invited and who asked to its admins (and the org's
 * owners); below that only `userId`'s own invite or request
 */
export function teamFor(
  team: TeamRecord,
  userId: string,
  tier: OrgTier = teamTier(team, userId),
): TeamRecord {
  if (tier === "teamAdmin" || tier === "owner") return team;
  const own = (ids: string[]) => ids.filter((id) => id === userId);
  return {
    ...team,
    admins: tier === "public" ? [] : team.admins,
    members: tier === "member" ? team.members : [],
    invites: own(team.invites),
    requests: own(team.requests),
  };
}

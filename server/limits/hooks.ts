/**
 * What accounts may do and store. Core limits nothing: no storage, API
 * call or download limits, orgs take anyone, everyone may send email. A
 * deployment with limits sets its own with `setLimits` at startup, before
 * serving.
 */
import type { BazaarStores } from "../bazaar/stores.ts";
import type { ServerConfig } from "../types/config.ts";
import type {
  App,
  Organization,
  TeamRecord,
  UserRecord,
} from "../types/db-records.ts";
import type { Result } from "../types/result.ts";
import { ok } from "../types/result.ts";
import type { DbError } from "../types/db-error.ts";

/** Whether and how long a user's calls are audit logged */
export interface AuditRetention {
  shouldLog: boolean;
  userRetentionDays: number;
  orgId?: string;
}

type Account = UserRecord | Organization;

/** What a refusal past a limit says */
export interface Refusals {
  storage: string;
  /** `limit`: the user's monthly allowance, formatted */
  apiCalls(limit: string): string;
  downloads(limit: string): string;
  email: string;
  listing: string;
  slug: string;
}

export interface Limits {
  refusals: Refusals;
  /** Bytes `owner` (an org when `org`) may keep in their own DBs or files */
  storageLimit(owner: Account, kind: "db" | "blob", org: boolean): number;
  /** Bytes of the DBs and files of `owner`'s apps */
  appStoragePool(
    stores: Pick<BazaarStores, "users" | "teams" | "orgs">,
    owner: Account,
  ): Promise<{ db: number; blob: number }>;
  /** Why `app` (its DB using `usage`) can't move from `from` to `to`, or undefined */
  transferRefusal(
    stores: BazaarStores,
    app: App,
    from: Account | null,
    to: Account,
    toType: "user" | "org",
    usage: { db: number; blob: number },
  ): Promise<string | undefined>;
  /** API calls the user may make a month */
  apiCallLimit(
    stores: BazaarStores,
    user: Pick<UserRecord, "id">,
  ): Promise<Result<number, DbError>>;
  /** Bytes a user with `apiCalls` a month may download a month */
  downloadLimit(apiCalls: number): number;
  /** Bytes anyone may download a month before their limit is known */
  downloadFloor: number;
  /** Why `org` can't take another person, or null when it can */
  memberRefusal(org: Organization): string | null;
  /**
   * The people of `org` (its primary team) are about to change, from `before`
   * to `team`. An error keeps them as they were (500 with it).
   */
  membersChanging(
    config: ServerConfig,
    org: Organization,
    team: TeamRecord,
    before: string[],
  ): Promise<string | null>;
  /** The people of `org` (its primary team) changed, from `before` to `team` */
  membersChanged(
    config: ServerConfig,
    org: Organization,
    team: TeamRecord,
    before: string[],
  ): Promise<void>;
  /** Teams (apart from app teams) `user` may own, or why none */
  teamAllowance(
    stores: BazaarStores,
    user: UserRecord,
  ): Promise<Result<number, string>>;
  /** Whether `user` may send email through the API */
  mayEmail(stores: BazaarStores, user: UserRecord): Promise<boolean>;
  /** Whether `org`'s admins may read its audit logs */
  orgAuditLogs(org: Organization): boolean;
  /** Whether and how long a user's calls in a context are audit logged */
  auditRetention(
    stores: BazaarStores,
    userId: string,
    ownerId?: string,
  ): Promise<AuditRetention>;
  /** The highest share of an app's sales its owner may take */
  maxAppFeePercent: number;
  /** Whether a user or org may list apps on its profile */
  mayList(entity: Account): boolean;
  /** Deploys of a site of `owner`'s app kept, the served one included (at least 2) */
  siteDeploys(owner: Account): number;
  /** Whether a user or org may choose its apps' slugs (each app gets a generated one anyway) */
  mayChooseSlug(owner: Account): boolean;
}

export const neutralRefusals: Refusals = {
  storage: "You have reached your storage limit. Delete data to make room.",
  apiCalls: (limit) =>
    `You reached your monthly API call limit (${limit}). It resets on the 1st.`,
  downloads: (limit) =>
    `You reached your monthly download limit (${limit}). It resets on the 1st.`,
  email: "This account may not send email",
  listing: "This account may not list apps on its profile",
  slug: "This account may not choose a slug",
};

export const noLimits: Limits = {
  refusals: neutralRefusals,
  storageLimit: () => Infinity,
  appStoragePool: async () => ({ db: Infinity, blob: Infinity }),
  transferRefusal: async () => undefined,
  apiCallLimit: async () => ok(Infinity),
  downloadLimit: () => Infinity,
  downloadFloor: Infinity,
  memberRefusal: () => null,
  membersChanging: async () => null,
  membersChanged: async () => {},
  teamAllowance: async () => ok(Infinity),
  mayEmail: async () => true,
  orgAuditLogs: () => true,
  auditRetention: async () => ({ shouldLog: true, userRetentionDays: 90 }),
  maxAppFeePercent: 0,
  mayList: () => true,
  siteDeploys: () => 6,
  mayChooseSlug: () => true,
};

let current: Limits = noLimits;

/** Called once at startup by a deployment with limits */
export function setLimits(l: Limits): void {
  current = l;
}

export function limits(): Limits {
  return current;
}

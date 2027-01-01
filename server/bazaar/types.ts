/**
 * Shapes the bazaar stores (bazaar/stores.ts) answer with, and each store's
 * type.
 */
import type { UserRecord, SessionRecord } from "../types/db-records.ts";
import type { BazaarStores } from "./stores.ts";

/** What the stores tell of another user */
export type UserSummary = Pick<
  UserRecord,
  "id" | "handle" | "name" | "email" | "emailVerified" | "home"
>;

/**
 * A user who signed up: their email verified, or their own server (a peer)
 * vouched for them. Others are only a row (an invite, say)
 */
export const signedUp = (u: Pick<UserSummary, "emailVerified" | "home">) =>
  u.emailVerified || u.home != null;

/** What an access token grants */
export type SessionGrant = Pick<
  SessionRecord,
  | "id"
  | "userId"
  | "appId"
  | "scope"
  | "accessTokenExpiresAt"
  | "clientId"
  | "apps"
  | "lastUsedAt"
>;

/** A tool's login, as its token's lookup answers */
export type ToolGrant = SessionGrant & { clientId: string; scope: string[] };

export type UserStore = BazaarStores["users"];
export type TeamStore = BazaarStores["teams"];
export type OrganizationStore = BazaarStores["orgs"];
export type AppStore = BazaarStores["apps"];
export type AppAuthStore = BazaarStores["appAuths"];
export type SessionStore = BazaarStores["sessions"];
export type PurchaseStore = BazaarStores["purchases"];
export type ApiUsageStore = BazaarStores["apiUsage"];
export type BytesServedStore = BazaarStores["bytesServed"];

// --- Re-exports from server api-types (which re-exports SDK types) ---

export {
  GranteeType,
  PurchaseType,
  PermissionType,
  ProductRepeatInterval,
} from "@bzr/bazaar-server/api-types.js";

export type {
  FilterComparison,
  FilterObject,
  Permission,
  Notification,
  GrantedPermission,
  Org,
  Team,
  Product,
  Purchase,
  PurchaseCommon,
  SinglePurchase,
  SubscriptionPurchase,
  MyUser,
  ApiUsageSummary,
  AppTransferTarget,
  ApiUsageContext,
  StorageItem,
  OtherUser,
  SearchResultUser,
} from "@bzr/bazaar-server/api-types.js";

export type {
  ContactResponse as Contact,
  ConnectionRequestResponse as ConnectionRequest,
} from "@bzr/bazaar-server/api-types.js";

// Local import for use in frontend-only types below
import type { Team } from "@bzr/bazaar-server/api-types.js";

// --- Frontend-only types ---

/**
 * If `name` is present it is validated on the server and must have a value.
 */
export type LoginRequestData = {
  email: string;
  code: string;
  handle?: string;
  name?: string;
};

export type App = {
  id: string;
  name: string;
  url: string;
  redirectUris: string[];
  feePercent?: number;
  ownerId?: string;
  ownerType?: "user" | "org";
  listing?: AppListing;
  /** Its static site; served at `siteUrl` */
  site?: {
    slug: string;
    spa?: boolean;
    /** The deploy that is served */
    deployId?: string;
    /** Deploys whose files are kept, oldest first */
    deploys?: SiteDeploy[];
  };
  siteUrl?: string;
};

/** How an app shows on its owner's public profile */
export type AppListing = {
  listed: boolean;
  tagline?: string;
  iconUrl?: string;
};

export type UserApp = {
  id: string;
  name: string;
  url: string;
  iconUrl?: string;
  /** The user's latest API call through the app, when known */
  lastUsedAt?: string;
  deleted: boolean;
  /** Error if app object doesn't exist.
   * If error, `name` = id, `url` = "", and `deleted` field will be absent */
  error: string;
  authorization: AppAuthorization | undefined;
  database: Database | undefined;
  sessions: Session[];
};

export type Database = {
  appId: string;
  appName: string;
  /** App's registered url. Absent when the app record is missing. */
  appUrl?: string;
  appIconUrl?: string;
  appDeleted: boolean;
  /** Error given instead of `appName` and `appDeleted` values. The `appId` field will be absent */
  error: string;
  name: string;
  bytes: number;
  /** Its files' (`_files` sizes) */
  fileBytes: number;
};

/** An app's login, or a dashboard login (`appId` "") */
export type Session = {
  id: string;
  userIp?: string;
  appId: string;
  /** App's registered url. Absent when the app record is missing. */
  appUrl?: string;
  accessTokenExpiresAt: Date;
  created: Date;
  /** The dashboard login this request was made with */
  current?: boolean;
};

export type AppAuthorization = {
  id: string;
  appId: string;
  appName: string;
  appUrl: string;
  appIconUrl?: string;
  appDeleted: boolean;
  /** Error given instead of `appName` and `appDeleted` values. The `appId` field will be absent */
  error: string;
  scope: string;
  /** The user's latest API call through the app */
  lastUsedAt?: string;
};

export type TeamInfo = {
  [key: string]: {
    name: string;
    handle: string;
    isUser: boolean;
    teams: Team[];
  };
};

export type OrgTeams = {
  [key: string]: Team[];
};

export enum AlertType {
  ERROR = "error",
  SUCCESS = "success",
}

export type Alert = {
  type: AlertType;
  message: string;
};

/** A deploy of an app's site (`bzr apps deploy`) */
export interface SiteDeploy {
  id: string;
  createdAt: string;
  files: number;
  bytes: number;
  /** When last served; none: never (its upload unfinished, say) */
  activatedAt?: string;
}

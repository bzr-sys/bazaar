import type { OidcConfig } from "../controllers/oidc-auth.ts";
import type express from "express";
import type { AppData } from "../appdata/index.ts";
import type { BazaarStores } from "../bazaar/stores.ts";
import type { CspSources } from "../middleware/csp.ts";
import type { ShownFields } from "../utils/shown.ts";
import type { Server as SocketServer } from "socket.io";
import type { TableDB } from "../db/table/types.ts";
import type { Watchdog } from "../utils/watchdog.ts";
import type { BytesServed } from "../utils/bytes-served.ts";
import type { EnvType } from "../utils/names.ts";
import type { BlobStore } from "../blob/types.ts";
import type { AuditCategory } from "./db-records.ts";
import type { AuditLogger } from "../audit/logger.ts";
import type { EndedLogins, IssuerKeys, ServerKey } from "../oauth2/signed.ts";
import type { ApiUsage } from "../utils/api-usage.ts";
import type { PushSender } from "../push/types.ts";
import type { NodeLink, OwnerSizes } from "../node/node.ts";
import type {
  SendEmailOptions,
  DomainVerificationResult,
} from "../email/types.ts";

// Email handler interface
export interface EmailHandler {
  /** From address of emails users send through the email API */
  userFrom: string;
  sendBzrEmail: (
    toEmail: string,
    subject: string,
    message: string,
  ) => Promise<unknown>;
  createContact: (
    email: string,
    name: string,
    handle: string,
  ) => Promise<unknown>;
  sendUserEmail: (opts: SendEmailOptions) => Promise<void>;
  addDomain: (domain: string) => Promise<DomainVerificationResult>;
  checkDomainVerification: (
    domain: string,
  ) => Promise<DomainVerificationResult>;
  removeDomain: (domain: string) => Promise<void>;
}

export interface WorkOSConfig {
  apiKey: string;
  clientId: string;
  redirectUri: string;
}

export interface AuditLogConfig {
  /** Which categories to log. Default: ["mutation"] */
  categories: AuditCategory[];
  /** Whether to log failed operations. Default: true */
  logFailures: boolean;
  /** Internal sink retention in days. Default: 90 */
  internalRetentionDays: number;
  /** Cleanup interval in milliseconds. Default: 6 hours */
  cleanupIntervalMs: number;
  /** Offload interval in milliseconds. Default: 1 hour */
  offloadIntervalMs: number;
  /** Name of the audit database. Default: "audit" */
  auditDbName: string;
}

/** A user's sockets of an app, or only those of one of its sessions */
/** A user's sockets to close: of an app (absent: of every app), of a login */
export interface RevokedSockets {
  userId: string;
  appId?: string;
  sessionId?: string;
}

/** What a deployment adds to core's routes */
export interface Extensions {
  /** Routes at the root, before the dashboard and body parsing */
  root?(app: express.Express): void;
  /** Routers under /api/v1, before core's */
  api?(api: express.Router): void;
  /** Socket.IO middleware, after core's authentication */
  socket?(io: SocketServer): void;
  /** Sources the dashboard's CSP allows besides its own */
  csp?: CspSources;
  /** Record fields clients see besides core's */
  shown?: ShownFields;
  /** The audit category of a request to a deployment's own routes (method uppercase) */
  auditCategory?(method: string, path: string): AuditCategory | undefined;
  /**
   * Before core handles a request about an org or team, after
   * authentication (`ownerId`: its ID, or a new team's owner): may answer it
   * instead, e.g. where that owner's data is. Calls `next()` otherwise
   */
  atOwner?(
    ownerId: string,
    req: express.Request,
    res: express.Response,
    next: express.NextFunction,
  ): void | Promise<void>;
  /** After core closed this server's sockets of a revoked app or token, e.g. to close them elsewhere too */
  onRevoked?(revoked: RevokedSockets): void | Promise<void>;
}

/** A user of some server, as a registry lists them */
export interface ListedUser {
  id: unknown;
  /** `name@<their home's host>` */
  handle: unknown;
  home: unknown;
}

/** A directory of servers' users (peer/registry.ts) */
export interface Registry {
  /** A user by `name@host`, or by the `emailKey` of their email; null when none */
  findUser(
    by: { handle: string } | { emailHash: string },
  ): Promise<ListedUser | null>;
  /** List this server's users, so others find them */
  putUsers(
    users: { id: string; handle?: string; email?: string }[],
  ): Promise<void>;
}

export interface ServerConfig {
  env: EnvType;
  /** The bazaar system DB's tables */
  stores: BazaarStores;
  appData: AppData;
  /** Audit log DB, when audit logging is on */
  auditDb?: TableDB;
  watchdog: Watchdog;
  email: EmailHandler;
  /** Sends Web Push to users' devices. No push without it */
  push?: PushSender;
  /** Signs file URLs (utils/file-url.ts): 32+ characters, the same on every server */
  fileUrlSecret: string;
  frontendDir: string;
  version: string;
  workos?: WorkOSConfig;
  /**
   * The other servers this one federates with (peer/peer.ts): their users
   * log in here, and its own log in there. Set by `server()` when absent:
   * the active backends of the registry this server joined
   * (peer/registry.ts). None on a data node
   */
  acceptsPeer?: (url: string) => boolean | Promise<boolean>;
  /**
   * The directory of servers and their users (peer/registry.ts): finds a
   * user of another server, and lists this server's. Set by `server()` when
   * absent: the registry this server joined. None on a data node
   */
  registry?: Registry;
  /** Dashboard login through an OpenID Connect provider (not with `workos`) */
  oidc?: OidcConfig;
  /** Enables /auth/dev-login in prod, gated by the X-Dev-Login-Secret header. */
  devLoginSecret?: string;
  /** The API URL that serves `ownerId`'s data when it isn't this server */
  getDataLocation: (opts: { ownerId: string }) => Promise<string | undefined>;
  /** This server's public API URL (asked each time), for answers that tell clients which API to use and URLs it hands out. Also the issuer and audience of server tokens (oauth2/signed.ts): none are issued or taken without it */
  publicUrl?: () => string | undefined;
  /** Signs this server's server tokens. Set by `server()` when absent: a new key, so tokens end on restart */
  serverKey?: ServerKey;
  /** Whether this server takes server tokens issued by another server (its URL, no trailing slash). Its own: always. None else without it */
  trustsIssuer?: (iss: string) => boolean | Promise<boolean>;
  /** Set on a data node (node/node.ts): this server keeps only the data of owners its main server places on it, and serves only the context API */
  node?: NodeLink;
  /** What owners' data takes on a data node that keeps it, as the node reports it every hour. Dropped without it */
  onNodeSizes?: (node: string, sizes: OwnerSizes[]) => void | Promise<void>;
  /** Finds a trusted issuer's public keys. Set by `server()` when absent: from the issuer's `/.well-known/jwks.json` */
  issuerKeys?: IssuerKeys;
  /** The dashboard's URL (`DASHBOARD_URL`), for links in emails. Emails name no link without it */
  dashboardUrl?: string;
  /** Where users ask for more (`SUPPORT_EMAIL`), named in limit errors when set */
  supportEmail?: string;
  blobStore: BlobStore;
  /** What anyone may read: listing icons. `blobStore` without it */
  publicBlobStore?: BlobStore;
  /** Apps' static sites are served at `{slug}.{sitesDomain}`. None without it */
  sitesDomain?: string;
  auditLog?: AuditLogConfig;
  auditBlobStore?: BlobStore;
  auditLogger?: AuditLogger;
  /** Counts each user's API calls. Not counted without it */
  apiUsage?: ApiUsage;
  /** Counts bytes served per user, app and owner, and checks the monthly limit. Neither without it */
  bytesServed?: BytesServed;
  /** Routes a deployment adds */
  extensions?: Extensions;
  /** Close a user's sockets on this server. Set by `server()` */
  disconnectUser?: (userId: string) => void;
  /** Close these sockets on this server. Set by `server()` */
  disconnectSockets?: (socketIds: string[]) => void;
  /** Close a user's sockets of a revoked app or token on this server. Set by `server()` */
  disconnectRevoked?: (revoked: RevokedSockets) => void | Promise<void>;
  /** Logins ended here, whose server tokens are refused. Set by `server()` */
  endedLogins?: EndedLogins;
}

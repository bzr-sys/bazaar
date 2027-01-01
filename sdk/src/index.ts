import { API } from "./api/raw.js";
import { Connection } from "./api/connection.js";
import { CollectionAPI } from "./api/collection.js";
import { CollectionsAPI } from "./api/collections.js";
import { TableAPI } from "./api/table.js";
import { TablesAPI } from "./api/tables.js";
import { PermissionsAPI } from "./api/permissions.js";
import { SocialAPI } from "./api/social.js";
import { Auth } from "./auth/index.js";
import { ServerTokens } from "./auth/server-tokens.js";
import {
  apiUriKeyName,
  appUriKeyName,
  bazaarUri,
  dataUriKeyName,
} from "./constants/index.js";
import type {
  AnyDoc,
  BazaarOptions,
  CollectionOptions,
  ContextOptions,
  Doc,
  LoginType,
} from "./types/index.js";
import { NotificationsAPI } from "./api/notifications.js";
import { OrganizationsAPI } from "./api/organizations.js";
import { BazaarContext } from "./api/context.js";
import { EmailAPI } from "./api/email.js";
import { MarketAPI, MonetizationAPI } from "./api/market.js";
import { FilesAPI } from "./api/files.js";
import { BazaarError, ErrorTypes } from "./utils/index.js";

/**
 * Types of errors that can return from the API
 */
export {
  ErrorTypes,
  BazaarError,
  isUserDoesNotExistError,
  isNoAppUserError,
  isNoPermissionError,
  isLimitError,
  isOfflineError,
  arrayMirrorSubscribeListener,
  objectMirrorSubscribeListener,
  noSharingNotification,
} from "./utils/index.js";
export { CollectionAPI } from "./api/collection.js";
export { CollectionsAPI } from "./api/collections.js";
export { TableAPI } from "./api/table.js";
export { TablesAPI } from "./api/tables.js";
export { PermissionsAPI } from "./api/permissions.js";
export { SocialAPI } from "./api/social.js";
export { BazaarContext } from "./api/context.js";
export { NotificationsAPI, PushAPI } from "./api/notifications.js";
export { OrganizationsAPI } from "./api/organizations.js";
export { MarketAPI, MonetizationAPI } from "./api/market.js";
export { FilesAPI } from "./api/files.js";

/**
 * Enums
 */
export {
  OrderByType,
  PermissionType,
  LoginType,
  SendNotification,
  GranteeType,
  EntityType,
  PurchaseType,
  ProductRepeatInterval,
} from "./types/index.js";

export type {
  User,
  Contact,
  Team,
  Org,
  OrgSummary,
  AnyPermission,
  UserPermission,
  GroupPermission,
  OrgPermission,
  TeamPermission,
  Permission,
  NewPermission,
  PermissionTemplate,
  GrantedPermission,
  PermissionGroup,
  NewPermissionGroup,
  SharingNotification,
  Notification,
  CreateNotification,
  PushPayload,
  FilterObject,
  FilterComparison,
  OrderBy,
  BazaarMessage,
  Link,
  Doc,
  AnyDoc,
  DeepPartial,
  SubscribeListener,
  LimitDetails,
  LimitName,
  BazaarOptions,
  APIOptions,
  CollectionOptions,
  ContextOptions,
  PermissionsQuery,
  LinksQuery,
  GrantedPermissionsQuery,
  CalendarInvite,
  EmailMessage,
  Product,
  NewProduct,
  PurchaseCommon,
  SubscriptionPurchase,
  SinglePurchase,
  Purchase,
  ProductUpdate,
  Sale,
  MonetizationStatus,
  ColumnType,
  ColumnDef,
  ColumnChanges,
  TableGetAllOptions,
  TableQueryOptions,
  BazaarFile,
  FileMetadata,
  FileListResult,
  FileListOptions,
  TransferProgress,
  OnProgress,
} from "./types/index.js";

/**
 * The primary class of the Bazaar JS SDK to help you more easily build web apps with Bazaar.
 */
export class BazaarApp {
  /**
   * Auth handles authentication and login
   */

  private auth: Auth;

  /**
   * The connection to the user's server, and to other servers contexts are on
   */
  private connection: Connection;
  private otherConnections = new Map<string, Connection>();
  private serverTokens = new ServerTokens();

  /**
   * A wrapper of the low level Data API
   */
  private api: API;

  /**
   * Access to the collections API
   */
  collections: CollectionsAPI;

  /**
   * Access to the permissions API
   */
  permissions: PermissionsAPI;

  /**
   * Access to the notifications API
   * @alpha
   */
  notifications: NotificationsAPI;

  /**
   * Access to the social API
   */
  social: SocialAPI;

  /**
   * Access to the organizations API
   */
  orgs: OrganizationsAPI;

  /**
   * Access to the email API
   * @alpha
   */
  private email: EmailAPI;

  /**
   * Access to the tables DDL API
   * @alpha
   */
  private tables: TablesAPI;

  /**
   * Access to the market API: products, purchases, sales
   * @beta
   */
  market: MarketAPI;

  /** @deprecated Renamed to {@link market}; `market.canSell()` replaces `status()`. */
  monetization: MonetizationAPI;

  /**
   * Access to the files/blob storage API
   * @beta
   */
  files: FilesAPI;

  // URI of this Bazaar instance (used to complete links URLs)
  private bazaarUri: string = bazaarUri;
  private appId: string;

  constructor(options: BazaarOptions) {
    this.appId = options.appId;
    if (options.bazaarUri !== undefined) {
      this.bazaarUri = options.bazaarUri;
    }

    // Initialize API and make a connection to the Data API if logged in
    this.connection = new Connection(
      () => localStorage.getItem(apiUriKeyName),
      async () => {
        await options.onApiConnect?.(this);
      },
      async (message: string, type?: number) => {
        if (options.onApiConnectError) {
          await options.onApiConnectError(this, message);
          return;
        }
        console.error("API connection error:", message);
        // The token is no good (e.g. expired): a new login is the way back.
        // An incomplete profile is finished on Bazaar, logged in.
        if (type !== ErrorTypes.ProfileIncomplete) this.logOut();
      },
    );
    this.connection.onDisconnect = async () => {
      await options.onApiDisconnect?.(this);
    };
    this.limitCallback = options.onLimitReached;
    this.connection.onLimitReached = this.limitReached;
    this.connection.onAnswered = this.answered;
    // The user's own data goes where the login said it is
    this.api = new API(
      { bazaarUri: this.bazaarUri },
      this.connection,
      undefined,
      () => this.dataConnection(),
      () => this.appConnection(),
    );
    this.connection.connect();

    // Initialize authentication (auto-login or auto-complete-login if possible)
    this.auth = new Auth(
      {
        appId: this.appId,
        bazaarUri: this.bazaarUri,
        loginRedirectUri: options.loginRedirectUri,
      },
      async () => {
        this.connection.connect();
        await options.onLogin?.(this);
      },
      async (message: string) => {
        if (options.onLoginError) {
          await options.onLoginError(this, message);
          return;
        }
        console.error("Login error:", message);
      },
    );

    this.collections = new CollectionsAPI(this.api);
    this.permissions = new PermissionsAPI(this.api, this.bazaarUri);
    this.notifications = new NotificationsAPI(this.api);
    // The next user of this browser doesn't get this one's pushes
    const { push } = this.notifications;
    this.auth.onLogOut = () =>
      push.supported() && globalThis.Notification.permission === "granted"
        ? push.disable()
        : undefined;
    this.social = new SocialAPI(this.api);
    this.orgs = new OrganizationsAPI(this.api);
    this.email = new EmailAPI(this.api);
    this.tables = new TablesAPI(this.api);
    this.market = new MarketAPI(this.api, this.appId);
    this.monetization = new MonetizationAPI(this.api, this.appId);
    this.files = new FilesAPI(this.api);
  }

  /**
   * Sets a callback function an app can run when it connects or re-connects to the API.
   */
  onApiConnect(f: (bzr: BazaarApp) => Promise<void>) {
    this.connection.onConnect = async () => {
      await f(this);
    };
  }

  /**
   * Sets a callback function an app can run when the server refuses the user.
   *
   * e.g. Invalid access token. Network and server failures don't count: the
   * connection keeps trying, and restores subscriptions once it's back.
   *
   * Without one, a refused user is logged out, unless their profile is
   * incomplete.
   */
  onApiConnectError(f: (bzr: BazaarApp, message: string) => Promise<void>) {
    this.connection.onConnectError = async (message: string) => {
      await f(this, message);
    };
  }

  /**
   * Sets a callback function an app can run when the connection to the API is
   * lost, e.g. to show "offline". The connection keeps trying by itself:
   * `onApiConnect` runs once it's back.
   */
  onApiDisconnect(f: (bzr: BazaarApp) => Promise<void>) {
    this.connection.onDisconnect = async () => {
      await f(this);
    };
  }

  /**
   * Whether the connection to the API is up. Calls made while it's down wait
   * for it, up to 10 seconds, then throw a `BazaarError` of type `Offline`.
   * Without a network they throw at once.
   */
  isConnected(): boolean {
    return this.connection.connected;
  }

  /**
   * Sets a callback function an app can run when a call is refused over a
   * limit, e.g. to tell the user their storage is full. Once per limit: again
   * only after a call it refused went through. Each refused call still throws.
   * The error's `limit` says which limit, and whose it is.
   */
  onLimitReached(f: (bzr: BazaarApp, error: BazaarError) => Promise<void>) {
    this.limitCallback = f;
  }

  private limitCallback?: BazaarOptions["onLimitReached"];

  /** Limits reported, each with the calls it refused since */
  private limitsReported = new Map<string, Set<string>>();

  /** Runs `onLimitReached` for a call refused on any connection, once per limit */
  private limitReached = (error: BazaarError, call: string): void => {
    const key =
      error.limit == null
        ? String(error.type)
        : `${error.limit.name} ${error.limit.whose}`;
    const refused = this.limitsReported.get(key);
    if (refused) {
      refused.add(call);
      return;
    }
    this.limitsReported.set(key, new Set([call]));

    const callback = this.limitCallback;
    if (callback === undefined) return;
    Promise.resolve()
      .then(() => callback(this, error))
      .catch((e: unknown) => {
        console.error("onLimitReached failed:", e);
      });
  };

  /** A call went through: the limits that refused it are lifted */
  private answered = (call: string): void => {
    for (const [key, refused] of this.limitsReported) {
      if (refused.has(call)) this.limitsReported.delete(key);
    }
  };

  //
  // Login methods
  //

  /**
   * Sets a callback function an app can run a login error occurs.
   *
   * e.g. Authorization code is invalid
   */
  onLoginError(f: (bzr: BazaarApp, message: string) => Promise<void>) {
    this.auth.onLoginError = async (message: string) => {
      await f(this, message);
    };
  }

  /**
   * Sets a callback function an app can run when a user has successfully logged in.
   *
   * e.g. Set state, redirect, etc.
   */
  onLogin(f: (bzr: BazaarApp) => Promise<void>) {
    this.auth.onLogin = async () => {
      this.connection.connect();
      await f(this);
    };
  }

  /**
   * Opens a pop-up window to perform OAuth login.
   * Will fallback to redirect login if pop-up fails to open, if `options.type` is not `popup` (meaning an app has explicitly opted out of falling back to redirect login)
   * Without `options.type`, an app installed on the device (a PWA) logs in by redirect.
   *
   * Settles when the login finished or the user closed the pop-up: check {@link isLoggedIn}.
   */
  async login(options?: { type?: LoginType }): Promise<void> {
    return this.auth.login(options);
  }

  /**
   * Checks if the user is logged in.
   * i.e. if an access token is in local storage.
   */
  isLoggedIn(): boolean {
    return this.auth.isLoggedIn();
  }

  /**
   * Logs out a user.
   * Deletes the access token from local storage, stops push notifications to
   * this device if they're on, and reloads the page.
   */
  logOut(): void {
    return this.auth.logOut();
  }

  /**
   * Gets a collection interface (API access to the specified collection)
   * @param collectionName - The name of the collection to create the interface for.
   * @param collectionOptions - An optional object for specifying an onCreate hook. The onCreate hook sets up a collection when it is created (e.g., to set up permissions)
   */
  collection<T extends Doc = AnyDoc>(
    collectionName: string,
    collectionOptions?: CollectionOptions,
  ): CollectionAPI<T> {
    return new CollectionAPI<T>(this.api, collectionName, collectionOptions);
  }

  /**
   * Gets a table interface (API access to the specified table)
   * @param tableName - The name of the table.
   * @alpha
   */
  private table<T extends Doc>(tableName: string): TableAPI<T> {
    return new TableAPI<T>(this.api, tableName);
  }

  /**
   * Gets a context: the same APIs on another owner's database. It shares its
   * server's connection, so contexts are cheap.
   */
  async createContext(options: ContextOptions) {
    const ctx = await this.api.createContext(options);
    const uri = ctx.uri ?? this.api.dataUri();
    const context = new BazaarContext(
      { bazaarUri: uri, context: options },
      this.connectionTo(uri),
      async () => {
        const moved = await this.api.createContext(options);
        return this.connectionTo(moved.uri ?? this.api.dataUri());
      },
    );
    // The owner's data is on another server: that server sets the context up
    if (ctx.uri != null && uri !== this.api.dataUri()) {
      try {
        await context.setUp(options);
      } catch (e) {
        await context.close();
        throw e;
      }
    }
    return context;
  }

  /** The server of the user's own data: another one when the login named it */
  private dataConnection(): Connection {
    const uri = localStorage.getItem(dataUriKeyName);
    return uri === null ? this.connection : this.connectionTo(uri);
  }

  /** The app's server, when the user logged in at another one */
  private appConnection(): Connection | undefined {
    const uri = localStorage.getItem(appUriKeyName);
    return uri === null ? undefined : this.connectionTo(uri);
  }

  private connectionTo(uri: string): Connection {
    if (uri === this.api.dataUri()) return this.connection;
    let connection = this.otherConnections.get(uri);
    if (connection === undefined) {
      connection = new Connection(
        () => uri,
        async () => {},
        // Whether the user may be here is for their own server to say
        async (message: string) => {
          console.error(`Connection to ${uri} refused:`, message);
        },
        () => this.otherConnections.delete(uri),
        // The login token stays with the user's own server
        (fresh) => this.serverTokens.get(uri, fresh),
      );
      connection.onLimitReached = this.limitReached;
      connection.onAnswered = this.answered;
      connection.connect();
      this.otherConnections.set(uri, connection);
    }
    return connection;
  }

  /**
   * Context of the app's own DB, owned by the app's team (ID = app ID).
   */
  async appContext() {
    return this.createContext({ ownerId: this.appId });
  }
}

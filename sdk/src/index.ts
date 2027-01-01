import { API } from "./api/raw.js";
import { Connection } from "./api/connection.js";
import { CollectionAPI } from "./api/collection.js";
import { CollectionsAPI } from "./api/collections.js";
import { TableAPI } from "./api/table.js";
import { TablesAPI } from "./api/tables.js";
import { PermissionsAPI } from "./api/permissions.js";
import { SocialAPI } from "./api/social.js";
import { Auth } from "./auth/index.js";
import {
  AuthState,
  storedUser,
  storeUser,
  type AuthStatus,
} from "./auth/state.js";
import { storage } from "./utils/browser.js";
import { apiUriKeyName, bazaarUri, tokenKeyName } from "./constants/index.js";
import type {
  AnyDoc,
  BazaarOptions,
  CollectionOptions,
  ContextOptions,
  Doc,
  LoginType,
  User,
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
  isDatabaseDoesNotExistError,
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
export { AuthState } from "./auth/state.js";
export type { AuthStatus, AuthSnapshot } from "./auth/state.js";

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
   * Whether the user is logged in, and who they are. Synchronous, and
   * observable with `auth.onChange`.
   */
  readonly auth: AuthState;

  /** Sets {@link auth} */
  private setAuth!: (status: AuthStatus, user?: User | null) => void;

  /**
   * Login and logout: the OAuth flow
   */
  private authFlow: Auth;

  /**
   * The connection to the user's server, and to other servers contexts are on
   */
  private connection: Connection;
  private otherConnections = new Map<string, Connection>();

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

  /** The app's callbacks, from the options or the `on…` methods */
  private callbacks: Pick<
    BazaarOptions,
    | "onLogin"
    | "onLoginError"
    | "onApiConnect"
    | "onApiConnectError"
    | "onApiDisconnect"
    | "onLimitReached"
  >;

  /** Counts logouts: what a user's call answers after one is stale */
  private session = 0;

  /** The user's record is fetched once per page load */
  private userFetched = false;
  private userLoading?: { session: number; done: Promise<void> };

  constructor(options: BazaarOptions) {
    this.appId = options.appId;
    if (options.bazaarUri !== undefined) {
      this.bazaarUri = options.bazaarUri;
    }
    this.callbacks = { ...options };

    // A stored user is there at once; a token without one soon
    const user = storedUser();
    this.auth = new AuthState(
      {
        status: user ? "loggedIn" : this.hasToken() ? "loggingIn" : "loggedOut",
        user,
      },
      (set) => (this.setAuth = set),
    );

    // Initialize API and make a connection to the Data API if logged in
    this.connection = new Connection(
      () => storage.get(apiUriKeyName),
      async () => {
        await this.knowUser();
        await this.callbacks.onApiConnect?.(this);
      },
      async (message: string, type?: number) => {
        const error = new BazaarError(type ?? ErrorTypes.Unspecified, message);
        if (this.callbacks.onApiConnectError) {
          await this.callbacks.onApiConnectError(this, message, error);
          return;
        }
        console.error("API connection error:", message);
        // The token is no good (e.g. expired): a new login is the way back.
        // An incomplete profile is finished on Bazaar, logged in.
        if (type !== ErrorTypes.ProfileIncomplete) this.logOut();
      },
    );
    this.connection.onDisconnect = async () => {
      await this.callbacks.onApiDisconnect?.(this);
    };
    this.connection.onLimitReached = this.limitReached;
    this.connection.onAnswered = this.answered;
    this.api = new API({ bazaarUri: this.bazaarUri }, this.connection);

    this.collections = new CollectionsAPI(this.api);
    this.permissions = new PermissionsAPI(this.api, this.bazaarUri);
    this.notifications = new NotificationsAPI(this.api);
    this.social = new SocialAPI(this.api, () => this.auth.user);
    this.orgs = new OrganizationsAPI(this.api);
    this.email = new EmailAPI(this.api);
    this.tables = new TablesAPI(this.api);
    this.market = new MarketAPI(this.api, this.appId);
    this.monetization = new MonetizationAPI(this.api, this.appId);
    this.files = new FilesAPI(this.api);

    this.connection.connect();

    // Back from a redirect login: it completes as the flow starts
    const completing = Auth.hasLoginQueryParams() && window.opener == null;
    // Initialize authentication (auto-login or auto-complete-login if possible)
    this.authFlow = new Auth(
      {
        appId: this.appId,
        bazaarUri: this.bazaarUri,
        loginRedirectUri: options.loginRedirectUri,
      },
      async () => {
        this.connection.connect();
        await this.knowUser();
        await this.callbacks.onLogin?.(this);
      },
      async (message: string, error: BazaarError) => {
        // A token from before still holds: that user is back
        if (this.hasToken()) void this.knowUser();
        else this.setAuth("loggedOut");
        if (this.callbacks.onLoginError) {
          await this.callbacks.onLoginError(this, message, error);
          return;
        }
        console.error("Login error:", message);
      },
    );
    this.authFlow.reloadOnLogOut = options.reloadOnLogOut ?? true;
    this.authFlow.onLoginStart = () => {
      this.session++;
      this.userFetched = false;
      this.setAuth("loggingIn");
    };
    if (completing) this.authFlow.onLoginStart();
    // The next user of this browser doesn't get this one's pushes
    const { push } = this.notifications;
    this.beforeLogOut(async () => {
      if (
        push.supported() &&
        globalThis.Notification.permission === "granted"
      ) {
        await push.disable();
      }
    });
    this.authFlow.onLogOut = () =>
      this.logOutSteps.size === 0
        ? undefined
        : Promise.allSettled([...this.logOutSteps].map((f) => f())).then(
            () => {},
          );
    this.authFlow.onLoggedOut = () => this.closeConnections();
  }

  /** What runs on logout before the reload or the connections close */
  private logOutSteps = new Set<() => Promise<void>>();

  /**
   * Runs `f` on every logout (also of a refused user) after `auth` turned
   * `loggedOut`, and waits for it, at most 2 seconds, before the page reloads
   * or, with `reloadOnLogOut: false`, the connections close. For the SDK's
   * own parts, e.g. clearing what it keeps on the device.
   * @returns A function that stops it
   * @hidden
   */
  beforeLogOut(f: () => Promise<void>): () => void {
    this.logOutSteps.add(f);
    return () => {
      this.logOutSteps.delete(f);
    };
  }

  /** A token and its server are stored */
  private hasToken(): boolean {
    return (
      storage.get(tokenKeyName) !== null && storage.get(apiUriKeyName) !== null
    );
  }

  /**
   * Fetches the user's record: before going on when not known yet, else once
   * per page load, in the background
   */
  private async knowUser(): Promise<void> {
    if (this.userFetched) return;
    const session = this.session;
    if (this.userLoading?.session !== session) {
      const loading = this.api
        .usersGet()
        .then(({ data }) => {
          // Logged out or in again meanwhile: not this user
          if (session !== this.session || !this.hasToken()) return;
          this.userFetched = true;
          storeUser(data);
          this.setAuth("loggedIn", data);
        })
        .catch((e: unknown) => {
          console.error("Getting the logged in user failed:", e);
        })
        .finally(() => {
          if (this.userLoading?.done === loading) this.userLoading = undefined;
        });
      this.userLoading = { session, done: loading };
    }
    if (this.auth.user === null) await this.userLoading?.done;
  }

  /** Closes every connection: the user is gone */
  private closeConnections(): void {
    this.connection.close();
    for (const connection of this.otherConnections.values()) connection.close();
    this.otherConnections.clear();
  }

  /**
   * Sets a callback function an app can run when it connects or re-connects to the API.
   * Same as the `onApiConnect` option: the last one set counts.
   */
  onApiConnect(f: (bzr: BazaarApp) => Promise<void>) {
    this.callbacks.onApiConnect = f;
  }

  /**
   * Sets a callback function an app can run when the server refuses the user.
   * Same as the `onApiConnectError` option: the last one set counts.
   *
   * e.g. Invalid access token. Network and server failures don't count: the
   * connection keeps trying, and restores subscriptions once it's back.
   *
   * Without one, a refused user is logged out (`auth.status` turns
   * `loggedOut`), unless their profile is incomplete
   * (`error.type === ErrorTypes.ProfileIncomplete`). Most apps need none.
   */
  onApiConnectError(
    f: (bzr: BazaarApp, message: string, error: BazaarError) => Promise<void>,
  ) {
    this.callbacks.onApiConnectError = f;
  }

  /**
   * Sets a callback function an app can run when the connection to the API is
   * lost, e.g. to show "offline". The connection keeps trying by itself:
   * `onApiConnect` runs once it's back.
   * Same as the `onApiDisconnect` option: the last one set counts.
   */
  onApiDisconnect(f: (bzr: BazaarApp) => Promise<void>) {
    this.callbacks.onApiDisconnect = f;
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
   * Same as the `onLimitReached` option: the last one set counts.
   */
  onLimitReached(f: (bzr: BazaarApp, error: BazaarError) => Promise<void>) {
    this.callbacks.onLimitReached = f;
  }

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

    const callback = this.callbacks.onLimitReached;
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
   * Same as the `onLoginError` option: the last one set counts.
   *
   * e.g. Authorization code is invalid
   */
  onLoginError(
    f: (bzr: BazaarApp, message: string, error: BazaarError) => Promise<void>,
  ) {
    this.callbacks.onLoginError = f;
  }

  /**
   * Sets a callback function an app can run when a user has successfully logged in.
   * Same as the `onLogin` option: the last one set counts. `auth.user` is
   * set by then, unless fetching it failed.
   *
   * e.g. Set state, redirect, etc.
   */
  onLogin(f: (bzr: BazaarApp) => Promise<void>) {
    this.callbacks.onLogin = f;
  }

  /**
   * Opens a pop-up window to perform OAuth login.
   * Will fallback to redirect login if pop-up fails to open, if `options.type` is not `popup` (meaning an app has explicitly opted out of falling back to redirect login)
   * Without `options.type`, an app installed on the device (a PWA) logs in by redirect.
   *
   * Settles when the login finished or the user closed the pop-up: check
   * `auth.status`. After a login, `auth.user` is set.
   */
  async login(options?: { type?: LoginType }): Promise<void> {
    return this.authFlow.login(options);
  }

  /**
   * Checks if the user is logged in.
   * i.e. if an access token is in local storage. `auth.status` tells more.
   */
  isLoggedIn(): boolean {
    return this.authFlow.isLoggedIn();
  }

  /**
   * Logs out a user.
   * Deletes the access token from local storage, sets `auth` to `loggedOut`,
   * stops push notifications to this device if they're on, and reloads the
   * page. With the `reloadOnLogOut: false` option it closes the connections
   * instead: the app drops the user's data itself.
   */
  logOut(): void {
    if (storage.get(tokenKeyName) === null) return;
    this.session++;
    this.userFetched = false;
    storeUser(null);
    this.social.forget();
    this.limitsReported.clear();
    this.setAuth("loggedOut");
    this.authFlow.logOut();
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

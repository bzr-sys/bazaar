import { BazaarApp, BazaarError } from "../index.js";
// eslint-disable-next-line @typescript-eslint/no-unused-vars
import type { API } from "../api/raw.js";

// ── Re-export all shared types from @bzr/bazaar-types ────────────────
export * from "@bzr/bazaar-types";

// ── SDK-specific types (reference BazaarApp) ─────────────────────────

/**
 * Options for initializing a BazaarApp instance
 */
export type BazaarOptions = {
  appId: string;

  /**
   * The URI the auth server redirects to with an auth code after login request approval.
   * One of the app's redirect URIs. Defaults to the page's origin, e.g.
   * `https://example-app.com`: set it when the app lives under a path.
   */
  loginRedirectUri?: string;

  /**
   * Whether logging out reloads the page, which drops the user's data the app
   * holds. Default `true`. With `false` the SDK closes its connections and
   * `auth.onChange` listeners reset the app.
   */
  reloadOnLogOut?: boolean;

  /**
   * Public URI for the API & OAuth server.
   */
  bazaarUri?: string;

  /**
   * Provide a callback to handle a successful login.
   *
   * e.g. Set state, redirect, etc.
   */
  onLogin?: (bzr: BazaarApp) => Promise<void>;

  /**
   * Provide a callback to handle a failed login. E.g. invalid authorization code.
   *
   * e.g. Set state, redirect, etc.
   */
  onLoginError?: (
    bzr: BazaarApp,
    message: string,
    error: BazaarError,
  ) => Promise<void>;

  /**
   * Provide a callback to handle API connections. Will be called after login and any subsequent re-connection.
   */
  onApiConnect?: (bzr: BazaarApp) => Promise<void>;

  /**
   * Provide a callback for when the server refuses the user: unauthorized, or expired token.
   * Network and server failures don't count: the connection keeps trying, and restores subscriptions once it's back.
   * Without one, a refused user is logged out (`auth.status` turns `loggedOut`),
   * unless their profile is incomplete (`error.type === ErrorTypes.ProfileIncomplete`).
   * Most apps need none.
   */
  onApiConnectError?: (
    bzr: BazaarApp,
    message: string,
    error: BazaarError,
  ) => Promise<void>;

  /**
   * Provide a callback for when the connection to the API is lost, e.g. to show "offline".
   * The connection keeps trying by itself: `onApiConnect` is called once it's back.
   */
  onApiDisconnect?: (bzr: BazaarApp) => Promise<void>;

  /**
   * Provide a callback for when a call is refused over a limit, e.g. to tell the user their storage is full.
   * Once per limit: again only after a call it refused went through. Each refused call still throws.
   * The error's `limit` says which limit, and whose it is.
   */
  onLimitReached?: (bzr: BazaarApp, error: BazaarError) => Promise<void>;
};

/** An enum's members, or their string values: `GranteeType.USER` or `"user"` */
type EnumOrValue<E extends string> = E | `${E}`;

/**
 * `T` whose enum fields also take the enum's string values, e.g.
 * `{ granteeType: "user", types: ["read"] }`
 */
export type Loose<T> = T extends unknown
  ? {
      [K in keyof T]: NonNullable<T[K]> extends string
        ? EnumOrValue<NonNullable<T[K]>> | Extract<T[K], undefined>
        : NonNullable<T[K]> extends (infer U extends string)[]
          ? EnumOrValue<U>[] | Extract<T[K], undefined>
          : T[K];
    }
  : never;

export type AuthOptions = {
  appId: string;
  loginRedirectUri?: string;
  bazaarUri: string;
};

export type APIOptions = {
  bazaarUri: string;
  context?: import("@bzr/bazaar-types").ContextOptions;
};

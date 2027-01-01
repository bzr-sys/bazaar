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
   */
  loginRedirectUri: string;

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
  onLoginError?: (bzr: BazaarApp, message: string) => Promise<void>;

  /**
   * Provide a callback to handle API connections. Will be called after login and any subsequent re-connection.
   */
  onApiConnect?: (bzr: BazaarApp) => Promise<void>;

  /**
   * Provide a callback for when the server refuses the user: unauthorized, or expired token.
   * Network and server failures don't count: the connection keeps trying, and restores subscriptions once it's back.
   * Without one, a refused user is logged out, unless their profile is incomplete.
   */
  onApiConnectError?: (bzr: BazaarApp, message: string) => Promise<void>;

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

  /**
   * What the app grants in each DB it's used in. Applied with
   * `permissions.apply` once per DB and session, before the DB's first call:
   * the user's own after login, another's on its context's first call (a
   * context may have its own: `createContext({ ownerId, rules })`). Where the
   * user may not grant, nothing changes and the calls go on.
   */
  rules?: import("@bzr/bazaar-types").Rules;
};

export type AuthOptions = {
  appId: string;
  loginRedirectUri: string;
  bazaarUri: string;
};

export type APIOptions = {
  bazaarUri: string;
  context?: import("@bzr/bazaar-types").ContextOptions;
  /** Applied to this API's DB before its first call */
  rules?: import("@bzr/bazaar-types").Rules;
};

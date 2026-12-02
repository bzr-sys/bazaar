import { BazaarApp } from "../index.js";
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
   */
  onApiConnectError?: (bzr: BazaarApp, message: string) => Promise<void>;
};

export type AuthOptions = {
  appId: string;
  loginRedirectUri: string;
  bazaarUri: string;
};

export type APIOptions = {
  bazaarUri: string;
  context?: import("@bzr/bazaar-types").ContextOptions;
};

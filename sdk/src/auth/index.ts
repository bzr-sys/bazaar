import {
  OAuth2Client,
  OAuth2HttpError,
  OAuth2Token,
  generateCodeVerifier,
} from "@badgateway/oauth2-client";

import type { AuthOptions } from "../types/index.js";
import { LoginType } from "../types/index.js";
import {
  BazaarError,
  ErrorTypes,
  generateRandomString,
  popupWindow,
} from "../utils/index.js";
import { inBrowser, storage } from "../utils/browser.js";
import {
  tokenKeyName,
  namespacePrefix,
  apiUriKeyName,
} from "../constants/index.js";

/**
 * Runs installed on the device (a PWA). There a pop-up opens in the browser,
 * apart from the app, and can't hand the login back.
 */
function installedAsApp(): boolean {
  return (
    window.matchMedia?.("(display-mode: standalone)").matches === true ||
    (navigator as Navigator & { standalone?: boolean }).standalone === true
  );
}

/** How long logging out waits for what runs before it */
const logOutTimeoutMs = 2_000;

/**
 * The class that deals with login and authentication
 */
export class Auth {
  /**
   * Local storage key names
   */
  private pkceStateKeyName: string = `${namespacePrefix}pkce_state`;
  private pkceCodeVerifierKeyName: string = `${namespacePrefix}pkce_code_verifier`;

  private oAuthClient: OAuth2Client;

  private appId: string;

  /** The Bazaar server the app is set up with */
  private bazaarUri: string;

  /** The OAuth2 redirect URI the app set, if any */
  private redirectUriOption?: string;

  // End constructor vars

  /**
   * A reference to the window object of the login pop-up window.
   */
  private popupWindow: Window | null = null;

  private popupWindowName = "bazaar-login-window";

  /**
   * A reference to the previous URL of the login pop-up window.
   * Used to avoid creating duplicate windows and for focusing an existing window.
   */
  private popupPreviousUrl?: string;

  /**
   * A reference to a {@link popupMessageListener} so it can be reliably cleaned up
   */
  private boundPopupMessageListener: (event: MessageEvent) => void;

  /**
   * Set from {@link login} context so errors from {@link popupMessageListener} can propagate.
   */
  private popupResolve?: () => void;

  /**
   * Set from {@link login} context so errors from {@link popupMessageListener} can propagate.
   */
  private popupReject?: (error: Error) => void;

  /**
   * Watches for the user closing the pop-up without logging in.
   */
  private popupCloseTimer?: ReturnType<typeof setInterval>;

  /**
   * A callback function an app can specify to run when a user has successfully logged in.
   *
   * e.g. Set state, redirect, etc.
   */
  onLogin: () => Promise<void>;

  /**
   * A callback function an app can run a login error occurs.
   *
   * e.g. Authorization code is invalid
   */
  onLoginError: (message: string, error: BazaarError) => Promise<void>;

  /** Runs when a login starts completing, before the code is exchanged */
  onLoginStart?: () => void;

  /** Runs on logout, before the page reloads; nothing to wait for: undefined */
  onLogOut?: () => Promise<void> | undefined;

  /** Whether logging out reloads the page */
  reloadOnLogOut = true;

  /** Runs once logged out, instead of the reload */
  onLoggedOut?: () => void;

  constructor(
    options: AuthOptions,
    onLogin: () => Promise<void>,
    onLoginError: (message: string, error: BazaarError) => Promise<void>,
  ) {
    this.onLogin = onLogin;

    this.onLoginError = onLoginError;

    // Cache the bound event listener for consistent reference and reliable removal later
    this.boundPopupMessageListener = (event: MessageEvent) => {
      void this.popupMessageListener(event);
    };

    this.appId = options.appId;
    this.bazaarUri = options.bazaarUri;
    this.oAuthClient = this.clientFor(options.bazaarUri);

    this.redirectUriOption = options.loginRedirectUri;

    // Rendering on a server: no page to log in on
    if (inBrowser()) void this.checkLoginQueryParams();
  }

  /**
   * The OAuth2 redirect URI: the app's, else the page's origin. Required to
   * get a token.
   */
  private get loginRedirectUri(): string {
    return this.redirectUriOption ?? location.origin;
  }

  /**
   * The app's origin, e.g. https://example-app.com. Messages from the login
   * pop-up must come from it.
   */
  private get baseUrl(): string {
    return new URL(this.loginRedirectUri).origin;
  }

  /** Reports a login error to the app */
  private async loginFailed(message: string, type = ErrorTypes.Unspecified) {
    await this.onLoginError(message, new BazaarError(type, message));
  }

  /** `hint`: the login page's `uri`, passed on to the token endpoint as is */
  private clientFor(server: string, hint?: string | null): OAuth2Client {
    const query = hint != null ? `?uri=${encodeURIComponent(hint)}` : "";
    return new OAuth2Client({
      server,
      clientId: this.appId,
      tokenEndpoint: `/api/v1/oauth2/token${query}`,
      authorizationEndpoint: "/oauth2",
    });
  }

  /**
   * Generates a URI to log in a user to Bazaar and authorize an app.
   * Uses the Authorization Code Flow for single page apps with PKCE code verification.
   * Requests an authorization code.
   */
  async loginUri(): Promise<string> {
    // if logging in, do not overwrite existing PKCE local storage values.
    if (Auth.hasLoginQueryParams()) {
      return "";
    }

    // Create and store a random "state" value
    const state = generateRandomString();
    storage.set(this.pkceStateKeyName, state);

    // Create and store a new PKCE code_verifier (the plaintext random secret)
    // The OAuth client handles the code challenge
    const codeVerifier = await generateCodeVerifier();
    storage.set(this.pkceCodeVerifierKeyName, codeVerifier);

    return this.oAuthClient.authorizationCode.getAuthorizeUri({
      redirectUri: this.loginRedirectUri,
      state,
      codeVerifier,
    });
  }

  /**
   * Opens a pop-up window to perform OAuth login.
   * Will fallback to redirect login if pop-up fails to open, if `options.type` is not `popup` (meaning an app has explicitly opted out of falling back to redirect login)
   * Without `options.type`, an app installed on the device (a PWA) logs in by redirect.
   *
   * Settles when the login finished or the user closed the pop-up: check {@link isLoggedIn}.
   */
  async login(options?: { type?: LoginType }): Promise<void> {
    if (!inBrowser()) {
      throw new BazaarError(
        ErrorTypes.BadRequest,
        "Login needs a browser: call it from a page, not while rendering on a server",
      );
    }
    // Remove any existing event listeners
    window.removeEventListener("message", this.boundPopupMessageListener);
    this.stopWatchingPopup();

    /**
     * Stop a log in request early when it cannot succeed to avoid a potentially frustrating DX.
     * The same check happens later in the log in process in {@link popupMessageListener} for security.
     */
    if (window.origin !== this.baseUrl) {
      await this.loginFailed(
        `Login failed: Request origin (${window.origin}) doesn't match configured loginRedirectUri origin (${this.baseUrl})`,
        ErrorTypes.BadRequest,
      );
      return;
    }

    const loginType =
      options?.type ??
      (installedAsApp() ? LoginType.REDIRECT : LoginType.POPUP_FALLBACK);

    const loginUri = await this.loginUri();

    // Do redirect login
    if (loginType === LoginType.REDIRECT) {
      window.location.href = loginUri;
      return;
    }

    // Do pop-up login

    /**
     * Add event listener in the opening window for messages sent from the pop-up
     */
    window.addEventListener("message", this.boundPopupMessageListener);

    /**
     * Return promise to allow errors to propagate up to this {@link login} method.
     * Otherwise, cannot catch errors that occur when a pop-up message is received.
     */
    return new Promise((resolve, reject) => {
      this.popupResolve = resolve;
      this.popupReject = reject;

      if (!this.popupWindow || this.popupWindow.closed) {
        // If the pointer to the window object in memory does not exist or if such
        // pointer exists but the window was closed
        this.popupWindow = popupWindow(loginUri, this.popupWindowName, window);
      } else if (this.popupPreviousUrl !== loginUri) {
        // If the resource to load is different, then we load it in the already opened secondary
        // window and then we bring such window back on top/in front of its parent window.
        this.popupWindow = popupWindow(loginUri, this.popupWindowName, window);
        this.popupWindow?.focus();
      } else {
        // Else the window reference must exist and the window is not closed; therefore,
        // we can bring it back on top of any other window with the focus() method.
        // There would be no need to re-create the window or to reload the referenced resource.
        this.popupWindow.focus();
      }

      // Pop-up possibly blocked
      if (!this.popupWindow) {
        if (loginType === LoginType.POPUP) {
          // App explicitly does not want to fallback to redirect
          reject(new Error("Pop-up failed to open"));
          return;
        } else {
          // Do fallback to redirect login
          window.location.href = loginUri;
          return resolve();
        }
      }

      this.popupPreviousUrl = loginUri;

      this.popupCloseTimer = setInterval(() => {
        if (this.popupWindow?.closed !== true) return;
        this.stopWatchingPopup();
        window.removeEventListener("message", this.boundPopupMessageListener);
        resolve();
      }, 500);
    });
  }

  private stopWatchingPopup() {
    clearInterval(this.popupCloseTimer);
    this.popupCloseTimer = undefined;
  }

  /**
   * A "message" event listener for the login pop-up window.
   * Handles messages sent from the login pop-up window to its opener window.
   * Set to {@link boundPopupMessageListener} in the constructor
   */
  private async popupMessageListener(event: MessageEvent) {
    // Possibly not a Window
    // Note: checking `event.source instanceof Window` is unreliable for some reason.
    if (!event.source || !("name" in event.source)) return;

    // Only handle events from the pop-up
    // e.g. The React Developer Tools Chrome extension constantly sends message events. Do not try handle those.
    if ("name" in event.source && event.source.name !== this.popupWindowName)
      return;

    // The pop-up answered and closes now, while the login finishes here
    this.stopWatchingPopup();

    try {
      // Make sure to check origin and source to mitigate XSS attacks

      // Do we trust the sender of this message? (might be
      // different from what we originally opened, for example).
      if (event.origin !== this.baseUrl) {
        await this.loginFailed(
          `Login failed: Request origin doesn't match configured loginRedirectUri origin`,
          ErrorTypes.BadRequest,
        );
        return;
      }

      // If we trust the sender and the source is our pop-up
      if (event.source === this.popupWindow) {
        await this.completeLogin(event.data);
      }

      window.removeEventListener("message", this.boundPopupMessageListener);
      if (this.popupResolve) this.popupResolve();
    } catch (error) {
      window.removeEventListener("message", this.boundPopupMessageListener);
      if (this.popupReject)
        this.popupReject(
          error instanceof Error ? error : new Error(String(error)),
        );
    }
  }

  /**
   * Continues the login flow after redirected back from the OAuth server, handling pop-up or redirect login types.
   *
   * Must be called at the {@link loginRedirectUri} URI.
   *
   * @returns string to indicate login type
   */
  private async checkLoginQueryParams(): Promise<
    LoginType.POPUP | LoginType.REDIRECT | undefined
  > {
    // Only attempt to complete login if actually logging in.
    if (!Auth.hasLoginQueryParams()) return;

    /**
     * If completing redirect login
     */
    if (window.opener == null) {
      const params = location.search;
      // The code is used up: the address bar, history and bookmarks don't keep it
      const url = new URL(location.href);
      for (const name of ["code", "state", "uri"])
        url.searchParams.delete(name);
      history.replaceState(history.state, "", url.href);
      await this.completeLogin(params);
      return LoginType.REDIRECT;
    }

    /**
     * If completing pop-up login
     */

    /**
     * Send message to parent/opener window with login query params.
     * Specify `baseUrl` targetOrigin for security.
     * Handled by {@link popupMessageListener}
     */
    window.opener.postMessage(location.search, this.baseUrl);

    // Close the pop-up, and return focus to the parent window where the `postMessage` we just sent above is received.
    window.close();

    // Send message in case window fails to close,
    // e.g. On Brave iOS the tab does not seem to close,
    // so at least an app has some way of gracefully handling this case.
    return LoginType.POPUP;
  }

  /**
   * Completes a login request
   *
   * Takes an authorization code and exchanges it for an access token.
   *
   * Expects `code` and `state` query params to be present in the URL. Or else an `error` query
   * param if something went wrong.
   *
   * Stores the access token in local storage.
   *
   * Performs after login actions.
   */
  private async completeLogin(loginQueryParams: string): Promise<void> {
    this.onLoginStart?.();
    const state = storage.get(this.pkceStateKeyName);
    const codeVerifier = storage.get(this.pkceCodeVerifierKeyName);

    const uri = `${this.loginRedirectUri}${loginQueryParams}`;

    // The code is exchanged at the app's server, the login page's `uri`
    // passed on: the server knows what it means
    const hint = new URLSearchParams(loginQueryParams).get("uri");
    const client =
      hint === null ? this.oAuthClient : this.clientFor(this.bazaarUri, hint);

    let oAuth2Token: OAuth2Token;
    let apiUri = this.bazaarUri;

    try {
      const { code } = client.authorizationCode.validateResponse(uri, {
        state: state ?? undefined,
      });
      const response = await client.request("tokenEndpoint", {
        grant_type: "authorization_code",
        code,
        /**
         * The redirect URI is not actually used for any redirects, but MUST be the
         * same as what you passed earlier to "authorizationCode"
         */
        redirect_uri: this.loginRedirectUri,
        code_verifier: codeVerifier ?? undefined,
      });
      oAuth2Token = await client.tokenResponseToOAuth2Token(
        Promise.resolve(response),
      );
      // The API to use from now on, when the server names one
      const named = (response as { api_uri?: unknown }).api_uri;
      if (typeof named === "string" && named !== "") apiUri = named;
    } catch (error) {
      await this.loginFailed(loginErrorMessage(error), loginErrorType(error));
      return;
    }

    const token = oAuth2Token.accessToken;

    // getTokenFromCodeRedirect() can return a successful response with empty values
    // if the get token response body does not contain the properties it expects
    // e.g. the response body contains `accessToken` instead of `access_token`.
    if (token === undefined || token === "") {
      await this.loginFailed("No token");
      return;
    }

    // Store token in local storage
    storage.set(tokenKeyName, token);

    // Clean these up since we don't need them anymore
    storage.remove(this.pkceStateKeyName);
    storage.remove(this.pkceCodeVerifierKeyName);

    // Data and later calls go to the API the server named
    storage.set(apiUriKeyName, apiUri);

    /**
     * Do after login actions
     */
    await this.onLogin();
  }

  /**
   * Check if the user is logged in.
   * i.e. if an access token and its server are in local storage. A token
   * stored without its server, by an SDK before 1.10.0, needs a new login.
   */
  isLoggedIn(): boolean {
    return (
      storage.get(tokenKeyName) !== null && storage.get(apiUriKeyName) !== null
    );
  }

  /**
   * Checks if a redirect to complete a login request has been performed.
   *
   * Also used in {@link loginUri} to make sure PKCE local storage values are not overwritten,
   * which would otherwise accidentally invalidate a login request.
   */
  static hasLoginQueryParams(): boolean {
    if (!inBrowser()) return false;
    const params = new URLSearchParams(location.search);

    // These query params will be present when redirected
    // back from the OAuth server
    return params.get("code") !== null && params.get("state") !== null;
  }

  /**
   * Logs out a user: drops the token, runs {@link onLogOut}, then reloads the
   * page or, without {@link reloadOnLogOut}, runs {@link onLoggedOut}.
   */
  logOut(): void {
    if (storage.get(tokenKeyName) !== null) {
      storage.remove(tokenKeyName);
      storage.remove(apiUriKeyName);
      const done = () => {
        if (this.reloadOnLogOut) location.reload();
        else this.onLoggedOut?.();
      };
      const before = this.onLogOut?.();
      if (before === undefined) {
        done();
        return;
      }
      const timeout = new Promise((r) => setTimeout(r, logOutTimeoutMs));
      void Promise.race([before.catch(() => {}), timeout]).then(done);
    }
  }
}

/** The error type the token endpoint answered with, e.g. `ProfileIncomplete` */
function loginErrorType(error: unknown): ErrorTypes {
  if (error instanceof OAuth2HttpError) {
    const body = error.parsedBody as { error?: { type?: unknown } } | undefined;
    if (typeof body?.error?.type === "number") return body.error.type;
  }
  return ErrorTypes.Unspecified;
}

/**
 * The token endpoint replies `{ error: { message } }`, which the OAuth2 client
 * would print as "[object Object]".
 */
function loginErrorMessage(error: unknown): string {
  if (error instanceof OAuth2HttpError) {
    const body = error.parsedBody as
      { error?: { message?: unknown } } | undefined;
    if (typeof body?.error?.message === "string") return body.error.message;
  }
  return error instanceof Error ? error.message : String(error);
}

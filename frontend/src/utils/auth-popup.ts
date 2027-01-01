import { authReturnToNavigate } from "@/utils/auth-return";
import { getLogoutUrl } from "@/utils/token";

export const AUTH_POPUP_STORAGE_KEY = "authPopup";
/** Nonce whose hash is the AuthKit `state` of the login this tab started */
export const AUTH_NONCE_STORAGE_KEY = "authNonce";
/** The peer server a login went to, when it went to one (peer/login.ts) */
export const AUTH_PEER_STORAGE_KEY = "authPeer";
export const AUTH_POPUP_MESSAGE = "bazaar-auth-complete";

/**
 * True when this page is inside a frame. AuthKit's frame-ancestors policy
 * rejects that, so sign-in has to leave the frame.
 */
export function isEmbeddedFrame(): boolean {
  try {
    return window.top == null || window.top !== window.self;
  } catch {
    return true;
  }
}

/**
 * Same-origin page that starts AuthKit in a top-level window.
 * Opening AuthKit directly would skip the sessionStorage flag the
 * callback uses to hand the token back to the framed page.
 */
export function authPopupUrl(returnTo: string, origin: string): string {
  const url = new URL("/login", origin);
  let redirectedFrom = "/";
  try {
    const target = new URL(returnTo);
    redirectedFrom = `${target.pathname}${target.search}${target.hash}`;
  } catch {
    if (returnTo.startsWith("/") && !returnTo.startsWith("//")) {
      redirectedFrom = returnTo;
    }
  }
  url.searchParams.set("redirectedFrom", redirectedFrom);
  url.searchParams.set("authPopup", "1");
  return url.href;
}

export function authPopupFeatures(): string {
  const width = 500;
  const height = 700;
  const y = Math.max(0, window.outerHeight / 2 + window.screenY - height / 2);
  const x = Math.max(0, window.outerWidth / 2 + window.screenX - width / 2);
  return `popup=yes,width=${width},height=${height},left=${Math.round(x)},top=${Math.round(y)}`;
}

export function notifyAuthPopupOpener(token: string): void {
  const opener = window.opener as Window | null;
  if (!opener || opener.closed) return;
  // The API to talk to goes along: a framed opener can't read it
  const apiUrl = localStorage.getItem("apiUrl") ?? undefined;
  const logoutUrl = getLogoutUrl() ?? undefined;
  opener.postMessage(
    { type: AUTH_POPUP_MESSAGE, token, apiUrl, logoutUrl },
    window.location.origin,
  );
}

/**
 * Finish a login once the user has a handle and name. An AuthKit popup hands
 * the token to the framed page that opened it and closes. Otherwise the
 * stored OAuth, link, or management page is resumed. False means "go to the
 * dashboard".
 */
export function resumeAfterLogin(token: string): boolean {
  const authPopup = sessionStorage.getItem(AUTH_POPUP_STORAGE_KEY) === "1";
  sessionStorage.removeItem(AUTH_POPUP_STORAGE_KEY);
  // A stored login URL is not followed.
  const returnTo = sessionStorage.getItem("authReturnTo");
  sessionStorage.removeItem("authReturnTo");
  const target = authReturnToNavigate(returnTo, window.location.origin);
  if (authPopup) {
    notifyAuthPopupOpener(token);
    window.close();
    if (target !== null) window.location.href = target;
    return true;
  }
  if (target !== null) {
    window.location.href = target;
    return true;
  }
  return false;
}

export function isAuthCompleteMessage(data: unknown): data is {
  type: typeof AUTH_POPUP_MESSAGE;
  token: string;
  apiUrl?: string;
  logoutUrl?: string;
} {
  if (data == null || typeof data !== "object") return false;
  if (!("type" in data) || data.type !== AUTH_POPUP_MESSAGE) return false;
  if (!("token" in data) || typeof data.token !== "string") return false;
  if ("apiUrl" in data && data.apiUrl != null) {
    if (typeof data.apiUrl !== "string") return false;
  }
  if ("logoutUrl" in data && data.logoutUrl != null) {
    if (typeof data.logoutUrl !== "string") return false;
  }
  return data.token !== "";
}

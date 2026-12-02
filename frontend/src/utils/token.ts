/**
 * The dashboard login token, the one place that touches its storage (lint
 * bans `localStorage` "token" elsewhere). Reads are snapshots, not reactive:
 * a login or logout in another tab shows after a reload.
 */
const TOKEN_KEY = "token";
/** Ends the login's identity provider session, from the login answer */
const LOGOUT_URL_KEY = "logoutUrl";

export function getToken(): string | null {
  return localStorage.getItem(TOKEN_KEY);
}

export function isLoggedIn(): boolean {
  return getToken() !== null;
}

export function setToken(token: string): void {
  localStorage.setItem(TOKEN_KEY, token);
}

export function getLogoutUrl(): string | null {
  return localStorage.getItem(LOGOUT_URL_KEY);
}

export function setLogoutUrl(url: string): void {
  localStorage.setItem(LOGOUT_URL_KEY, url);
}

export function clearToken(): void {
  localStorage.removeItem(TOKEN_KEY);
  localStorage.removeItem(LOGOUT_URL_KEY);
}

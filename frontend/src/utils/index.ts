// Utils to be used anywhere

import { clearToken, getLogoutUrl, isLoggedIn } from "@/utils/token";

/**
 * Drops the token, then ends the identity provider's session where the
 * login answer said: else the next login is the same user, unasked.
 */
export function logoutUtil(): void {
  if (isLoggedIn()) {
    console.log("log out");
    const logoutUrl = getLogoutUrl();
    clearToken();
    localStorage.removeItem("apiUrl");

    if (logoutUrl !== null && isHttpUrl(logoutUrl)) {
      location.href = logoutUrl;
      return;
    }
    // a `beforeEach` global navigation guard in the router handles redirection
    location.reload();
  }
}

/**
 * Absolute http(s) URL for an app's registered url/hostname.
 * A value with no scheme is prefixed with https://. Empty, relative, and
 * non-http values return null so a link cannot fall back to the current page.
 */
export function externalAppUrl(raw: string | null | undefined): string | null {
  const trimmed = raw?.trim() ?? "";
  if (!trimmed) return null;

  const withScheme = /^https?:\/\//i.test(trimmed)
    ? trimmed
    : `https://${trimmed.replace(/^\/+/, "")}`;

  try {
    const parsed = new URL(withScheme);
    if (parsed.protocol !== "http:" && parsed.protocol !== "https:") {
      return null;
    }
    if (
      !parsed.hostname ||
      (parsed.hostname !== "localhost" && !parsed.hostname.includes("."))
    ) {
      return null;
    }
    return parsed.href;
  } catch {
    return null;
  }
}

/** Whether the browser would load this URL over http(s), not run or embed it */
export function isHttpUrl(url: string): boolean {
  try {
    const { protocol } = new URL(url);
    return protocol === "http:" || protocol === "https:";
  } catch {
    return false;
  }
}

export function bytesToString(bytes: number): string {
  if (bytes > 0 && bytes < 1024 * 1024) {
    return "" + Math.max(1, Math.round(bytes / 1024)) + " KB";
  }
  let n = bytes / 1024 / 1024;
  let unit = "MB";
  if (n >= 1024) {
    n = n / 1024;
    unit = "GB";
  }
  n = Math.round(n * 10) / 10;
  return "" + n + " " + unit;
}

/** Locale date (and time) for ISO strings and epoch seconds/milliseconds. */
export function formatDate(
  value: string | number | Date | null | undefined,
  withTime = false,
): string {
  if (value === null || value === undefined || value === "") return "";
  const date =
    typeof value === "number"
      ? new Date(value < 1e12 ? value * 1000 : value)
      : new Date(value);
  if (isNaN(date.getTime())) return String(value);
  return date.toLocaleString(undefined, {
    dateStyle: "medium",
    ...(withTime ? { timeStyle: "short" } : {}),
  });
}

/** Hostname of a URL for compact display; the input if it doesn't parse. */
export function hostOf(url: string): string {
  try {
    return new URL(url).host;
  } catch {
    return url;
  }
}

/** Amount in the currency's smallest unit (e.g. cents) */
export function formatMoney(amount: number, currency: string): string {
  try {
    return new Intl.NumberFormat(undefined, {
      style: "currency",
      currency: currency.toUpperCase(),
    }).format(amount / 100);
  } catch {
    return `${(amount / 100).toFixed(2)} ${currency.toUpperCase()}`;
  }
}

/** Has the browser save this file */
export function saveFile(data: Blob, filename: string): void {
  const a = document.createElement("a");
  a.download = filename;
  a.href = URL.createObjectURL(data);
  a.dispatchEvent(
    new MouseEvent("click", {
      bubbles: true,
      cancelable: false,
      view: window,
    }),
  );
  // The link was never added to the page, only its URL needs freeing
  setTimeout(() => URL.revokeObjectURL(a.href), 1000);
}

const LOGIN_PATH = "/login";
const CALLBACK_PATH = "/auth/callback";

/**
 * App-relative path that is safe to navigate to after login.
 * Rejects other origins, protocol-relative URLs, and the login/callback pages.
 */
export function postLoginPath(candidate: string | null | undefined): string {
  if (candidate == null || candidate === "") return "/";

  let path = candidate;
  if (candidate.startsWith("http://") || candidate.startsWith("https://")) {
    try {
      const url = new URL(candidate);
      path = `${url.pathname}${url.search}${url.hash}`;
    } catch {
      return "/";
    }
  }

  if (
    !path.startsWith("/") ||
    path.startsWith("//") ||
    path.startsWith("/\\")
  ) {
    return "/";
  }

  let url: URL;
  try {
    url = new URL(path, "https://bazaar.local");
  } catch {
    return "/";
  }
  if (url.origin !== "https://bazaar.local") return "/";
  if (url.pathname === LOGIN_PATH || url.pathname === CALLBACK_PATH) return "/";
  return `${url.pathname}${url.search}${url.hash}`;
}

/**
 * URL to store before leaving for WorkOS.
 * The login page itself is not a return target — that sent people back to
 * the login form after a successful callback.
 */
export function authReturnToStore(currentHref: string): string {
  const current = new URL(currentHref);
  if (current.pathname === LOGIN_PATH || current.pathname === CALLBACK_PATH) {
    const next = postLoginPath(current.searchParams.get("redirectedFrom"));
    return new URL(next, current.origin).href;
  }
  return current.href;
}

/**
 * Where to send the browser after the WorkOS callback.
 * Null means "go to the dashboard".
 */
export function authReturnToNavigate(
  stored: string | null,
  origin: string,
): string | null {
  if (stored == null || stored === "") return null;

  let url: URL;
  try {
    url = new URL(stored);
  } catch {
    return null;
  }
  if (url.origin !== origin) return null;
  if (url.pathname === LOGIN_PATH) {
    const next = postLoginPath(url.searchParams.get("redirectedFrom"));
    return new URL(next, origin).href;
  }
  if (url.pathname === CALLBACK_PATH) return null;
  return url.href;
}

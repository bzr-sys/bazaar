/**
 * Send a selection from a management window back to the app that opened it.
 * A popup's host is `window.opener`. An iframe's host is `window.parent`.
 */
export function postToModalHost(message: string): void {
  const host =
    window.opener ?? (window.parent !== window ? window.parent : null);
  if (host == null) {
    throw new Error("No host window");
  }
  host.postMessage(message, "*");
}

/** True when an app opened this window, so it can close itself */
export function hasModalHost(): boolean {
  return window.opener != null;
}

/** Close the popup. The SDK notices and calls the app's `onClose`. */
export function closeModal(): void {
  window.close();
}

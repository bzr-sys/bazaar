/**
 * Whether the SDK runs in a browser, not on a server rendering the page (SSR),
 * where there is no window, storage or location
 */
export function inBrowser(): boolean {
  return typeof window !== "undefined" && typeof document !== "undefined";
}

/** `localStorage`, empty and unwritten outside a browser */
export const storage = {
  get(key: string): string | null {
    return inBrowser() ? localStorage.getItem(key) : null;
  },
  set(key: string, value: string): void {
    if (inBrowser()) localStorage.setItem(key, value);
  },
  remove(key: string): void {
    if (inBrowser()) localStorage.removeItem(key);
  },
};

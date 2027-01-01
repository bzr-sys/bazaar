import type { User } from "../types/index.js";
import { deepEqual } from "../utils/index.js";
import { storage } from "../utils/browser.js";
import { namespacePrefix, tokenKeyName } from "../constants/index.js";

/**
 * - `loggedOut`: no user.
 * - `loggingIn`: a login is completing, or the user's token is there but who
 *   they are isn't known yet.
 * - `loggedIn`: the user is known: {@link AuthState.user}.
 */
export type AuthStatus = "loggedOut" | "loggingIn" | "loggedIn";

/** What {@link AuthState.onChange} listeners get */
export type AuthSnapshot = {
  status: AuthStatus;
  /** Set exactly when `status` is `loggedIn` */
  user: User | null;
};

/** Sets the state: for the SDK itself */
type Setter = (status: AuthStatus, user?: User | null) => void;

/**
 * Whether the user is logged in, and who they are: `bzr.auth`.
 *
 * Synchronous: after a page reload a logged in user is there from the start,
 * and after `await bzr.login()` too. Logging out, or the server refusing the
 * user, changes it to `loggedOut`.
 */
export class AuthState {
  private state: AuthSnapshot;
  private listeners = new Set<(state: AuthSnapshot) => void>();

  /** Apps get this from `BazaarApp`. @hidden */
  constructor(initial: AuthSnapshot, control: (set: Setter) => void) {
    this.state = initial;
    control((status, user = null) => {
      const next = { status, user: status === "loggedIn" ? user : null };
      if (
        next.status === this.state.status &&
        deepEqual(next.user, this.state.user)
      ) {
        return;
      }
      this.state = next;
      for (const listener of [...this.listeners]) {
        try {
          listener(next);
        } catch (e) {
          console.error("Auth listener failed:", e);
        }
      }
    });
  }

  get status(): AuthStatus {
    return this.state.status;
  }

  /** The logged in user; null unless `status` is `loggedIn` */
  get user(): User | null {
    return this.state.user;
  }

  /**
   * Calls `listener` on every change of status or user.
   * @returns A function that stops it
   */
  onChange(listener: (state: AuthSnapshot) => void): () => void {
    this.listeners.add(listener);
    return () => {
      this.listeners.delete(listener);
    };
  }
}

const userKeyName = `${namespacePrefix}user`;

/** The end of a token: tells whose a stored user is without storing it twice */
const tokenTail = (token: string) => token.slice(-12);

/** The user stored for the current token, if any */
export function storedUser(): User | null {
  const token = storage.get(tokenKeyName);
  const raw = storage.get(userKeyName);
  if (token === null || raw === null) return null;
  try {
    const stored = JSON.parse(raw) as { of?: string; user?: User };
    return stored.of === tokenTail(token) && stored.user != null
      ? stored.user
      : null;
  } catch {
    return null;
  }
}

export function storeUser(user: User | null): void {
  const token = storage.get(tokenKeyName);
  if (user === null || token === null) {
    storage.remove(userKeyName);
    return;
  }
  storage.set(userKeyName, JSON.stringify({ of: tokenTail(token), user }));
}

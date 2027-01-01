import type { Contact, SubscribeListener, User } from "../types/index.js";
import type { API } from "./raw.js";
import {
  BazaarError,
  ErrorTypes,
  isUserDoesNotExistError,
} from "../utils/index.js";

/** Most users one call fetches */
const usersPerCall = 100;

/**
 * The class that encapsulates the social API
 */
export class SocialAPI {
  private api: API;
  private me: () => User | null;

  /** Users fetched by ID this session, as the first answer showed them */
  private users = new Map<string, Promise<User>>();
  /** The users of {@link users} that arrived */
  private known = new Map<string, User>();

  /** Apps get this from `BazaarApp`. @hidden */
  constructor(api: API, me: () => User | null = () => null) {
    this.api = api;
    this.me = me;
  }

  /** Drops the users fetched: the user logged out. @hidden */
  forget(): void {
    this.users.clear();
    this.known.clear();
  }

  /** Keeps a user being fetched; a failure isn't kept */
  private keep(id: string, user: Promise<User>): void {
    this.users.set(id, user);
    user.then(
      (u) => {
        if (this.users.get(id) === user) this.known.set(id, u);
      },
      () => {
        if (this.users.get(id) === user) this.users.delete(id);
      },
    );
  }

  /**
   * The user with this ID, if {@link getUser} or {@link getUsers} got them
   * this session, or it's the logged in user; else null. Synchronous, no call.
   */
  peekUser(userId: string): User | null {
    const me = this.me();
    if (me?.id === userId) return me;
    return this.known.get(userId) ?? null;
  }

  /**
   * Opens social management in a popup (`window.open`).
   * Iframe and dialog modals are disabled.
   * @param options - `onSelect` gets the ID of the user the user picks.
   * @param onClose - Called when the popup closes.
   * @returns `false` when the browser blocked the popup: `onClose` won't be
   * called, so tell the user to allow popups or try again from a click.
   */
  openPopup(
    options?: { onSelect?: (userId: string) => void },
    onClose?: (() => void) | null,
  ): boolean;
  /** @deprecated Use `openPopup({ onSelect }, onClose)`. */
  openPopup(
    withId: ((userId: string) => void) | null,
    onClose?: (() => void) | null,
  ): boolean;
  openPopup(
    options:
      | { onSelect?: (userId: string) => void }
      | ((userId: string) => void)
      | null = {},
    onClose: (() => void) | null = null,
  ) {
    const { onSelect } =
      typeof options === "function" ? { onSelect: options } : (options ?? {});
    const path = onSelect ? "/m/social?hasOnMessage" : "/m/social";
    return this.api.openPopup(path, onSelect, onClose ?? undefined);
  }

  /**
   * @deprecated Use {@link openPopup}. This opens a browser popup
   * (`window.open`); iframe and dialog modals are disabled.
   */
  openModal(
    withId: ((userId: string) => void) | null = null,
    onClose: (() => void) | null = null,
  ) {
    return this.openPopup(withId, onClose);
  }

  /**
   * Gets the user info for a given ID or handle.
   *
   * By ID, each user is fetched once per session (until logout): a name
   * changed meanwhile, or an email shown since connecting, shows after a
   * reload. The logged in user is `bzr.auth.user`.
   * @param query - The ID or handle of the user, defaults to logged in user's ID.
   */
  async getUser(query: { userId?: string; handle?: string } = {}) {
    const { userId, handle } = query;
    const me = this.me();
    const given = (v?: string) => v != null && v !== "";
    const id = given(userId) ? userId : given(handle) ? undefined : me?.id;
    if (id === undefined) {
      // A handle may pass to someone else: asked each time
      const res = await this.api.usersGet(query);
      return res.data;
    }
    if (id === me?.id) return me;
    let user = this.users.get(id);
    if (user === undefined) {
      user = this.api.usersGet({ userId: id }).then((res) => res.data);
      this.keep(id, user);
    }
    return user;
  }

  /**
   * Gets users by ID, in the order given. Unknown IDs are left out. Like
   * {@link getUser}, each user is fetched once per session, up to 100 in one
   * call.
   */
  async getUsers(userIds: string[]): Promise<User[]> {
    const me = this.me();
    const missing = [
      ...new Set(userIds.filter((id) => id !== me?.id && !this.users.has(id))),
    ];
    for (let i = 0; i < missing.length; i += usersPerCall) {
      const ids = missing.slice(i, i + usersPerCall);
      const found = this.api
        .usersGetMany(ids)
        .then((res) => new Map(res.data.map((u) => [u.id, u])));
      for (const id of ids) {
        const user = found.then((users) => {
          const u = users.get(id);
          if (u === undefined) {
            throw new BazaarError(
              ErrorTypes.UserDoesNotExist,
              `Requested user ID does not exist.`,
            );
          }
          return u;
        });
        this.keep(id, user);
      }
    }
    const users = await Promise.all(
      userIds.map((id) =>
        id === me?.id
          ? me
          : this.users.get(id)!.catch((e: unknown) => {
              if (isUserDoesNotExistError(e)) return null;
              throw e;
            }),
      ),
    );
    return users.filter((u): u is User => u !== null);
  }

  /**
   * Contacts
   */
  public contacts = {
    /**
     * Lists contacts
     * @returns a list of contacts
     */
    list: async () => {
      const res = await this.api.contactsList();
      return res.data;
    },

    /**
     * Subscribes to contacts
     * @returns an unsubscribe function
     */
    subscribe: async (listener: SubscribeListener<Contact>) => {
      return this.api.contactsSubscribe(listener);
    },
  };
}

import type { Contact, SubscribeListener } from "../types/index.js";
import type { API } from "./raw.js";

/**
 * The class that encapsulates the social API
 * @internal
 */
export class SocialAPI {
  private api: API;

  /** Apps get this from `BazaarApp`. @hidden */
  constructor(api: API) {
    this.api = api;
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
   * @param query - The ID or handle of the user, defaults to logged in user's ID.
   */
  async getUser(query: { userId?: string; handle?: string } = {}) {
    const res = await this.api.usersGet(query);
    return res.data;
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

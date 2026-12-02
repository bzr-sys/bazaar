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
   */
  openPopup(
    withId: ((userId: string) => void) | null = null,
    onClose: (() => void) | null = null,
  ) {
    if (withId && typeof withId === "function") {
      this.api.openPopup(
        "/m/social?hasOnMessage",
        withId,
        onClose ?? undefined,
      );
      return;
    }
    this.api.openPopup("/m/social", undefined, onClose ?? undefined);
  }

  /**
   * @deprecated Use {@link openPopup}. This opens a browser popup
   * (`window.open`); iframe and dialog modals are disabled.
   */
  openModal(
    withId: ((userId: string) => void) | null = null,
    onClose: (() => void) | null = null,
  ) {
    this.openPopup(withId, onClose);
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

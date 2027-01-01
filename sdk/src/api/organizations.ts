import type { API } from "./raw.js";
import type { Org, SubscribeListener } from "../types/index.js";

/**
 * The class that encapsulates the organizations API
 * @internal
 */
export class OrganizationsAPI {
  private api: API;

  /** Apps get this from `BazaarApp`. @hidden */
  constructor(api: API) {
    this.api = api;
  }

  /**
   * Opens org management in a popup (`window.open`).
   * Iframe and dialog modals are disabled.
   * @param options - `orgId` opens that org instead of the list; `onSelect`
   * gets the ID of the team the user picks.
   * @param onClose - Called when the popup closes.
   * @returns `false` when the browser blocked the popup: `onClose` won't be
   * called, so tell the user to allow popups or try again from a click.
   */
  openPopup(
    options?: { orgId?: string; onSelect?: (teamId: string) => void },
    onClose?: (() => void) | null,
  ): boolean;
  /** @deprecated Use `openPopup({ onSelect }, onClose)`. */
  openPopup(
    withId: ((teamId: string) => void) | null,
    onClose?: (() => void) | null,
  ): boolean;
  openPopup(
    options:
      | { orgId?: string; onSelect?: (teamId: string) => void }
      | ((teamId: string) => void)
      | null = {},
    onClose: (() => void) | null = null,
  ) {
    const { orgId, onSelect } =
      typeof options === "function" ? { onSelect: options } : (options ?? {});
    const query = [];
    if (onSelect) query.push("hasOnMessage");
    if (orgId !== undefined) query.push(`orgId=${encodeURIComponent(orgId)}`);
    const path = query.length ? `/m/org?${query.join("&")}` : "/m/org";
    return this.api.openPopup(path, onSelect, onClose ?? undefined);
  }

  /**
   * @deprecated Use {@link openPopup}. This opens a browser popup
   * (`window.open`); iframe and dialog modals are disabled.
   */
  openModal(
    withId: ((teamId: string) => void) | null = null,
    onClose: (() => void) | null = null,
  ) {
    return this.openPopup(withId, onClose);
  }

  /**
   * Lists organizations
   * @returns a list of teams user is part of
   */
  async list() {
    const res = await this.api.organizationsList();
    return res.data;
  }

  /**
   * Subscribes to the user's orgs, as {@link list} gives them: `onAdd` when
   * they join one, `onDelete` when they leave it (or it's deleted),
   * `onChange` when it or their place in it changes. `onInitial` for each
   * org they're in now.
   * @returns an unsubscribe function
   */
  async subscribe(listener: SubscribeListener<Org>) {
    return this.api.organizationsSubscribe(listener);
  }

  /**
   * Gets the organization info for a given ID or handle. Its admins are only
   * shown to admins.
   * @param query - The ID or handle of the organization, requires one of the two.
   */
  async get(query: { orgId?: string; handle?: string } = {}) {
    const res = await this.api.organizationsGet(query);
    return res.data;
  }

  /**
   * Teams
   */
  public teams = {
    /**
     * Lists teams
     * @returns a list of teams user is part of
     */
    list: async (query: { type?: "user" | "org" } = {}) => {
      const res = await this.api.teamsList(query);
      return res.data;
    },
  };
}

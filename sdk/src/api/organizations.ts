import type { API } from "./raw.js";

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
   * @param options - `orgId` opens that org directly, instead of the list.
   */
  openPopup(
    withId: ((teamId: string) => void) | null = null,
    onClose: (() => void) | null = null,
    options: { orgId?: string } = {},
  ) {
    const onMessage = typeof withId === "function" ? withId : undefined;
    const query = [];
    if (onMessage) query.push("hasOnMessage");
    if (options.orgId !== undefined)
      query.push(`orgId=${encodeURIComponent(options.orgId)}`);
    const path = query.length ? `/m/org?${query.join("&")}` : "/m/org";
    this.api.openPopup(path, onMessage, onClose ?? undefined);
  }

  /**
   * @deprecated Use {@link openPopup}. This opens a browser popup
   * (`window.open`); iframe and dialog modals are disabled.
   */
  openModal(
    withId: ((teamId: string) => void) | null = null,
    onClose: (() => void) | null = null,
  ) {
    this.openPopup(withId, onClose);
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

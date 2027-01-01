import { linkPath, bazaarUri } from "../constants/index.js";
import {
  type BasicLink,
  type GrantedPermission,
  type Link,
  type NewPermission,
  type PermissionTemplate,
  type SharingNotification,
  type SubscribeListener,
  type Loose,
  NewPermissionGroup,
  GrantedPermissionsQuery,
  LinksQuery,
  PermissionsQuery,
} from "../types/index.js";
import { API } from "./raw.js";

/**
 * The class that encapsulates the permissions API
 */
export class PermissionsAPI {
  private api: API;
  private linkUri: string;

  /** Apps get this from `BazaarApp`. @hidden */
  constructor(api: API, uri: string) {
    this.api = api;
    this.linkUri = (uri || bazaarUri) + linkPath;
  }

  /**
   * Creates permission for a collection query and a user.
   * @param {NewPermission} permission "Specifies the permission to be created"
   * @param {SharingNotification} notification "Notifies the user, or the members of the team or org. Without it, nobody is notified"
   */
  async create(
    permission: Loose<NewPermission>,
    notification?: SharingNotification,
  ) {
    return this.api.permissionsCreate(
      permission as NewPermission,
      notification,
    );
  }

  /**
   * Lists permissions.
   * @param query - If no optional params are set, all permissions for the user are returned.
   * @returns All permissions are returned if no options are passed.
   */
  async list(query: Loose<PermissionsQuery> = {}) {
    const res = await this.api.permissionsList(query as PermissionsQuery);
    return res.data;
  }

  /**
   * Deletes permission with a given ID
   * @param permissionId - ID of the permission to delete
   */
  async delete(permissionId: string) {
    return this.api.permissionsDelete(permissionId);
  }

  /**
   * Links
   */
  public links = {
    /**
     * Creates a link
     * @param options - `description`: what the owner sees in their list,
     * `limit`: how many people can use it, default 1.
     */
    create: (async (
      permission: Loose<PermissionTemplate>,
      options: string | { description?: string; limit?: number } = {},
      limit?: number,
    ): Promise<Link> => {
      const opts =
        typeof options === "string" ? { description: options, limit } : options;
      const { data: basicLink } = await this.api.linksCreate(
        permission as PermissionTemplate,
        opts.description ?? "",
        opts.limit ?? 1,
      );
      return { url: this.linkUri + basicLink.id, ...basicLink };
    }) as {
      (
        permission: Loose<PermissionTemplate>,
        options?: { description?: string; limit?: number },
      ): Promise<Link>;
      /** @deprecated Use `create(permission, { description, limit })`. */
      (
        permission: Loose<PermissionTemplate>,
        description?: string,
        limit?: number,
      ): Promise<Link>;
    },

    /**
     * Lists links
     */
    list: async (query: Loose<LinksQuery> = {}): Promise<Link[]> => {
      const { data: basicLinks } = await this.api.linksList(
        query as LinksQuery,
      );
      const links: Link[] = [];
      for (const l of basicLinks) {
        links.push({ url: this.linkUri + l.id, ...l });
      }
      return links;
    },

    /**
     * Subscribes to links changes
     * @returns an unsubscribe function
     */
    subscribe: async (
      query: Loose<LinksQuery> = {},
      listener: SubscribeListener<Link>,
    ) => {
      const newListener: SubscribeListener<BasicLink> = {};
      if (listener.onInitial) {
        newListener.onInitial = (doc: BasicLink) => {
          return listener.onInitial?.({ ...doc, url: this.linkUri + doc.id });
        };
      }
      if (listener.onAdd) {
        newListener.onAdd = (doc: BasicLink) => {
          return listener.onAdd?.({ ...doc, url: this.linkUri + doc.id });
        };
      }
      if (listener.onDelete) {
        newListener.onDelete = (doc: BasicLink) => {
          return listener.onDelete?.({ ...doc, url: this.linkUri + doc.id });
        };
      }
      if (listener.onChange) {
        newListener.onChange = (oldDoc: BasicLink, newDoc: BasicLink) => {
          return listener.onChange?.(
            { ...oldDoc, url: this.linkUri + oldDoc.id },
            { ...newDoc, url: this.linkUri + newDoc.id },
          );
        };
      }
      return this.api.linksSubscribe(query as LinksQuery, newListener);
    },

    /**
     * Deletes a link
     */
    delete: async (linkId: string) => {
      return this.api.linksDelete(linkId);
    },
  };

  /**
   * Granted Permissions
   */
  public granted = {
    list: async (query: Loose<GrantedPermissionsQuery> = {}) => {
      const res = await this.api.grantedPermissionsList(
        query as GrantedPermissionsQuery,
      );
      return res.data;
    },

    subscribe: async (
      query: Loose<GrantedPermissionsQuery> = {},
      listener: SubscribeListener<GrantedPermission>,
    ) => {
      return this.api.grantedPermissionsSubscribe(
        query as GrantedPermissionsQuery,
        listener,
      );
    },

    delete: async (grantedPermissionId: string) => {
      return this.api.grantedPermissionsDelete(grantedPermissionId);
    },
  };

  /**
   * Groups
   */
  public groups = {
    /**
     * Get group by Id
     * @returns group for a given ID
     */
    get: async (groupId: string) => {
      const res = await this.api.groupsGet(groupId);
      return res.data;
    },
    /**
     * Lists groups
     * @returns a list of groups user is part of (in current app)
     */
    list: async () => {
      const res = await this.api.groupsList();
      return res.data;
    },

    /**
     * Creates a new group
     * Groups require at least one member.
     */
    create: async (group: NewPermissionGroup) => {
      return this.api.groupsCreate(group);
    },
    addMember: async (groupId: string, userId: string) => {
      return this.api.groupsAddMember(groupId, userId);
    },
    removeMember: async (groupId: string, userId: string) => {
      return this.api.groupsRemoveMember(groupId, userId);
    },

    delete: async (groupId: string) => {
      return this.api.groupsDelete(groupId);
    },
  };
}

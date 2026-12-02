import type {
  AnyDoc,
  APIOptions,
  CollectionOptions,
  ContextOptions,
  Doc,
} from "../types/index.js";
import { CollectionAPI } from "./collection.js";
import { CollectionsAPI } from "./collections.js";
import { FilesAPI } from "./files.js";
import { PermissionsAPI } from "./permissions.js";
import { Connection } from "./connection.js";
import { API } from "./raw.js";

/**
 * The primary class of the Bazaar JS SDK to help you more easily build web apps with Bazaar.
 */
export class BazaarContext {
  private api: API;

  /**
   * Access to the collections API
   */
  collections: CollectionsAPI;

  /**
   * Access to the permissions API
   */
  permissions: PermissionsAPI;

  /**
   * Access to the files/blob storage API
   * @beta
   */
  files: FilesAPI;

  private ownerId?: string;
  private closed = false;

  /** Apps get this from `BazaarApp`. @hidden */
  constructor(
    options: APIOptions,
    connection: Connection,
    findOwner?: () => Promise<Connection>,
  ) {
    this.api = new API(options, connection, findOwner);
    this.ownerId = options.context?.ownerId;
    if (this.ownerId !== undefined) connection.retainOwner(this.ownerId);
    this.collections = new CollectionsAPI(this.api);
    this.permissions = new PermissionsAPI(this.api, options.bazaarUri);
    this.files = new FilesAPI(this.api);
  }

  /** Follows the owner's data to another server */
  private get connection(): Connection {
    return this.api.connection;
  }

  /**
   * Ends this context's subscriptions and lets the server close the owner's DB.
   * Use it when done with a context that doesn't last as long as the page.
   */
  async close(): Promise<void> {
    if (this.closed) return;
    this.closed = true;
    await this.api.closeSubscriptions();
    if (this.ownerId !== undefined) this.connection.releaseOwner(this.ownerId);
  }

  /**
   * Ask this context's server to set the context up.
   * @internal
   */
  async setUp(options: ContextOptions): Promise<void> {
    await this.api.createContext(options);
  }

  /**
   * Gets a collection interface (API access to the specified collection)
   * @param collectionName - The name of the collection to create the interface for.
   * @param collectionOptions - An optional object for specifying an onCreate hook. The onCreate hook sets up a collection when it is created (e.g., to set up permissions)
   */
  collection<T extends Doc = AnyDoc>(
    collectionName: string,
    collectionOptions?: CollectionOptions,
  ): CollectionAPI<T> {
    return new CollectionAPI<T>(this.api, collectionName, collectionOptions);
  }
}

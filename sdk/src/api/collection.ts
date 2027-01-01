import { API } from "./raw.js";
import type {
  SubscribeListener,
  CollectionOptions,
  FilterObject,
  OrderBy,
  Loose,
  Doc,
  AnyDoc,
  DeepPartial,
} from "../types/index.js";
import { ErrorTypes, BazaarError } from "../utils/index.js";

/**
 * The class that encapsulates a collection: reads, writes and subscriptions on its docs
 */
export class CollectionAPI<T extends Doc = AnyDoc> {
  private api: API;
  private collectionName: string;
  private collectionOptions: CollectionOptions;

  /** Apps get this from `BazaarApp`. @hidden */
  constructor(
    api: API,
    collectionName: string,
    collectionOptions: CollectionOptions = {},
  ) {
    this.api = api;
    this.collectionName = collectionName;
    this.collectionOptions = collectionOptions;
  }

  async getOne(docId: string) {
    return this.withCollection(async () => {
      const res = await this.api.collectionGetOne<T>(
        this.collectionName,
        docId,
      );
      return res.data;
    });
  }

  async getAll(
    filter: FilterObject = {},
    options: {
      startOffset?: number;
      endOffset?: number;
      orderBy?: Loose<OrderBy>;
    } = {},
  ) {
    return this.withCollection(async () => {
      const res = await this.api.collectionGetAll<T>(this.collectionName, {
        ...options,
        orderBy: options.orderBy as OrderBy | undefined,
        filter,
      });
      return res.data;
    });
  }

  async getPage(
    pageNumber: number,
    pageSize: number,
    filter: FilterObject = {},
    options: {
      orderBy?: Loose<OrderBy>;
    } = {},
  ) {
    const startOffset = pageNumber * pageSize;
    const endOffset = (pageNumber + 1) * pageSize;
    return this.getAll(filter, { startOffset, endOffset, ...options });
  }

  /**
   * @returns An unsubscribe function
   */
  async subscribeOne(docId: string, listener: SubscribeListener<T>) {
    return this.withCollection(() =>
      this.api.collectionSubscribeOne<T>(this.collectionName, docId, listener),
    );
  }

  /**
   * @returns An unsubscribe function
   */
  async subscribeAll(filter: FilterObject, listener: SubscribeListener<T>) {
    return this.withCollection(() =>
      this.api.collectionSubscribeAll<T>(
        this.collectionName,
        { filter },
        listener,
      ),
    );
  }

  /**
   * @returns The doc ID
   */
  async insertOne(doc: Omit<T, "id"> | T) {
    return this.withCollection(async () => {
      const res = await this.api.collectionInsertOne(this.collectionName, doc);
      return res.id;
    });
  }

  async updateOne(docId: string, doc: DeepPartial<T>) {
    return this.withCollection(() =>
      this.api.collectionUpdateOne(this.collectionName, docId, doc),
    );
  }

  async replaceOne(docId: string, doc: Omit<T, "id"> | T) {
    return this.withCollection(() =>
      this.api.collectionReplaceOne(this.collectionName, docId, doc),
    );
  }

  async deleteOne(docId: string) {
    return this.withCollection(() =>
      this.api.collectionDeleteOne(this.collectionName, docId),
    );
  }

  async deleteAll(filter: FilterObject = {}) {
    return this.withCollection(() =>
      this.api.collectionDeleteAll(this.collectionName, { filter }),
    );
  }

  //
  private async withCollection<T>(
    collectionQuery: () => Promise<T>,
  ): Promise<T> {
    try {
      return await collectionQuery();
    } catch (error) {
      if (
        error instanceof BazaarError &&
        error.type == ErrorTypes.CollectionDoesNotExist
      ) {
        try {
          await this.api.collectionsCreate(this.collectionName);
          if (this.collectionOptions.onCreate) {
            await this.collectionOptions.onCreate();
          }
        } catch (createError: unknown) {
          if (!(
            error instanceof BazaarError &&
            createError instanceof BazaarError &&
            createError.type == ErrorTypes.AlreadyExists
          )) {
            throw createError;
          }
        }
        return collectionQuery();
      }
      throw error;
    }
  }
}

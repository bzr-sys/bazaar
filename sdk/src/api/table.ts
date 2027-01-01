import { API } from "./raw.js";
import type {
  SubscribeListener,
  BazaarMessage,
  FilterObject,
  OrderBy,
  Loose,
  Doc,
  AnyDoc,
  DeepPartial,
} from "../types/index.js";

/**
 * @internal
 * @hidden
 */
export class TableAPI<T extends Doc = AnyDoc> {
  private api: API;
  private tableName: string;

  constructor(api: API, tableName: string) {
    this.api = api;
    this.tableName = tableName;
  }

  async getOne(rowId: string): Promise<T | null> {
    const res = await this.api.tableGetOne<T>(this.tableName, rowId);
    return res.data;
  }

  async getAll(
    options: {
      select?: string[];
      filter?: FilterObject;
      orderBy?: Loose<OrderBy>;
      startOffset?: number;
      endOffset?: number;
      limit?: number;
    } = {},
  ): Promise<T[]> {
    const res = await this.api.tableGetAll<T>(this.tableName, {
      ...options,
      orderBy: options.orderBy as OrderBy | undefined,
    });
    return res.data;
  }

  async getPage(
    pageNumber: number,
    pageSize: number,
    options: {
      select?: string[];
      filter?: FilterObject;
      orderBy?: Loose<OrderBy>;
    } = {},
  ): Promise<T[]> {
    const startOffset = pageNumber * pageSize;
    const limit = pageSize;
    return this.getAll({ ...options, startOffset, limit });
  }

  /**
   * @returns An unsubscribe function
   */
  async subscribeOne(rowId: string, listener: SubscribeListener<T>) {
    return this.api.tableSubscribeOne<T>(this.tableName, rowId, listener);
  }

  /**
   * @returns An unsubscribe function
   */
  async subscribeAll(filter: FilterObject, listener: SubscribeListener<T>) {
    return this.api.tableSubscribeAll<T>(this.tableName, { filter }, listener);
  }

  /**
   * @returns The row ID
   */
  async insertOne(row: Omit<T, "id"> | T): Promise<string> {
    const res = await this.api.tableInsertOne(this.tableName, row);
    return res.id;
  }

  async updateOne(rowId: string, row: DeepPartial<T>): Promise<BazaarMessage> {
    return this.api.tableUpdateOne(this.tableName, rowId, row);
  }

  async replaceOne(
    rowId: string,
    row: Omit<T, "id"> | T,
  ): Promise<BazaarMessage> {
    return this.api.tableReplaceOne(this.tableName, rowId, row);
  }

  async deleteOne(rowId: string): Promise<BazaarMessage> {
    return this.api.tableDeleteOne(this.tableName, rowId);
  }

  async deleteAll(filter: FilterObject = {}): Promise<BazaarMessage> {
    return this.api.tableDeleteAll(this.tableName, { filter });
  }
}

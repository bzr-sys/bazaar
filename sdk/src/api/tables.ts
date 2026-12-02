import type { API } from "./raw.js";
import type {
  ColumnDef,
  ColumnChanges,
  BazaarMessage,
} from "../types/index.js";

/**
 * The class that encapsulates the tables DDL API
 * @internal
 * @hidden
 */
export class TablesAPI {
  private api: API;

  constructor(api: API) {
    this.api = api;
  }

  /**
   * Creates a table with the given columns.
   */
  async create(
    tableName: string,
    columns: ColumnDef[],
  ): Promise<BazaarMessage> {
    return this.api.tablesCreate(tableName, columns);
  }

  /**
   * Drops a table.
   */
  async drop(tableName: string): Promise<BazaarMessage> {
    return this.api.tablesDrop(tableName);
  }

  /**
   * Lists all table names.
   */
  async list(): Promise<string[]> {
    const res = await this.api.tablesList();
    return res.data;
  }

  /**
   * Describes a table's schema.
   */
  async describe(tableName: string): Promise<ColumnDef[]> {
    const res = await this.api.tablesDescribe(tableName);
    return res.data;
  }

  /**
   * Adds a column to an existing table.
   */
  async addColumn(
    tableName: string,
    column: ColumnDef,
  ): Promise<BazaarMessage> {
    return this.api.tablesAddColumn(tableName, column);
  }

  /**
   * Removes a column from a table.
   */
  async removeColumn(
    tableName: string,
    columnName: string,
  ): Promise<BazaarMessage> {
    return this.api.tablesRemoveColumn(tableName, columnName);
  }

  /**
   * Renames a column in a table.
   */
  async renameColumn(
    tableName: string,
    oldName: string,
    newName: string,
  ): Promise<BazaarMessage> {
    return this.api.tablesRenameColumn(tableName, oldName, newName);
  }

  /**
   * Alters a column's type, required flag, or default.
   */
  async alterColumn(
    tableName: string,
    columnName: string,
    changes: ColumnChanges,
  ): Promise<BazaarMessage> {
    return this.api.tablesAlterColumn(tableName, columnName, changes);
  }
}

import type { DBFactory } from "./types.ts";
import { createMockCollectionDb } from "../collection/mock.ts";
import type { MockCollection } from "../collection/mock.ts";
import { createMockTableDb } from "../table/mock.ts";

/**
 * Creates a mock DBFactory with in-memory stores.
 */
export const getMockDbFactory = (): DBFactory => {
  const stores: Record<string, Record<string, MockCollection>> = {};

  return {
    openCollection: async (name) => {
      if (stores[name] == null) {
        stores[name] = {};
      }
      return createMockCollectionDb(name, stores[name]!);
    },
    openTable: async (name) => {
      return createMockTableDb(name);
    },
    drop: async (name) => {
      delete stores[name];
    },
    closeAll: async () => {
      for (const name in stores) {
        delete stores[name];
      }
    },
    exists: async (name) => name in stores,
    list: async () => Object.keys(stores),
  };
};

import { AsyncLocalStorage } from "node:async_hooks";

/**
 * The owner whose DB a permission check is for. A data node names it when
 * it asks main for a user's teams and purchases: main answers only about
 * owners placed on the node.
 */
export const askingFor = new AsyncLocalStorage<string>();

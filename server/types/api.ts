import type { LimitDetails } from "@bzr/bazaar-types";
import type { Socket } from "socket.io";

// Socket.IO socket with custom properties set by auth middleware
export interface BazaarSocket extends Socket {
  userId: string;
  appId: string;
  /** The session of its access token; a server token's: its login at the issuer */
  sessionId?: string;
  /** Connected with a server token (oauth2/signed.ts): ends at its expiry unless the app sends a new one */
  serverToken?: true;
  accessTokenExpiresAt: Date;
  /** Where the user's own data is when it isn't on this server (a data node, node/node.ts) */
  dataAt?: string;
  /** A tool's socket: its login (= sessionId), and whether it only reads (no `data:write`) */
  toolGrantId?: string;
  readOnly?: boolean;
  changefeeds: Record<string, SubscriptionCursor>;
  acquiredDBs: Set<string>;
}

// Change object from subscription cursors
export interface SubscriptionChange {
  newDoc: Record<string, unknown> | null;
  oldDoc: Record<string, unknown> | null;
}

// Subscription cursor returned by subscribeOne/subscribeAll
export interface SubscriptionCursor {
  close: () => void;
  each: (cb: (err: Error | null, change: SubscriptionChange) => void) => void;
}

// API handler callback type
export interface ApiError {
  type: number;
  message: string;
  /** Refused over a limit: which, and whose */
  limit?: LimitDetails;
}

export type ApiCallback = (response: {
  data?: unknown;
  message?: string;
  error?: ApiError;
  uri?: string;
  id?: string;
}) => void;

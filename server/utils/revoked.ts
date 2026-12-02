import type { RevokedSockets, ServerConfig } from "../types/config.ts";

/** Close a user's sockets of a revoked app or token here, then tell the deployment */
export async function closeRevoked(
  config: ServerConfig,
  revoked: RevokedSockets,
): Promise<void> {
  await config.disconnectRevoked?.(revoked);
  await config.extensions?.onRevoked?.(revoked);
}

/**
 * This server as its users' home, to the peers it logged them in at
 * (peer/provider.ts): it keeps which (`vouches`), and tells those peers
 * when a user's logins end or their name changes. Best effort: a peer
 * that doesn't answer still has its logins end with their tokens.
 */
import type { ServerConfig } from "../types/config.ts";
import type { CallArgs } from "../node/calls.ts";
import { sendCall } from "../node/calls.ts";
import { peerApi } from "./peer.ts";
import { logger } from "../logger.ts";

const log = logger.child({ module: "peer" });

/** This server just vouched for `userId` to `peer` */
export async function vouched(
  config: Pick<ServerConfig, "stores">,
  userId: string,
  peer: string,
): Promise<void> {
  const row = { id: `${userId} ${peer}`, userId, peer, vouchedAt: new Date() };
  const inserted = await config.stores.vouches.insert(row);
  const kept =
    inserted.success ||
    (inserted.error.type === "DUPLICATE_ID" &&
      (await config.stores.vouches.update(row)).success);
  if (!kept) log.warn({ userId, peer }, "Vouch not kept");
}

/** Make `call` at each peer this server vouched for `userId` to */
export async function tellPeers(
  config: Pick<ServerConfig, "stores" | "publicUrl" | "serverKey">,
  userId: string,
  call: string,
  args: CallArgs,
): Promise<void> {
  const self = config.publicUrl?.();
  if (self == null || config.serverKey == null) return;
  const key = config.serverKey;
  const vouches = await config.stores.vouches.getAll({ filter: { userId } });
  if (!vouches.success) {
    log.warn({ userId, call }, "Peers not told: vouches unreadable");
    return;
  }
  await Promise.all(
    vouches.value.map(async ({ peer }) => {
      const answer = await sendCall(key, self, peer, call, args, peerApi);
      if (!answer.success) {
        log.warn({ userId, peer, call, error: answer.error }, "Peer not told");
      }
    }),
  );
}

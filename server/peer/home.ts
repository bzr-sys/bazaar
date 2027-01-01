/**
 * This server as its users' home, to the peers it logged them in at
 * (peer/provider.ts): it keeps which (`vouches`), and tells those peers
 * when a user's logins end or their name changes. Not in the request: a
 * slow peer holds up no one. Ending logins is asked again until the peer
 * takes it (`closeWanted`, every 5 minutes).
 */
import type { ServerConfig } from "../types/config.ts";
import type { UserRecord, VouchRecord } from "../types/db-records.ts";
import { err, ok, type Result } from "../types/result.ts";
import { localStores } from "../bazaar/stores.ts";
import type { CallArgs } from "../node/calls.ts";
import { sendCall } from "../node/calls.ts";
import { callPeer, peerApi } from "./peer.ts";
import { logger } from "../logger.ts";
import { safeTry } from "../utils/safe-try.ts";

const log = logger.child({ module: "peer" });
export const RETRY_CLOSE_MS = 5 * 60 * 1000;

type HomeConfig = Pick<
  ServerConfig,
  "stores" | "publicUrl" | "serverKey" | "acceptsPeer"
>;

/** This server just vouched for `userId` to `peer` */
export async function vouched(
  config: Pick<ServerConfig, "stores">,
  userId: string,
  peer: string,
): Promise<void> {
  const inserted = await config.stores.vouches.insert({
    id: `${userId} ${peer}`,
    userId,
    peer,
  });
  if (!inserted.success && inserted.error.type !== "DUPLICATE_ID") {
    log.warn({ userId, peer }, "Vouch not kept");
  }
}

/** When this server last told a peer of a user (`vouchAt`) */
const told = new Map<string, number>();
const TELL_AGAIN_MS = 60 * 60 * 1000;

/** How a call names this server's user to a peer: as an ID token would */
export const asPeerUser = (
  user: Pick<UserRecord, "id" | "handle" | "name">,
) => ({
  sub: user.id,
  preferred_username: user.handle,
  name: user.name,
});

export const notOwnUserMessage =
  "This server vouches only for its own users: log in at your own server";

/**
 * Tell `peer` of this server's user `userId` (`users.upsert`), so it takes
 * server tokens for them, and keep the vouch. Again after an hour
 */
export async function vouchAt(
  config: HomeConfig,
  userId: string,
  peer: string,
): Promise<Result<void, { status: number; message: string }>> {
  const key = `${userId} ${peer}`;
  const at = told.get(key);
  if (at != null && Date.now() - at < TELL_AGAIN_MS) return ok(undefined);
  const user = await localStores(config.stores).users.getById(userId);
  if (!user.success) return err({ status: 500, message: user.error.message });
  if (user.value == null) {
    return err({ status: 401, message: "User does not exist" });
  }
  // Only this server's own users: a peer's has their home vouch for them
  if (user.value.home != null) {
    return err({ status: 403, message: notOwnUserMessage });
  }
  const answer = await callPeer(config, peer, "users.upsert", {
    user: asPeerUser(user.value),
  });
  if (!answer.success) {
    return err({ status: 502, message: answer.error.message });
  }
  await vouched(config, userId, peer);
  const now = Date.now();
  // Those told long enough ago are told again anyway
  if (told.size > 10_000) {
    for (const [k, t] of told) if (now - t >= TELL_AGAIN_MS) told.delete(k);
  }
  told.set(key, now);
  return ok(undefined);
}

/** Make `call` at a peer for its vouch; whether it took it */
async function tell(
  config: HomeConfig,
  vouch: VouchRecord,
  call: string,
  args: CallArgs,
): Promise<boolean> {
  const self = config.publicUrl?.();
  if (self == null || config.serverKey == null) return false;
  const answer = await sendCall(
    config.serverKey,
    self,
    vouch.peer,
    call,
    args,
    peerApi,
  );
  if (!answer.success) {
    log.warn({ userId: vouch.userId, peer: vouch.peer, call }, "Peer not told");
  }
  return answer.success;
}

/** Make `call` at each peer this server vouched for `userId` to; never throws */
export async function tellPeers(
  config: HomeConfig,
  userId: string,
  call: "sessions.close" | "users.update",
  args: CallArgs,
): Promise<void> {
  const [failed] = await safeTry(tellEach(config, userId, call, args));
  if (failed != null) log.warn({ userId, call, failed }, "Peers not told");
}

async function tellEach(
  config: HomeConfig,
  userId: string,
  call: "sessions.close" | "users.update",
  args: CallArgs,
): Promise<void> {
  if (config.acceptsPeer == null) return;
  const vouches = await config.stores.vouches.getAll({ filter: { userId } });
  if (!vouches.success) {
    log.warn({ userId, call }, "Peers not told: vouches unreadable");
    return;
  }
  await Promise.all(
    vouches.value.map(async (vouch) => {
      const told = await tell(config, vouch, call, args);
      // Ending logins is asked again until the peer takes it
      const wanted = !told;
      if (
        call === "sessions.close" &&
        wanted !== (vouch.closeWanted === true)
      ) {
        await config.stores.vouches.update({
          id: vouch.id,
          closeWanted: wanted,
        });
      }
    }),
  );
}

/** Ask again the peers that didn't take a user's logins ending; never throws */
export async function retryCloses(config: HomeConfig): Promise<void> {
  const [failed] = await safeTry(retryEach(config));
  if (failed != null) log.warn({ failed }, "Peers not asked again");
}

async function retryEach(config: HomeConfig): Promise<void> {
  const wanted = await config.stores.vouches.getAll({
    filter: { closeWanted: true },
  });
  if (!wanted.success) return;
  for (const vouch of wanted.value) {
    if (await tell(config, vouch, "sessions.close", { userId: vouch.userId })) {
      await config.stores.vouches.update({ id: vouch.id, closeWanted: false });
    }
  }
}

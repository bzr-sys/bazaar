/**
 * Peers: other core servers, each with its own users, that this one takes
 * calls and logins from. A server federates only with the peers
 * `acceptsPeer` names (env `PEERS`): none set, none. Each is trusted about
 * its own users only: a peer's user is known here by `name@host` and their
 * `home` (peer/login.ts).
 *
 * Peers call each other as nodes do (node/calls.ts): a JWT signed with the
 * caller's server key, its keys from the caller's `/.well-known/jwks.json`,
 * at `/peer/v1/<name>`. `register` comes first: it records the caller as a
 * peer, so this server answers it as an OpenID provider (peer/provider.ts).
 */
import express from "express";
import Joi from "joi";
import type { ServerConfig } from "../types/config.ts";
import { err, ok, type Result } from "../types/result.ts";
import { serverId } from "../oauth2/signed.ts";
import { rateLimitNames } from "../limits/constants.ts";
import {
  sendCall,
  takeCalls,
  type Answer,
  type CallApi,
  type CallRefusal,
} from "../node/calls.ts";
import type { UserRecord } from "../types/db-records.ts";
import { localStores } from "../bazaar/stores.ts";
import { closeRevoked } from "../utils/revoked.ts";
import { logger } from "../logger.ts";

export const peerApiPath = "/peer/v1";
export const peerApi: CallApi = {
  path: peerApiPath,
  typ: "peer-call+jwt",
  rateLimit: rateLimitNames.peerCall,
};

/** A peer's user's name here: cut at 100 characters */
export const peerName = (name: string) => name.slice(0, 100);

export const notAPeerMessage = "This server federates with no such server";

/** `PEERS`: server URLs, comma-separated; unset: none */
export function peersFromEnv(
  value: string | undefined,
): ServerConfig["acceptsPeer"] {
  const list = (value ?? "")
    .split(",")
    .map((v) => v.trim())
    .filter((v) => v !== "");
  if (list.length === 0) return undefined;
  const peers = new Set(list.map(serverId));
  return (url) => peers.has(serverId(url));
}

/** Whether `url` is a peer of this server (never itself) */
export async function isPeer(
  config: Pick<ServerConfig, "acceptsPeer" | "publicUrl">,
  url: string,
): Promise<boolean> {
  const self = config.publicUrl?.();
  if (config.acceptsPeer == null || self == null) return false;
  if (!URL.canParse(url) || serverId(url) === serverId(self)) return false;
  return (await config.acceptsPeer(serverId(url))) === true;
}

/** Whether `url` is a peer that registered here */
export async function isRegistered(
  config: Pick<ServerConfig, "acceptsPeer" | "publicUrl" | "stores">,
  url: string,
): Promise<boolean> {
  if (!(await isPeer(config, url))) return false;
  const found = await config.stores.peers.getById(serverId(url));
  return found.success && found.value != null;
}

/**
 * A server no longer a peer vouches for no one here: at start, the logins
 * of its users end (`PEERS` changes with a restart)
 */
export async function endFormerPeersLogins(config: ServerConfig) {
  const remote = await localStores(config.stores).users.getAll({
    filter: { home: { $ne: null } },
  });
  if (!remote.success) {
    logger.warn({ error: remote.error }, "Former peers' logins not ended");
    return;
  }
  for (const user of remote.value) {
    if (await isPeer(config, user.home!)) continue;
    const pushes = await config.stores.pushSubscriptions.deleteOf(user.id);
    const sessions = await config.stores.sessions.deleteOf(user.id);
    if (!pushes.success || !sessions.success) {
      logger.warn(
        { userId: user.id },
        "A former peer's user's logins not ended",
      );
    }
  }
}

/** The calls a peer takes */
export function peerCallsRouter(config: ServerConfig): express.Router {
  const router = express.Router();
  router.use(express.json({ limit: "100kb" }));
  const take = takeCalls(router, config, peerApi);

  // A peer makes itself known, with a call signed by its key
  take<Record<string, never>>(
    "register",
    Joi.object({}),
    (peer) => isPeer(config, peer),
    async (peer) => {
      const inserted = await config.stores.peers.insert({
        id: peer,
        registeredAt: new Date(),
      });
      if (!inserted.success && inserted.error.type !== "DUPLICATE_ID") {
        return { status: 500, body: { error: inserted.error.message } };
      }
      return { status: 200, body: {} };
    },
  );

  // A peer's user's logins here end: they logged out everywhere at home
  take<{ userId: string }>(
    "sessions.close",
    Joi.object({ userId: Joi.string().required() }),
    (peer) => isPeer(config, peer),
    async (peer, { userId }) => {
      const user = await theirUser(config, peer, userId);
      if (!user.success) return user.error;
      if (user.value == null) return { status: 200, body: {} };
      const { id } = user.value;
      const pushes = await config.stores.pushSubscriptions.deleteOf(id);
      const sessions = await config.stores.sessions.deleteOf(id);
      if (!pushes.success || !sessions.success) {
        return { status: 500, body: { error: "Logins not ended" } };
      }
      await closeRevoked(config, { userId: id });
      return { status: 200, body: {} };
    },
  );

  // A peer's user's name changed at home
  take<{ userId: string; name: string }>(
    "users.update",
    Joi.object({
      userId: Joi.string().required(),
      name: Joi.string().required(),
    }),
    (peer) => isPeer(config, peer),
    async (peer, { userId, name }) => {
      const user = await theirUser(config, peer, userId);
      if (!user.success) return user.error;
      if (user.value == null) return { status: 200, body: {} };
      const updated = await config.stores.users.update({
        id: user.value.id,
        name: peerName(name),
      });
      if (!updated.success) {
        return { status: 500, body: { error: updated.error.message } };
      }
      return { status: 200, body: {} };
    },
  );

  return router;
}

export const notYourUserMessage = "This user's account isn't on your server";

/**
 * The user here with this ID, a user of `peer`; null when there's none. A
 * peer speaks only for its own users
 */
async function theirUser(
  config: ServerConfig,
  peer: string,
  userId: string,
): Promise<Result<UserRecord | null, Answer>> {
  const found = await localStores(config.stores).users.getById(userId);
  if (!found.success) {
    return err({ status: 500, body: { error: found.error.message } });
  }
  if (found.value == null) return ok(null);
  if (found.value.home !== peer) {
    return err({ status: 403, body: { error: notYourUserMessage } });
  }
  return ok(found.value);
}

/** When this server last registered at each peer */
const registered = new Map<string, number>();
const REGISTER_AGAIN_MS = 60 * 60 * 1000;

/** Register this server at `peer` (asked again after an hour) */
export async function registerAt(
  config: Pick<ServerConfig, "publicUrl" | "serverKey">,
  peer: string,
): Promise<Result<void, CallRefusal>> {
  const self = config.publicUrl?.();
  if (self == null || config.serverKey == null) {
    return err({ status: 0, message: "This server has no public URL" });
  }
  const key = `${serverId(self)}\n${serverId(peer)}`;
  const at = registered.get(key);
  if (at != null && Date.now() - at < REGISTER_AGAIN_MS) return ok(undefined);
  const answer = await sendCall(
    config.serverKey,
    self,
    peer,
    "register",
    {},
    peerApi,
  );
  if (!answer.success) return answer;
  registered.set(key, Date.now());
  return ok(undefined);
}

/**
 * Peers: other core servers, each with its own users, that this one takes
 * calls and logins from. A server federates only with the peers
 * `acceptsPeer` names: by default, the active backends of the registry it
 * joined (peer/registry.ts); none without one. Each is trusted about its
 * own users only: a peer's user is known here by `name@host` and their
 * `home` (peer/login.ts).
 *
 * Peers call each other as nodes do (node/calls.ts): a JWT signed with the
 * caller's server key, its keys from the caller's `/.well-known/jwks.json`,
 * at `/peer/v1/<name>`. The registry calls there too.
 */
import express from "express";
import Joi from "joi";
import type { ServerConfig } from "../types/config.ts";
import { err, ok, type Result } from "../types/result.ts";
import { serverId } from "../oauth2/signed.ts";
import { rateLimitNames } from "../limits/constants.ts";
import { takeCalls, type Answer, type CallApi } from "../node/calls.ts";
import type { UserRecord } from "../types/db-records.ts";
import { localStores } from "../bazaar/stores.ts";
import { closeRevoked } from "../utils/revoked.ts";
import { peerRemoved, registryLink } from "./registry.ts";

export const peerApiPath = "/peer/v1";
export const peerApi: CallApi = {
  path: peerApiPath,
  typ: "peer-call+jwt",
  rateLimit: rateLimitNames.peerCall,
};

/** A peer's user's name here: cut at 100 characters */
export const peerName = (name: string) => name.slice(0, 100);

export const notAPeerMessage = "This server federates with no such server";

/** Whether `url` is a peer of this server (never itself) */
export async function isPeer(
  config: Pick<ServerConfig, "acceptsPeer" | "publicUrl">,
  url: string,
): Promise<boolean> {
  const self = config.publicUrl?.();
  if (config.acceptsPeer == null || self == null) return false;
  if (!URL.canParse(url) || serverId(url) === serverId(self)) return false;
  // A server is named by its origin: nothing else is asked of the registry
  if (new URL(url).origin !== serverId(url)) return false;
  return (await config.acceptsPeer(serverId(url))) === true;
}

/** The calls a peer (or the registry) makes here */
export function peerCallsRouter(config: ServerConfig): express.Router {
  const router = express.Router();
  router.use(express.json({ limit: "100kb" }));
  const take = takeCalls(router, config, peerApi);

  // The registry this server joined: a server left the federation
  take<{ url: string }>(
    "servers.removed",
    Joi.object({ url: Joi.string().uri().required() }),
    async (caller) => {
      const link = await registryLink(config);
      return link.success && link.value === caller;
    },
    async (_registry, { url }) => {
      await peerRemoved(config, url);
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

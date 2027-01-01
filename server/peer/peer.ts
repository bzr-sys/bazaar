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
import { serverId } from "../oauth2/signed.ts";
import { takeCalls, type CallApi } from "../node/calls.ts";
import { peerRemoved, registryLink } from "./registry.ts";

export const peerApiPath = "/peer/v1";
export const peerApi: CallApi = { path: peerApiPath, typ: "peer-call+jwt" };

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

  return router;
}

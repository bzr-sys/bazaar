/**
 * The registry: the directory of the servers that federate. A server joins
 * one with a one-time code the registry gave its operator: one of its admins
 * (`SERVER_ADMINS`) enters it in the dashboard (`POST /registry`). It keeps
 * that one link (`registry` table). Each server
 * then asks the registry whether another is an active backend before taking
 * its calls, logins and server tokens (`registryPeers`, the default
 * `acceptsPeer`). Without a link a server federates with no one.
 *
 * The registry is never in the data path: servers then call each other
 * directly (peer/peer.ts). Calls to it are signed like peers' calls, at
 * `<registry>/registry/v1/<name>`, `typ` `registry-call+jwt`:
 * - `register { code }`: this server joins; `{}`.
 * - `servers.get { url }`: `{ active, tier }` of a server, 404 when it isn't
 *   in the registry. A peer is an active `"backend"`.
 *
 * The registry tells a server when another one is removed
 * (`servers.removed`, peer/peer.ts); else it shows within `CACHE_MS`.
 */
import express from "express";
import type { ServerConfig } from "../types/config.ts";
import { authenticate } from "../middleware/auth.ts";
import { err, ok, type Result } from "../types/result.ts";
import type { DbError } from "../types/db-error.ts";
import { serverId } from "../oauth2/signed.ts";
import { sendCall, type CallApi, type CallRefusal } from "../node/calls.ts";
import { localStores } from "../bazaar/stores.ts";
import { closeRevoked } from "../utils/revoked.ts";
import { logger } from "../logger.ts";

export const registryApi: CallApi = {
  path: "/registry/v1",
  typ: "registry-call+jwt",
};

/** How long the registry's answer about a server is kept */
export const CACHE_MS = 5 * 60 * 1000;

export const notARegistryMessage = "Not a registry: give its https URL";

/** The registry this server joined, or null */
export async function registryLink(
  config: Pick<ServerConfig, "stores">,
): Promise<Result<string | null, DbError>> {
  const links = await config.stores.registry.getAll();
  if (!links.success) return links;
  return ok(links.value[0]?.id ?? null);
}

/**
 * Join `registry` with its one-time `code`; the link replaces any earlier
 * one once the registry took the code
 */
export async function joinRegistry(
  config: Pick<ServerConfig, "stores" | "publicUrl" | "serverKey">,
  registry: string,
  code: string,
): Promise<Result<string, CallRefusal>> {
  const self = config.publicUrl?.();
  if (self == null || config.serverKey == null) {
    return err({ status: 400, message: "This server has no public URL" });
  }
  if (!URL.canParse(registry)) {
    return err({ status: 400, message: notARegistryMessage });
  }
  const url = serverId(registry);
  const { protocol, hostname } = new URL(url);
  const local = hostname === "localhost" || hostname === "127.0.0.1";
  if (protocol !== "https:" && !(protocol === "http:" && local)) {
    return err({ status: 400, message: notARegistryMessage });
  }
  const joined = await sendCall(
    config.serverKey,
    self,
    url,
    "register",
    { code },
    registryApi,
  );
  if (!joined.success) {
    return err({
      status: joined.error.status === 0 ? 502 : joined.error.status,
      message: joined.error.message,
    });
  }
  const earlier = await config.stores.registry.getAll();
  if (!earlier.success) return err({ status: 500, message: "Not linked" });
  for (const link of earlier.value) {
    if (link.id !== url) await config.stores.registry.delete(link.id);
  }
  if (!earlier.value.some((link) => link.id === url)) {
    const inserted = await config.stores.registry.insert({
      id: url,
      joinedAt: new Date(),
    });
    if (!inserted.success) return err({ status: 500, message: "Not linked" });
  }
  answers.clear();
  return ok(url);
}

interface Known {
  accepted: boolean;
  at: number;
}
/** The registry's answers, by `<this server>\n<server>` */
const answers = new Map<string, Known>();

const cacheKey = (self: string, url: string) =>
  `${serverId(self)}\n${serverId(url)}`;

/**
 * `acceptsPeer` from the registry: an active backend there. Answers are
 * kept `CACHE_MS`; while the registry is unreachable, the last one
 */
export function registryPeers(
  config: Pick<ServerConfig, "stores" | "publicUrl" | "serverKey">,
): (url: string) => Promise<boolean> {
  const accepts = async (url: string) => {
    const self = config.publicUrl?.();
    if (self == null || config.serverKey == null) return false;
    const key = cacheKey(self, url);
    const known = answers.get(key);
    if (known != null && Date.now() - known.at < CACHE_MS) {
      return known.accepted;
    }
    const link = await registryLink(config);
    if (!link.success || link.value == null) return false;
    const asked = await sendCall<{ active?: unknown; tier?: unknown }>(
      config.serverKey,
      self,
      link.value,
      "servers.get",
      { url: serverId(url) },
      registryApi,
    );
    if (!asked.success && asked.error.status !== 404) {
      logger.warn({ url, error: asked.error }, "Registry not reachable");
      return known?.accepted ?? false;
    }
    const accepted =
      asked.success &&
      asked.value.active === true &&
      asked.value.tier === "backend";
    answers.set(key, { accepted, at: Date.now() });
    return accepted;
  };
  viaRegistry.add(accepts);
  return accepts;
}

/** The `acceptsPeer` that `registryPeers` made */
const viaRegistry = new WeakSet<(url: string) => Promise<boolean>>();

/**
 * Whether this server federates: it joined a registry, or `acceptsPeer`
 * comes from elsewhere
 */
export async function federates(
  config: Pick<ServerConfig, "acceptsPeer" | "stores">,
): Promise<boolean> {
  const accepts = config.acceptsPeer;
  if (accepts == null) return false;
  if (!viaRegistry.has(accepts as (url: string) => Promise<boolean>)) {
    return true;
  }
  const link = await registryLink(config);
  return link.success && link.value != null;
}

/**
 * A server left the federation: its calls and server tokens are refused at
 * once, and its users' logins here end (dashboard, app and tool sessions,
 * push subscriptions)
 */
export async function peerRemoved(
  config: ServerConfig,
  url: string,
): Promise<void> {
  const self = config.publicUrl?.();
  if (self != null) {
    answers.set(cacheKey(self, url), { accepted: false, at: Date.now() });
  }
  await endLoginsOf(config, serverId(url));
}

/** The logins here of `home`'s users end */
async function endLoginsOf(config: ServerConfig, home: string): Promise<void> {
  const users = await localStores(config.stores).users.getAll({
    filter: { home },
  });
  if (!users.success) {
    logger.warn({ home, error: users.error }, "Its users' logins not ended");
    return;
  }
  for (const user of users.value) {
    const pushes = await config.stores.pushSubscriptions.deleteOf(user.id);
    const sessions = await config.stores.sessions.deleteOf(user.id);
    if (!pushes.success || !sessions.success) {
      logger.warn(
        { userId: user.id },
        "A former peer's user's logins not ended",
      );
      continue;
    }
    await closeRevoked(config, { userId: user.id });
  }
}

/**
 * The logins of users whose home is no longer a peer end: at start, and
 * every `CACHE_MS` (when the registry's answer is asked again)
 */
export async function endFormerPeersLogins(
  config: ServerConfig,
): Promise<void> {
  const remote = await localStores(config.stores).users.getAll({
    filter: { home: { $ne: null } },
  });
  if (!remote.success) {
    logger.warn({ error: remote.error }, "Former peers' logins not ended");
    return;
  }
  const homes = new Set(remote.value.map((user) => user.home!));
  for (const home of homes) {
    const self = config.publicUrl?.();
    const accepted =
      self != null &&
      serverId(home) !== serverId(self) &&
      config.acceptsPeer != null &&
      (await config.acceptsPeer(home)) === true;
    if (!accepted) await endLoginsOf(config, home);
  }
}

export const notServerAdminMessage =
  "Only this server's admins (SERVER_ADMINS) manage its registry";

/** Whether the user is one of this server's admins (`serverAdmins`) */
async function isServerAdmin(
  config: Pick<ServerConfig, "stores" | "serverAdmins">,
  user: string,
): Promise<boolean> {
  if (config.serverAdmins == null || config.serverAdmins.length === 0) {
    return false;
  }
  const found = await localStores(config.stores).users.getById(user);
  const email = found.success ? found.value?.email : undefined;
  return email != null && config.serverAdmins.includes(email.toLowerCase());
}

/**
 * `/registry`, for this server's admins: GET the registry it joined, POST
 * `{ registry, code }` to join one
 */
export function registryRouter(config: ServerConfig): express.Router {
  const router = express.Router();
  // Dashboard logins only
  router.use(authenticate(config));
  router.use(async (req, res, next) => {
    if (!(await isServerAdmin(config, req.user!))) {
      res.status(403).json({ message: notServerAdminMessage });
      return;
    }
    next();
  });
  router.get("/", async (_req, res) => {
    const link = await registryLink(config);
    if (!link.success) {
      res.status(500).json({ message: link.error.message });
      return;
    }
    res.json({ registry: link.value });
  });
  router.post("/", async (req, res) => {
    const { registry, code } = (req.body ?? {}) as Record<string, unknown>;
    if (typeof registry !== "string" || typeof code !== "string") {
      res.status(400).json({ message: "Send { registry, code }" });
      return;
    }
    const joined = await joinRegistry(config, registry, code.trim());
    if (!joined.success) {
      res.status(joined.error.status).json({ message: joined.error.message });
      return;
    }
    res.json({ registry: joined.value });
  });
  return router;
}

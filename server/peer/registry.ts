/**
 * The registry: the directory of the servers that federate, and of their
 * users. Whoever runs a server joins it to one with a one-time code the
 * registry gave them (`node register.ts <registry URL> <code>`); it keeps
 * that one link (`registry` table). Each server then asks the registry
 * whether another is an active backend before taking its calls and its
 * users' logins (`registryPeers`, the default `acceptsPeer`), and lists its
 * users there, so other servers find their home (`registryClient`, the
 * default `registry`). Without a link a server federates with no one.
 *
 * The registry is never in the data path: servers then call each other
 * directly (peer/peer.ts). Calls to it are signed like peers' calls, at
 * `<registry>/registry/v1/<name>`, `typ` `registry-call+jwt`:
 * - `register { code }`: this server joins; `{}`.
 * - `servers.get { url }`: `{ url, active, tier }` of a server, 404 when it
 *   isn't in the registry. A peer is an active `"backend"`.
 * - `users.put { users: [{ id, handle, emailHash? }] }`: this server's
 *   users (`handle` as `name@<this server's host>`, `emailHash` the
 *   `emailKey` of their email), at most `PAGE` a call: all once it joined,
 *   then each who signs up. `{ refused?: [id] }`.
 * - `users.find { handle } | { emailHash }`: a user of any server:
 *   `{ id, handle, home }`, 404 when none (409 when several have the email).
 *
 * The registry tells a server when another one is removed
 * (`servers.removed`, peer/peer.ts); else it shows within `CACHE_MS`.
 */
import type { ListedUser, Registry, ServerConfig } from "../types/config.ts";
import type { UserRecord } from "../types/db-records.ts";
import { emailKey } from "../utils/email-key.ts";
import { err, ok, type Result } from "../types/result.ts";
import type { DbError } from "../types/db-error.ts";
import { serverId } from "../oauth2/signed.ts";
import { sendCall, type CallApi, type CallRefusal } from "../node/calls.ts";
import { localStores } from "../bazaar/stores.ts";
import { closeRevoked } from "../utils/revoked.ts";
import { logger } from "../logger.ts";
import { safeTry } from "../utils/safe-try.ts";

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
/** Answers kept at most: anyone may name a server to ask of */
const MAX_ANSWERS = 1000;

const cacheKey = (self: string, url: string) =>
  `${serverId(self)}\n${serverId(url)}`;

/** Whether `url` is an active backend: undefined when no one can say */
type Ask = (url: string) => Promise<boolean | undefined>;

/**
 * `acceptsPeer` from the registry: an active backend there. Answers are
 * kept `CACHE_MS`; while the registry is unreachable, the last one
 */
export function registryPeers(
  config: Pick<ServerConfig, "stores" | "publicUrl" | "serverKey">,
): (url: string) => Promise<boolean> {
  const ask: Ask = async (url) => {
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
      return known?.accepted;
    }
    const accepted =
      asked.success &&
      asked.value.active === true &&
      asked.value.tier === "backend";
    if (answers.size >= MAX_ANSWERS) answers.clear();
    answers.set(key, { accepted, at: Date.now() });
    return accepted;
  };
  const accepts = async (url: string) => (await ask(url)) === true;
  viaRegistry.set(accepts, ask);
  return accepts;
}

/** The `acceptsPeer` that `registryPeers` made, and how it asks */
const viaRegistry = new WeakMap<(url: string) => Promise<boolean>, Ask>();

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
 * A server left the federation: its calls and its users' logins are refused
 * at once, and its users' logins here end (dashboard, app and tool sessions,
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
  if (!(await federates(config))) return;
  const remote = await localStores(config.stores).users.getAll({
    filter: { home: { $ne: null } },
  });
  if (!remote.success) {
    logger.warn({ error: remote.error }, "Former peers' logins not ended");
    return;
  }
  const homes = new Set(remote.value.map((user) => user.home!));
  const self = config.publicUrl?.();
  const accepts = config.acceptsPeer!;
  // The registry's own answer: none while it can't say (unreachable)
  const ask =
    viaRegistry.get(accepts as (url: string) => Promise<boolean>) ??
    (async (url: string) => (await accepts(url)) === true);
  for (const home of homes) {
    const accepted =
      self != null && serverId(home) !== serverId(self)
        ? await ask(home)
        : false;
    if (accepted === false) await endLoginsOf(config, home);
  }
}

/** Users a `users.put` call takes at most */
export const PAGE = 500;

/** This server's user as the registry lists them */
export function listing(
  self: string,
  user: Pick<UserRecord, "id" | "handle" | "email">,
): { id: string; handle: string; emailHash?: string } {
  return {
    id: user.id,
    handle: `${user.handle}@${new URL(self).host}`,
    ...(user.email != null && { emailHash: emailKey(user.email) }),
  };
}

/**
 * The registry this server joined, by signed calls (the default
 * `registry`): nothing without a link
 */
export function registryClient(
  config: Pick<ServerConfig, "stores" | "publicUrl" | "serverKey">,
): Registry {
  /** Make `call` at the registry: its answer, null when there's none */
  const ask = async <T>(call: string, args: Record<string, unknown>) => {
    const self = config.publicUrl?.();
    if (self == null || config.serverKey == null) return null;
    const link = await registryLink(config);
    if (!link.success || link.value == null) return null;
    return sendCall<T>(
      config.serverKey,
      self,
      link.value,
      call,
      args,
      registryApi,
    );
  };
  return {
    async findUser(by) {
      const found = await ask<ListedUser>("users.find", by);
      if (found == null || found.success) return found?.value ?? null;
      if (found.error.status !== 404) {
        logger.warn({ error: found.error }, "Registry not asked");
      }
      return null;
    },
    async putUsers(users) {
      const self = config.publicUrl?.();
      if (self == null) return;
      for (let i = 0; i < users.length; i += PAGE) {
        const page = users.slice(i, i + PAGE).map((u) => listing(self, u));
        const put = await ask<{ refused?: unknown }>("users.put", {
          users: page,
        });
        if (put != null && !put.success) {
          logger.warn({ error: put.error }, "Users not listed");
        } else if (put != null && Array.isArray(put.value.refused)) {
          logger.warn({ refused: put.value.refused }, "Users not listed");
        }
      }
    },
  };
}

/** List users who signed up here (handle set) at the registry; never throws */
export async function listUsers(
  config: Pick<ServerConfig, "registry">,
  users: Pick<UserRecord, "id" | "handle" | "email" | "home">[],
): Promise<void> {
  const own = users.filter((u) => u.home == null && u.handle != null);
  if (config.registry == null || own.length === 0) return;
  const [failed] = await safeTry(config.registry.putUsers(own));
  if (failed != null) logger.warn({ failed }, "Users not listed");
}

/**
 * Join `registry` with its one-time `code`, then list all this server's
 * users there (`node register.ts`)
 */
export async function register(
  config: Pick<ServerConfig, "stores" | "publicUrl" | "serverKey">,
  registry: string,
  code: string,
): Promise<Result<string, CallRefusal>> {
  const joined = await joinRegistry(config, registry, code);
  if (!joined.success) return joined;
  const users = await localStores(config.stores).users.getAll();
  if (!users.success) {
    return err({ status: 500, message: "Joined; users not listed" });
  }
  await listUsers({ registry: registryClient(config) }, users.value);
  return joined;
}

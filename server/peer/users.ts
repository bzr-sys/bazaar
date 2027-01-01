/**
 * A peer's users here, as the peer names them: on a login (peer/login.ts),
 * before it sends their server tokens (`users.upsert`), and in each call it
 * makes for one of them (`from`). A peer speaks only for its own users.
 */
import Joi from "joi";
import type { ServerConfig } from "../types/config.ts";
import type { UserRecord } from "../types/db-records.ts";
import { err, ok, type Result } from "../types/result.ts";
import type { Answer } from "../node/calls.ts";
import { serverId } from "../oauth2/signed.ts";
import { localStores } from "../bazaar/stores.ts";
import { isPeer, type TakeCall } from "./peer.ts";
import { peerAccount, peerUserOf } from "./login.ts";

export const notAUserMessage = "Not a user by this server's rules";

/** A peer's user in a call: their ID, handle there and name */
export const peerUserSchema = Joi.object({
  sub: Joi.string().required(),
  preferred_username: Joi.string().required(),
  name: Joi.string().required(),
});

/** `peer`'s user as it names them: their account here, made or updated */
export async function theirAccount(
  config: ServerConfig,
  peer: string,
  named: { sub?: unknown; preferred_username?: unknown; name?: unknown },
): Promise<Result<UserRecord, Answer>> {
  const user = peerUserOf(peer, named);
  if (user == null) {
    return err({ status: 400, body: { error: notAUserMessage } });
  }
  const account = await peerAccount(config, user);
  return account.success
    ? account
    : err({
        status: account.error.status,
        body: { error: account.error.message },
      });
}

/**
 * A peer's user by `name@host`, never seen here: the registry says who they
 * are and where; their account here is made, named by their handle until
 * their home names them. Null when the registry lists none (or a home that
 * isn't a peer)
 */
export async function findPeerUser(
  config: ServerConfig,
  query: string,
): Promise<Result<UserRecord | null, { status: number; message: string }>> {
  const handle = query.trim().toLowerCase();
  if (!handle.includes("@")) return ok(null);
  const listed = await config.registry?.findUser({ handle });
  if (
    listed == null ||
    typeof listed.home !== "string" ||
    typeof listed.id !== "string" ||
    typeof listed.handle !== "string" ||
    !(await isPeer(config, listed.home))
  ) {
    return ok(null);
  }
  const home = serverId(listed.home);
  // Listed as `name@<home's host>`
  const name = listed.handle.slice(0, listed.handle.lastIndexOf("@"));
  const user = peerUserOf(home, {
    sub: listed.id,
    preferred_username: name,
    name,
  });
  // Who was asked for, by this server's rules
  if (user == null || user.handle !== handle) return ok(null);
  const known = await localStores(config.stores).users.getById(user.id);
  if (!known.success) return err({ status: 500, message: known.error.message });
  if (known.value != null) {
    return ok(known.value.home === home ? known.value : null);
  }
  const made = await peerAccount(config, user);
  if (!made.success) return made.error.status === 409 ? ok(null) : made;
  return made;
}

/** `users.upsert`: a peer's user, before their server tokens come */
export function userCalls(config: ServerConfig) {
  return (take: TakeCall) => {
    take<{ user: Record<string, unknown> }>(
      "users.upsert",
      Joi.object({ user: peerUserSchema.required() }),
      (peer) => isPeer(config, peer),
      async (peer, { user }) => {
        const account = await theirAccount(config, peer, user);
        return account.success ? { status: 200, body: {} } : account.error;
      },
    );
  };
}

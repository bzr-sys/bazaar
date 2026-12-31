/**
 * A peer's users here, as the peer names them: on a login (peer/login.ts),
 * before it sends their server tokens (`users.upsert`), and in each call it
 * makes for one of them (`from`). A peer speaks only for its own users.
 */
import Joi from "joi";
import type { ServerConfig } from "../types/config.ts";
import type { UserRecord } from "../types/db-records.ts";
import { err, type Result } from "../types/result.ts";
import type { Answer } from "../node/calls.ts";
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

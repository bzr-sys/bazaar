/**
 * Contacts between users of two peers. Each user's contacts and the
 * requests they received stay at their home; a request also waits, as a
 * copy, at its sender's home (their `sentBy`). Each side writes its own
 * user's rows, and asks the other's home to write theirs:
 *
 * - `contacts.request`: `from` asks `to` to connect
 * - `contacts.accept`: `from` takes `to`'s request (the copy proves it)
 * - `contacts.disconnect`: `from` no longer connects with `to`
 * - `contacts.decline`: `from` drops `to`'s request
 *
 * `from` is the caller's user (made or updated here), `to` one of this
 * server's.
 */
import Joi from "joi";
import debug from "debug";
import type { ServerConfig } from "../types/config.ts";
import type { UserRecord } from "../types/db-records.ts";
import type { Answer } from "../node/calls.ts";
import { err, ok, type Result } from "../types/result.ts";
import { safeTry } from "../utils/safe-try.ts";
import { debugPrefix } from "../utils/names.ts";
import { localStores } from "../bazaar/stores.ts";
import { callPeer, isPeer, type TakeCall } from "./peer.ts";
import { asPeerUser } from "./home.ts";
import { peerUserSchema, theirAccount } from "./users.ts";

const debugEmail = debug(debugPrefix + "email");

export const noSuchUserMessage = "No such user here";
export const noSuchRequestMessage = "No such connection request";

type ContactCall =
  | "contacts.request"
  | "contacts.accept"
  | "contacts.disconnect"
  | "contacts.decline";

/** Make `call` at `other`'s home for this server's user `me` */
export async function tellContactHome(
  config: ServerConfig,
  call: ContactCall,
  me: Pick<UserRecord, "id" | "handle" | "name">,
  other: Pick<UserRecord, "id" | "home">,
): Promise<Result<void, { status: number; message: string }>> {
  const answer = await callPeer(config, other.home!, call, {
    from: asPeerUser(me),
    to: other.id,
  });
  return answer.success ? ok(undefined) : err(answer.error);
}

/** `name (handle)`, as mails name a user */
const named = (user: Pick<UserRecord, "name" | "handle">) =>
  `${user.name} (${user.handle})`;

async function mail(
  config: ServerConfig,
  to: UserRecord,
  subject: string,
  text: string,
): Promise<void> {
  if (to.email == null) return;
  const [e] = await safeTry(config.email.sendBzrEmail(to.email, subject, text));
  if (e != null) debugEmail("error sending email:", e);
}

/** The calls a peer makes for its users' contacts here */
export function contactCalls(config: ServerConfig) {
  const local = () => localStores(config.stores);
  const schema = Joi.object({
    from: peerUserSchema.required(),
    to: Joi.string().required(),
  });
  type Args = { from: Record<string, unknown>; to: string };

  /** The caller's user and the user here a call is for */
  async function parties(
    peer: string,
    { from, to }: Args,
  ): Promise<Result<{ them: UserRecord; mine: UserRecord }, Answer>> {
    const them = await theirAccount(config, peer, from);
    if (!them.success) return them;
    const mine = await local().users.getById(to);
    if (!mine.success) {
      return err({ status: 500, body: { error: mine.error.message } });
    }
    if (mine.value == null || mine.value.home != null) {
      return err({ status: 404, body: { error: noSuchUserMessage } });
    }
    return ok({ them: them.value, mine: mine.value });
  }

  const fail = (e: { message: string }): Answer => ({
    status: 500,
    body: { error: e.message },
  });
  const done: Answer = { status: 200, body: {} };

  return (take: TakeCall) => {
    take<Args>(
      "contacts.request",
      schema,
      (peer) => isPeer(config, peer),
      async (peer, args) => {
        const found = await parties(peer, args);
        if (!found.success) return found.error;
        const { them, mine } = found.value;
        const asked = await config.stores.connectionRequests.of(mine.id, {
          filter: { contactUserId: them.id },
        });
        if (!asked.success) return fail(asked.error);
        if (asked.value.length > 0) return done;
        const inserted = await config.stores.connectionRequests.insert({
          userId: mine.id,
          contactUserId: them.id,
        });
        if (!inserted.success) return fail(inserted.error);
        await mail(
          config,
          mine,
          "New connection request",
          `You got a connection request from ${named(them)}`,
        );
        return done;
      },
    );

    take<Args>(
      "contacts.accept",
      schema,
      (peer) => isPeer(config, peer),
      async (peer, args) => {
        const found = await parties(peer, args);
        if (!found.success) return found.error;
        const { them, mine } = found.value;
        // The copy of the request this server's user sent them
        const copies = await config.stores.connectionRequests.of(them.id, {
          filter: { contactUserId: mine.id },
        });
        if (!copies.success) return fail(copies.error);
        if (copies.value.length === 0) {
          return { status: 409, body: { error: noSuchRequestMessage } };
        }
        const contact = await config.stores.contacts.between(mine.id, them.id);
        if (!contact.success) return fail(contact.error);
        const saved =
          contact.value == null
            ? await config.stores.contacts.insert({
                userId: mine.id,
                contactUserId: them.id,
                connected: true,
              })
            : await config.stores.contacts.update({
                ...contact.value,
                connected: true,
              });
        if (!saved.success) return fail(saved.error);
        for (const copy of copies.value) {
          await config.stores.connectionRequests.delete(copy);
        }
        await mail(
          config,
          mine,
          "You are now connected",
          `You are now connected with ${named(them)}`,
        );
        return done;
      },
    );

    take<Args>(
      "contacts.disconnect",
      schema,
      (peer) => isPeer(config, peer),
      async (peer, args) => {
        const found = await parties(peer, args);
        if (!found.success) return found.error;
        const { them, mine } = found.value;
        const contact = await config.stores.contacts.between(mine.id, them.id);
        if (!contact.success) return fail(contact.error);
        if (contact.value?.connected === true) {
          const saved = await config.stores.contacts.update({
            ...contact.value,
            connected: false,
          });
          if (!saved.success) return fail(saved.error);
        }
        return done;
      },
    );

    take<Args>(
      "contacts.decline",
      schema,
      (peer) => isPeer(config, peer),
      async (peer, args) => {
        const found = await parties(peer, args);
        if (!found.success) return found.error;
        const { them, mine } = found.value;
        const copies = await config.stores.connectionRequests.of(them.id, {
          filter: { contactUserId: mine.id },
        });
        if (!copies.success) return fail(copies.error);
        for (const copy of copies.value) {
          await config.stores.connectionRequests.delete(copy);
        }
        return done;
      },
    );
  };
}

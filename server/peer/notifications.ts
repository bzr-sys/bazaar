/**
 * Notifications to a peer's user: stored, and pushed, at their home. The
 * sender's server passes it on (`notifications.create`); the home decides
 * whether it reaches them (`reachedBy`), and drops it unseen if not, as
 * for its own users.
 */
import Joi from "joi";
import type { ServerConfig } from "../types/config.ts";
import type { UserRecord } from "../types/db-records.ts";
import { appPathValidation } from "../errors/validation.ts";
import { localStores } from "../bazaar/stores.ts";
import { reachedBy } from "../utils/related.ts";
import { pushNotifications } from "../push/deliver.ts";
import { logger } from "../logger.ts";
import { callPeer, isPeer, type TakeCall } from "./peer.ts";
import { asPeerUser } from "./home.ts";
import { peerUserSchema, theirAccount } from "./users.ts";
import { noSuchUserMessage } from "./contacts.ts";

const log = logger.child({ module: "peer" });

export interface PeerNotification {
  appId: string;
  message: string;
  path?: string;
  push?: boolean;
}

/** Pass a notification from this server's user `me` to `to`'s home */
export async function notifyAtHome(
  config: ServerConfig,
  me: Pick<UserRecord, "id" | "handle" | "name">,
  to: Pick<UserRecord, "id" | "home">,
  notification: PeerNotification,
): Promise<void> {
  const told = await callPeer(config, to.home!, "notifications.create", {
    from: asPeerUser(me),
    to: to.id,
    ...notification,
  });
  if (!told.success) {
    log.warn({ to: to.id, error: told.error }, "Notification not passed on");
  }
}

/** `notifications.create`: a peer's user notifies one of this server's */
export function notificationCalls(config: ServerConfig) {
  return (take: TakeCall) => {
    take<{ from: Record<string, unknown>; to: string } & PeerNotification>(
      "notifications.create",
      Joi.object({
        from: peerUserSchema.required(),
        to: Joi.string().required(),
        appId: Joi.string().required(),
        message: Joi.string().max(250).required(),
        path: appPathValidation,
        push: Joi.boolean(),
      }),
      (peer) => isPeer(config, peer),
      async (peer, { from, to, appId, message, path, push }) => {
        const them = await theirAccount(config, peer, from);
        if (!them.success) return them.error;
        const mine = await localStores(config.stores).users.getById(to);
        if (!mine.success) {
          return { status: 500, body: { error: mine.error.message } };
        }
        if (mine.value == null || mine.value.home != null) {
          return { status: 404, body: { error: noSuchUserMessage } };
        }
        // Dropped, with the same answer, so the sender can't tell
        if (!(await reachedBy(config.stores, to, appId, them.value.id))) {
          return { status: 200, body: {} };
        }
        const notification = {
          recipientId: to,
          appId,
          senderId: them.value.id,
          message,
          ts: new Date(),
          hidden: false,
          ...(path != null && { path }),
        };
        const inserted = await config.stores.notifications.insert(notification);
        if (!inserted.success) {
          return { status: 500, body: { error: inserted.error.message } };
        }
        if (push !== false) {
          pushNotifications(
            config,
            [{ ...notification, id: inserted.value }],
            them.value.id,
          );
        }
        return { status: 200, body: {} };
      },
    );
  };
}

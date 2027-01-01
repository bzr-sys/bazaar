import { signedUp } from "../bazaar/types.ts";
import Joi from "joi";

import { ErrorTypes, dbErrorToApiError } from "../errors/api.ts";
import type { UsersGetPayload } from "../types/payloads.ts";
import { createBazaarHandler } from "./handler-factory.ts";
import { userFor } from "../utils/shown.ts";
import { findPeerUser } from "../peer/users.ts";

const usersGetSchema = Joi.object({
  userId: Joi.string(),
  handle: Joi.string(),
});

export const usersGet = createBazaarHandler<UsersGetPayload>(
  { schema: usersGetSchema, event: "users:get" },
  async ({ value, socket, stores, config, callback }) => {
    // check if user is specified, else use socket.userId
    let { userId, handle } = value;
    if (
      (userId == null || userId === "") &&
      (handle == null || handle === "")
    ) {
      userId = socket.userId;
    }

    let u;
    if (userId != null && userId !== "") {
      const getUserResult = await stores.users.getById(userId);
      if (!getUserResult.success) {
        callback({
          error: dbErrorToApiError(
            getUserResult.error,
            "Error getting user info",
          ),
        });
        return;
      }
      u = getUserResult.value;
      if (!u || !signedUp(u)) {
        callback({
          error: {
            type: ErrorTypes.UserDoesNotExist,
            message: `Requested user ID does not exist.`,
          },
        });
        return;
      }
    } else {
      const getUserResult = await stores.users.byHandle(handle!);
      if (!getUserResult.success) {
        callback({
          error: dbErrorToApiError(
            getUserResult.error,
            "Error getting user info",
          ),
        });
        return;
      }
      u = getUserResult.value ?? undefined;
      // A peer's user never seen here: the registry knows them
      if (u == null) {
        const peers = await findPeerUser(config, handle!);
        u = peers.success ? (peers.value ?? undefined) : undefined;
      }
      if (u == null) {
        callback({
          error: {
            type: ErrorTypes.UserDoesNotExist,
            message: `Requested user handle does not exist.`,
          },
        });
        return;
      }
    }
    if (u.id === socket.userId) {
      callback({ data: userFor(u, socket.userId, false) });
      return;
    }

    // check if we are connected
    const contactResult = await stores.contacts.between(socket.userId, u.id);
    const connected =
      contactResult.success && contactResult.value?.connected === true;
    callback({ data: userFor(u, socket.userId, connected) });
  },
);

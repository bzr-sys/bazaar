import Joi from "joi";

import { ErrorTypes, dbErrorToApiError } from "../errors/api.ts";
import type {
  UsersGetManyPayload,
  UsersGetPayload,
} from "../types/payloads.ts";
import { createBazaarHandler } from "./handler-factory.ts";
import { userFor } from "../utils/shown.ts";

const usersGetSchema = Joi.object({
  userId: Joi.string(),
  handle: Joi.string(),
});

export const usersGet = createBazaarHandler<UsersGetPayload>(
  { schema: usersGetSchema, event: "users:get" },
  async ({ value, socket, stores, callback }) => {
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
      if (!u || !u.emailVerified) {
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

/** Most users one `users:getMany` call answers */
export const USERS_GET_MANY_MAX = 100;

const usersGetManySchema = Joi.object({
  userIds: Joi.array()
    .items(Joi.string())
    .max(USERS_GET_MANY_MAX)
    .unique()
    .required(),
});

/**
 * Users by ID, as `users:get` shows each. Unknown or unverified IDs are left
 * out, the rest keep the order asked.
 */
export const usersGetMany = createBazaarHandler<UsersGetManyPayload>(
  { schema: usersGetManySchema, event: "users:getMany" },
  async ({ value, socket, stores, callback }) => {
    const { userIds } = value;
    const found = await stores.users.getMany(userIds);
    if (!found.success) {
      callback({
        error: dbErrorToApiError(found.error, "Error getting users info"),
      });
      return;
    }
    const others = userIds.filter((id) => id !== socket.userId);
    const contacts =
      others.length === 0
        ? { success: true as const, value: [] }
        : await stores.contacts.of(socket.userId, {
            filter: { contactUserId: { $in: others } },
          });
    if (!contacts.success) {
      callback({
        error: dbErrorToApiError(contacts.error, "Error getting users info"),
      });
      return;
    }
    const connected = new Set(
      contacts.value.filter((c) => c.connected).map((c) => c.contactUserId),
    );
    const users = [];
    for (const id of userIds) {
      const u = found.value.get(id);
      if (!u || !u.emailVerified) continue;
      users.push(userFor(u, socket.userId, connected.has(id)));
    }
    callback({ data: users });
  },
);

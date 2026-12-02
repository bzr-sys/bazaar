import type { Contact } from "../types/index.ts";
import Joi from "joi";
import { uuidv4 } from "uuidv7";

import { dbErrorToApiError } from "../errors/api.ts";
import {
  createBazaarHandler,
  refuseOverSubscriptionCap,
} from "./handler-factory.ts";
import type { UserSummary } from "../bazaar/types.ts";
import { userFor } from "../utils/shown.ts";

const emptySchema = Joi.object({});

export const contactsList = createBazaarHandler<Record<string, never>>(
  { schema: emptySchema, event: "contacts:list" },
  async ({ socket, stores, callback }) => {
    const getContactsResult = await stores.contacts.of(socket.userId);
    if (!getContactsResult.success) {
      callback({
        error: dbErrorToApiError(
          getContactsResult.error,
          "Error listing contacts",
        ),
      });
      return;
    }
    const contacts: (Contact & { user?: Record<string, unknown> })[] =
      getContactsResult.value;

    // Resolve user details
    const getUsersResult = await stores.users.getMany(
      contacts.map((c) => c.contactUserId),
    );
    const userMap: Record<string, UserSummary> = Object.fromEntries(
      getUsersResult.success ? getUsersResult.value : [],
    );
    const contactsWithUser = [];
    for (const contact of contacts) {
      if (userMap[contact.contactUserId as string] != null) {
        contact.user = userFor(
          userMap[contact.contactUserId as string]!,
          socket.userId,
          contact.connected,
        );
        contactsWithUser.push(contact);
      }
    }

    callback({ data: contactsWithUser });
  },
);

export const contactsSubscribe = createBazaarHandler<Record<string, never>>(
  { schema: emptySchema, event: "contacts:subscribe" },
  async ({ socket, stores, callback }) => {
    const subscribeResult = await stores.contacts.subscribe(socket.userId);
    if (!subscribeResult.success) {
      callback({
        error: dbErrorToApiError(
          subscribeResult.error,
          "Error subscribing to contacts",
        ),
      });
      return;
    }
    const cursor = subscribeResult.value;
    if (refuseOverSubscriptionCap(socket, cursor, callback)) return;
    const subscriptionHandle = uuidv4();

    cursor.each((err, changes) => {
      if (changes != null) {
        void (async () => {
          if (changes.newDoc) {
            // Resolve user details
            const userResult = await stores.users.getById(
              changes.newDoc.contactUserId as string,
            );
            const user = userResult.success ? userResult.value : null;
            if (!user) {
              return;
            }
            changes.newDoc.user = userFor(
              user,
              socket.userId,
              changes.newDoc.connected === true,
            );
          }
          socket.emit(subscriptionHandle, changes);
        })();
      }
    });

    socket.changefeeds[subscriptionHandle] = cursor;
    callback({ data: subscriptionHandle });
  },
);

import type { ConnectionRequest } from "../types/index.ts";
import Joi from "joi";
import debug from "debug";

import { debugPrefix } from "../utils/names.ts";
import { safeTry } from "../utils/safe-try.ts";
import type { Response, ServerConfig } from "../types/index.ts";
import { tellContactHome } from "../peer/contacts.ts";
import {
  createRestHandler,
  sendResult,
  sendResultOr404,
} from "./handler-factory.ts";
import { publicUser } from "../utils/shown.ts";
import { logger } from "../logger.ts";

const peerLog = logger.child({ module: "peer" });

const debugEmail = debug(debugPrefix + "email");

const userIdSchema = Joi.object({
  userId: Joi.string().required(),
});

/**
 * List all contacts for user
 */
export const listContacts = createRestHandler(
  {},
  async ({ userId, stores, res }) => {
    const contacts = sendResult(res, await stores.contacts.of(userId));
    if (contacts === null) return;

    // get outgoing connection requests, stored with their recipients
    const requests = sendResult(
      res,
      await stores.connectionRequests.sentBy(userId),
    );
    if (requests === null) return;
    const users = sendResult(
      res,
      await stores.users.getMany(contacts.map((c) => c.contactUserId)),
    );
    if (users === null) return;
    const requestMap: Record<string, ConnectionRequest> = {};
    for (const r of requests) {
      requestMap[r.userId] = r;
    }

    // Resolve/expand userIDs + add outgoing requests
    const contactInfos = await Promise.all(
      contacts.map(async (c) => {
        if (requestMap[c.contactUserId] != null) {
          c.request = requestMap[c.contactUserId];
        }
        const user = users.get(c.contactUserId);
        if (!user) {
          return {
            ...c,
            error: "User does not exist",
          };
        }
        const { name, handle } = publicUser(user);
        return { ...c, name, handle };
      }),
    );

    res.send(contactInfos);
  },
);

/**
 * Add a contact
 * Request body is {userId}
 */
export const addContact = createRestHandler(
  { schema: userIdSchema },
  async ({ value, userId, stores, res }) => {
    // Make sure contact is not yourself
    if (userId === value.userId) {
      res.status(400).send({ message: `Cannot add yourself as contact.` });
      return;
    }

    // Make sure contact does not already exist
    const existing = await stores.contacts.between(userId, value.userId);
    if (!existing.success) {
      res.status(500).json({ message: existing.error.message });
      return;
    }
    if (existing.value != null) {
      res.status(400).send({ message: `Contact already exists.` });
      return;
    }

    // Add contact
    const id = sendResult(
      res,
      await stores.contacts.insert({
        userId: userId,
        contactUserId: value.userId,
        connected: false,
      }),
    );
    if (id === null) return;

    res.status(201).send({
      id,
      userId: userId,
      contactUserId: value.userId,
      connected: false,
    });
  },
);

/**
 * Disconnect contact
 * Request param is contactUserId
 */
export const disconnectContact = createRestHandler(
  {},
  async ({ userId, stores, config, req, res }) => {
    const contactUserId = req.params.contactUserId!;

    // Make sure contact exists
    const contact = sendResultOr404(
      res,
      await stores.contacts.between(userId, contactUserId),
      "Contact does not exist.",
    );
    if (contact === null) return;

    if (!contact.connected) {
      res.status(200).send({ message: "Contact already disconnected" });
      return;
    }

    // The other's contact first, stored with them: a peer's at their home
    if (!(await disconnectOther(config, contact.contactUserId, userId, res))) {
      return;
    }
    contact.connected = false;
    if (sendResult(res, await stores.contacts.update(contact)) === null) return;

    res.status(200).send({ message: "Contact disconnected" });
  },
);

/**
 * Delete contact
 * Request param is contactUserId
 */
export const deleteContact = createRestHandler(
  {},
  async ({ userId, stores, config, req, res }) => {
    const contactUserId = req.params.contactUserId!;

    // Make sure contact exists
    const contact = sendResultOr404(
      res,
      await stores.contacts.between(userId, contactUserId),
      "Contact does not exist.",
    );
    if (contact === null) return;

    if (
      contact.connected &&
      !(await disconnectOther(config, contact.contactUserId, userId, res))
    ) {
      return;
    }
    if (sendResult(res, await stores.contacts.delete(contact)) === null) return;

    res.status(200).send({ id: contact.id });
  },
);

/**
 * Connect a user. This method does a few things:
 * - Create a contact if it does not exist
 * - Accepts an incoming connection request if it exists
 * - Creates an outgoing connection request
 * Request body is {userId}
 */
export const connectContact = createRestHandler(
  { schema: userIdSchema },
  async ({ value, userId: myUserId, stores, config, email, res }) => {
    // Make sure contact is not yourself
    if (myUserId === value.userId) {
      res.status(400).send({ message: `Cannot connect to yourself.` });
      return;
    }

    // check if already connected
    const myContactResult = await stores.contacts.between(
      myUserId,
      value.userId,
    );
    if (!myContactResult.success) {
      res.status(500).json({ message: myContactResult.error.message });
      return;
    }
    const myContact = myContactResult.value;
    if (myContact?.connected === true) {
      res.status(200).send({ message: `Contact already connected.` });
      return;
    }

    // Check if already requested
    const connReqs = sendResult(
      res,
      await stores.connectionRequests.of(value.userId, {
        filter: { contactUserId: myUserId },
      }),
    );
    if (connReqs === null) return;
    if (connReqs.length > 0) {
      res
        .status(200)
        .send({ message: `Contact connection already requested.` });
      return;
    }

    const otherUserResult = await stores.users.getById(value.userId);
    if (!otherUserResult.success || !otherUserResult.value) {
      res.status(404).send({ message: `User with this ID does not exist.` });
      return;
    }
    const otherUser = otherUserResult.value;

    // Get user name for emails
    let userString = myUserId;
    const userResult = await stores.users.getById(myUserId);
    if (userResult.success && userResult.value) {
      userString = `${userResult.value.name} (${userResult.value.handle})`;
    }

    // Check if contact already requested us (approve request)
    const receivedReqs = sendResult(
      res,
      await stores.connectionRequests.of(myUserId, {
        filter: { contactUserId: value.userId },
      }),
    );
    if (receivedReqs === null) return;
    // A peer's user: their side is at their home, which is asked first
    const me = userResult.success ? userResult.value : null;
    if (otherUser.home != null) {
      if (me == null) {
        res.status(500).send({ message: "User does not exist" });
        return;
      }
      const told = await tellContactHome(
        config,
        receivedReqs.length > 0 ? "contacts.accept" : "contacts.request",
        me,
        otherUser,
      );
      if (!told.success) {
        res.status(502).send({ message: told.error.message });
        return;
      }
    }

    if (receivedReqs.length > 0) {
      // Approve incoming request

      // Mark other contact as connected (create if necessary): a peer's
      // user's home did
      if (otherUser.home == null) {
        const otherResult = await stores.contacts.between(
          value.userId,
          myUserId,
        );
        if (!otherResult.success) {
          res.status(500).json({ message: otherResult.error.message });
          return;
        }
        const otherContact = otherResult.value;
        if (otherContact) {
          otherContact.connected = true;
          if (
            sendResult(res, await stores.contacts.update(otherContact)) === null
          )
            return;
        } else {
          if (
            sendResult(
              res,
              await stores.contacts.insert({
                userId: value.userId,
                contactUserId: myUserId,
                connected: true,
              }),
            ) === null
          )
            return;
        }
      }

      // Mark my contact as connected (create if necessary)
      if (myContact) {
        myContact.connected = true;
        if (sendResult(res, await stores.contacts.update(myContact)) === null)
          return;
      } else {
        if (
          sendResult(
            res,
            await stores.contacts.insert({
              userId: myUserId,
              contactUserId: value.userId,
              connected: true,
            }),
          ) === null
        )
          return;
      }

      // delete incoming request
      const receivedRequest = receivedReqs[0];
      if (receivedRequest) {
        if (
          sendResult(
            res,
            await stores.connectionRequests.delete(receivedRequest),
          ) === null
        )
          return;
      }

      // Send mail to notify connection
      // A peer's user has no email here
      if (otherUser.email != null) {
        const [emailErr, emailResult] = await safeTry(
          email.sendBzrEmail(
            otherUser.email,
            "You are now connected",
            `You are now connected with ${userString}`,
          ),
        );
        if (emailErr) debugEmail("error sending email:", emailErr);
        else debugEmail("Email sent", emailResult);
      }

      res.status(200).send({ message: "Contact connection request accepted." });
      return;
    }

    // Create request, stored with its recipient; a peer's user's home has
    // it, and this copy is the sender's `sentBy`
    if (
      sendResult(
        res,
        await stores.connectionRequests.insert({
          userId: value.userId,
          contactUserId: myUserId,
        }),
      ) === null
    )
      return;

    // Send email to notify request
    // A peer's user has no email here
    if (otherUser.email != null) {
      const [reqEmailErr, reqEmailResult] = await safeTry(
        email.sendBzrEmail(
          otherUser.email,
          "New connection request",
          `You got a connection request from ${userString}`,
        ),
      ); // TODO add email and name
      if (reqEmailErr) debugEmail("error sending email:", reqEmailErr);
      else debugEmail("Email sent", reqEmailResult);
    }

    res.status(200).send({ message: "Contact connection requested." });
  },
);

/**
 * Mark `otherUserId`'s entry for `userId` disconnected: a peer's user's
 * home does, if it can. Theirs connected still only lets this user's
 * notifications reach them, which this user's home decides (notifications
 * to this user go by this user's rows). False when it couldn't, answered
 */
async function disconnectOther(
  config: ServerConfig,
  otherUserId: string,
  userId: string,
  res: Response,
): Promise<boolean> {
  const { stores } = config;
  const other = await stores.users.getById(otherUserId);
  if (other.success && other.value?.home != null) {
    const me = await stores.users.getById(userId);
    if (!me.success || me.value == null) {
      res.status(500).json({ message: "User does not exist" });
      return false;
    }
    const told = await tellContactHome(
      config,
      "contacts.disconnect",
      me.value,
      other.value,
    );
    if (!told.success) {
      peerLog.warn({ to: other.value.home, error: told.error }, "Not told");
    }
    return true;
  }
  const otherResult = await stores.contacts.between(otherUserId, userId);
  const otherContact = otherResult.success ? otherResult.value : null;
  if (otherContact && otherContact.connected) {
    otherContact.connected = false;
    await stores.contacts.update(otherContact);
  }
  return true;
}

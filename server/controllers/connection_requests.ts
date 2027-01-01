import { tellContactHome } from "../peer/contacts.ts";
import { logger } from "../logger.ts";
import { createRestHandler, sendResult } from "./handler-factory.ts";
import { publicUser } from "../utils/shown.ts";

const peerLog = logger.child({ module: "peer" });

/**
 * List all connection requests for user
 */
export const listConnectionRequests = createRestHandler(
  {},
  async ({ userId, stores, res }) => {
    const requests = sendResult(
      res,
      await stores.connectionRequests.of(userId),
    );
    if (requests === null) return;

    const users = sendResult(
      res,
      await stores.users.getMany(requests.map((r) => r.contactUserId)),
    );
    if (users === null) return;
    const requestsUserInfo = await Promise.all(
      requests.map(async (r) => {
        const user = users.get(r.contactUserId);

        if (!user) {
          return {
            ...r,
            error: "User does not exist",
          };
        }
        const { name, handle } = publicUser(user);
        return { ...r, name, handle };
      }),
    );

    res.send(requestsUserInfo);
  },
);

/**
 * To accept a connection request
 * @see {@link import('./contacts').connectContact}
 */

/**
 * Delete connection request (only incoming)
 * Request param is requestId
 */
export const deleteConnectionRequest = createRestHandler(
  {},
  async ({ userId, stores, config, req, res }) => {
    const requestId = req.params.requestId!;

    const requestResult = await stores.connectionRequests.getById(requestId);
    if (!requestResult.success) {
      res.status(500).json({ message: requestResult.error.message });
      return;
    }
    const request = requestResult.value;
    if (!request || request.userId !== userId) {
      res.status(404).send({ message: "Connection request does not exist" });
      return;
    }

    // A peer's user's: their home drops its copy
    const sender = await stores.users.getById(request.contactUserId);
    const me = await stores.users.getById(userId);
    if (
      sender.success &&
      sender.value?.home != null &&
      me.success &&
      me.value
    ) {
      const told = await tellContactHome(
        config,
        "contacts.decline",
        me.value,
        sender.value,
      );
      // Dropped here all the same: their copy, if it stays, is a request
      // no one here has, so it connects no one
      if (!told.success) {
        peerLog.warn({ to: sender.value.home, error: told.error }, "Not told");
      }
    }
    if (
      sendResult(res, await stores.connectionRequests.delete(request)) === null
    )
      return;
    res.status(200).send({ id: requestId });
  },
);

import { createRestHandler, sendResult } from "./handler-factory.ts";
import { publicUser } from "../utils/shown.ts";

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
  async ({ userId, stores, req, res }) => {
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

    if (
      sendResult(res, await stores.connectionRequests.delete(request)) === null
    )
      return;
    res.status(200).send({ id: requestId });
  },
);

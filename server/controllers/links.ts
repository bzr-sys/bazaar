import type { ServerConfig } from "../types/index.ts";
import type { Request, Response } from "../types/index.ts";
import type { Result } from "../types/result.ts";
import type { DbError } from "../types/db-error.ts";
import { linkInfo, refused } from "../utils/links.ts";
import type { LinkAnswer } from "../utils/links.ts";
import { createRestHandler } from "./handler-factory.ts";

function send(res: Response, answer: Result<LinkAnswer | null, DbError>): void {
  if (!answer.success) {
    res.status(500).json({ message: answer.error.message });
    return;
  }
  res.send(answer.value ?? refused("Link does not exist."));
}

/** Public endpoint — no auth required. */
export const getLink = function (config: ServerConfig) {
  const stores = config.stores;
  return async (req: Request, res: Response) => {
    send(res, await linkInfo(stores, req.params.linkId!));
  };
};

export const activateLink = createRestHandler(
  {},
  async ({ userId, stores, req, res }) => {
    send(res, await stores.links.activate(req.params.linkId!, userId));
  },
);

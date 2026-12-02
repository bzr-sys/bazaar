import type { Request, Response, ServerConfig } from "../types/index.ts";
import type { BazaarStores } from "../bazaar/stores.ts";
import type { Result } from "../types/result.ts";
import { ok } from "../types/result.ts";
import { limits } from "../limits/hooks.ts";
import { sendNullable, sendResult } from "./handler-factory.ts";
import { orgView, publicUser } from "../utils/shown.ts";

type ListedApp = {
  id: string;
  name: string;
  url: string;
  tagline?: string;
  iconUrl?: string;
};

/** Apps the owner lists on its profile, by name */
async function listedApps(
  stores: BazaarStores,
  ownerId: string,
  ownerType: "user" | "org",
): Promise<Result<ListedApp[], { message: string }>> {
  const apps = await stores.apps.getAll({ filter: { ownerId } });
  if (!apps.success) return apps;
  return ok(
    apps.value
      .filter(
        (a) =>
          (a.ownerType ?? "user") === ownerType &&
          a.deletedAt == null &&
          a.listing?.listed === true,
      )
      .sort((a, b) => a.name.localeCompare(b.name))
      .map((a) => ({
        id: a.id,
        name: a.name,
        url: a.url,
        tagline: a.listing?.tagline,
        iconUrl: a.listing?.iconUrl,
      })),
  );
}

/**
 * Get profile (public info) of user or org, what a deployment adds, and
 * the apps it lists while it does
 * Request param is handle
 */
export const getHandle = function (config: ServerConfig) {
  const stores = config.stores;
  return async (req: Request, res: Response) => {
    const handle = req.params.handle!;

    const userResult = await stores.users.byHandle(handle);
    if (!userResult.success) {
      res.status(500).json({ message: userResult.error.message });
      return;
    }
    const user = userResult.value;
    if (user != null) {
      // The summary lacks what limits and deployments read: the account
      const account = sendNullable(res, await stores.users.account(user.id));
      if (account === undefined) return;
      const apps =
        account != null && limits().mayList(account)
          ? sendResult(res, await listedApps(stores, user.id, "user"))
          : [];
      if (apps === null) return;
      res.status(200).send({
        ...publicUser(user),
        type: "user",
        ...(account != null && config.extensions?.shown?.profile?.(account)),
        apps,
      });
      return;
    }

    const org = sendNullable(res, await stores.orgs.byHandle(handle));
    if (org === undefined) return;
    if (org == null) {
      res
        .status(404)
        .send({ message: "No profile (user or org) with this handle found" });
      return;
    }
    const apps = limits().mayList(org)
      ? sendResult(res, await listedApps(stores, org.id, "org"))
      : [];
    if (apps === null) return;
    res.status(200).send({
      ...orgView(org, "public"),
      ...config.extensions?.shown?.profile?.(org),
      type: "org",
      apps,
    });
    return;
  };
};

/**
 * Permission links. A link is stored with its owner; the stores find it
 * wherever it is, and activate it there (`links.activate`).
 */
import type { BazaarStores } from "../bazaar/stores.ts";
import type { StoreContext } from "../bazaar/partition.ts";
import type { Result } from "../types/result.ts";
import { ok } from "../types/result.ts";
import type { DbError } from "../types/db-error.ts";
import { Mutex } from "async-mutex";
import { GranteeType } from "@bzr/bazaar-types";

import { getDbName } from "../db/names.ts";

const linkMutexes = new Map<string, Mutex>();

function getLinkMutex(linkId: string): Mutex {
  let mutex = linkMutexes.get(linkId);
  if (!mutex) {
    mutex = new Mutex();
    linkMutexes.set(linkId, mutex);
  }
  return mutex;
}

/** A link endpoint's answer: `{ data }`, `{ redirectURL }` or `{ error }` */
export type LinkAnswer = Record<string, unknown>;

export const refused = (message: string): LinkAnswer => ({
  error: { message },
});

/** What a link shares, or null if unknown */
export async function linkInfo(
  stores: BazaarStores,
  linkId: string,
): Promise<Result<LinkAnswer | null, DbError>> {
  const linkResult = await stores.links.getById(linkId);
  if (!linkResult.success) return linkResult;
  if (linkResult.value == null) return ok(null);
  const link = linkResult.value;

  const appResult = await stores.apps.getById(link.appId);
  if (!appResult.success) return appResult;
  const app = appResult.value;
  if (!app) return ok(refused("Link is for non-existent app."));

  const teamResult = await stores.teams.getById(link.ownerId);
  if (!teamResult.success) return teamResult;
  const team = teamResult.value;
  if (!team) return ok(refused("Link is from non-existent team."));
  let name = team.name;
  if (team.primary) {
    if (team.ownerType === "user") {
      const userResult = await stores.users.getById(team.ownerId);
      if (!userResult.success) return userResult;
      const user = userResult.value;
      if (!user) return ok(refused("Link is from non-existent user."));
      name = user.name ?? team.name;
    } else {
      const orgResult = await stores.orgs.getById(team.ownerId);
      if (!orgResult.success) return orgResult;
      const org = orgResult.value;
      if (!org) return ok(refused("Link is from non-existent org."));
      name = org.name;
    }
  }

  return ok({
    data: {
      id: link.id,
      ownerId: link.ownerId,
      ownerName: name,
      appName: app.name,
      appUrl: app.url,
      type: link.type,
    },
  });
}

/**
 * Give `userId` the link's permission, or null when the link
 * isn't stored here: `links.activate` runs it where the link is
 */
export async function activateLocalLink(
  { local, stores, appData }: StoreContext,
  linkId: string,
  userId: string,
): Promise<Result<LinkAnswer | null, DbError>> {
  const mutex = getLinkMutex(linkId);
  try {
    return await mutex.runExclusive(async () => {
      const linkResult = await local.links.getById(linkId);
      if (!linkResult.success) return linkResult;
      if (linkResult.value == null) return ok(null);
      const link = linkResult.value;

      if (link.users != null && link.users.includes(userId)) {
        return ok(refused("You already used this link."));
      }

      if (
        link.limit > 0 &&
        link.users != null &&
        link.users.length >= link.limit
      ) {
        return ok(refused("The usage limit for this link has been reached."));
      }

      const appResult = await stores.apps.getById(link.appId);
      if (!appResult.success) return appResult;
      const app = appResult.value;
      if (!app) return ok(refused("Link is for non-existent app."));

      // Create permission in the app CollectionDB
      const appDbResult = await appData().open(
        getDbName(link.ownerId, link.appId),
      );
      if (!appDbResult.success) return ok(refused("Database does not exist."));
      const appStores = appDbResult.value.stores;
      const pId = await appStores.permissions.insert({
        ...link.permission,
        granteeType: GranteeType.USER,
        granteeId: userId,
      });
      if (!pId.success) return pId;

      // Create granted permission, stored with the user
      const granted = await stores.grantedPermissions.insert({
        granteeId: userId,
        ownerId: link.ownerId,
        appId: link.appId,
        permissionId: pId.value,
      });
      if (!granted.success) return granted;

      // Update link, add user
      link.users.push(userId);
      const updated = await local.links.update(link);
      if (!updated.success) return updated;

      return ok({ redirectURL: app.url });
    });
  } finally {
    if (!mutex.isLocked()) {
      linkMutexes.delete(linkId);
    }
  }
}

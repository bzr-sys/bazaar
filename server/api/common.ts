import type {
  ServerConfig,
  BazaarSocket,
  ApiCallback,
} from "../types/index.ts";
import debug from "debug";

import { ErrorTypes, dbErrorToApiError } from "../errors/api.ts";
import { debugPrefix } from "../utils/names.ts";
import Joi from "joi";
import { validatePayload } from "../errors/validation.ts";
import { getDbName, isAppDb } from "../db/names.ts";
import { ensureAppTeam } from "../utils/app-team.ts";
import type { CreateContextPayload } from "../types/payloads.ts";

const debugApi = debug(debugPrefix + "api");

/**
 * Unsubscribe from subscribed changes.
 * @param subscriptionHandle A random ID returned by {@link collectionSubscribeOne}, {@link collectionSubscribeAll}, or {@link grantedPermissionsSubscribe}
 * @param callback
 */
export const unsubscribe = async function (
  this: BazaarSocket,
  subscriptionHandle: string,
  callback: ApiCallback,
) {
  const socket = this;

  const cursor = socket.changefeeds[subscriptionHandle];
  if (cursor != null) {
    try {
      cursor.close();
    } catch (e) {
      debugApi("Closing cursor error:", e);
    }
    delete socket.changefeeds[subscriptionHandle];
    callback({ message: `Unsubscribed from "${subscriptionHandle}"` });
    return;
  }
  callback({
    error: {
      type: ErrorTypes.Unspecified,
      message: `You are not subscribed to "${subscriptionHandle}`,
    },
  });
  return;
};

const releaseContextSchema = Joi.object({
  ownerId: Joi.string().required(),
});

/**
 * Lets go of another owner's DB, held since this socket first used it. The DB
 * closes once no socket holds it, and is opened again on the next call.
 */
export const releaseContext = function (config: ServerConfig) {
  return async function (
    this: BazaarSocket,
    payload: unknown,
    callback: ApiCallback,
  ) {
    const socket = this;
    const value = validatePayload<CreateContextPayload>(
      releaseContextSchema,
      payload,
      callback,
      "releaseContext",
    );
    if (!value) return;

    // The user's own DB is held for as long as the socket is connected
    if (value.ownerId !== socket.userId) {
      await config.appData.release(
        getDbName(value.ownerId, socket.appId),
        socket.id,
      );
    }
    callback({ message: "Released" });
  };
};

const createContextSchema = Joi.object({
  ownerId: Joi.string().required(),
});

/**
 * @param config
 */
export const createContext = function (config: ServerConfig) {
  const { stores, appData } = config;
  /**
   * Runs migration for a context if possible
   * @param payload
   * @param callback
   */
  return async function (
    this: BazaarSocket,
    payload: unknown,
    callback: ApiCallback,
  ) {
    const socket = this;

    const value = validatePayload<CreateContextPayload>(
      createContextSchema,
      payload,
      callback,
      "createContext",
    );
    if (!value) return;

    const { ownerId } = value;
    const { userId, appId } = socket;

    if (ownerId === userId) {
      callback({
        uri: await config.getDataLocation({ ownerId: ownerId }),
        message: `Own user context exists`,
      });
      return;
    }

    // Another server keeps the owner's data; that server opens it
    const uri = await config.getDataLocation({ ownerId: ownerId });
    if (uri != null) {
      callback({ uri, message: `Context is on another server` });
      return;
    }

    // The app's own team exists once anyone opens the app DB
    if (isAppDb(ownerId, appId)) {
      const appResult = await stores.apps.getById(appId);
      if (!appResult.success || appResult.value == null) {
        callback({
          error: {
            type: ErrorTypes.TeamDoesNotExist,
            message: `No user/team with this ownerId exists`,
          },
        });
        return;
      }
      const teamResult = await ensureAppTeam(stores, appResult.value);
      if (!teamResult.success) {
        callback({
          error: {
            type: ErrorTypes.Unspecified,
            message: teamResult.error.message,
          },
        });
        return;
      }
    }

    // Check if we are admin/member of this team
    const teamResult = await stores.teams.getById(ownerId);
    if (!teamResult.success) {
      callback({
        error: dbErrorToApiError(teamResult.error, "Error looking up team"),
      });
      return;
    }
    const team = teamResult.value;
    // Another app's team: its DB only exists inside that app
    if (!team || (team.kind === "app" && !isAppDb(ownerId, appId))) {
      callback({
        error: {
          type: ErrorTypes.TeamDoesNotExist,
          message: `No user/team with this ownerId exists`,
        },
      });
      return;
    }

    const dbName = getDbName(ownerId, appId);
    if (team.admins.includes(userId) || team.members.includes(userId)) {
      const created = await appData.open(dbName, { createFor: ownerId });
      if (!created.success) {
        callback({ error: created.error });
        return;
      }
      callback({ message: `Context initialized` });
      return;
    }

    // User is not a team member. Allow if CollectionDB already exists
    // (initialized by owner/team member). Actual access enforced by openFor.
    const databases = await appData.list();
    if (databases.includes(dbName)) {
      callback({ message: `Context exists` });
      return;
    }

    callback({
      error: {
        type: ErrorTypes.DatabaseDoesNotExist,
        message: `Database does not exist for this app and owner`,
      },
    });
    return;
  };
};

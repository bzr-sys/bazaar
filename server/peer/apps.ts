/**
 * Peers' apps. A user logs in to any app at their own server, their home:
 * a peer's app too. The app's server tells the home what the app is
 * (`apps.get`) when one of the home's users logs in to it; the home keeps
 * what it said (`peer_apps`), and issues the login itself. The app's data
 * for that user stays at the home; the app's own DB, its market and its
 * purchases stay at the app's server.
 */
import Joi from "joi";
import type { ServerConfig } from "../types/config.ts";
import type { App, PeerAppRecord } from "../types/db-records.ts";
import { err, ok, type Result } from "../types/result.ts";
import type { DbError } from "../types/db-error.ts";
import { serverId } from "../oauth2/signed.ts";
import { localStores } from "../bazaar/stores.ts";
import { callPeer, idHolder, isPeer, type TakeCall } from "./peer.ts";

export const notAPeerAppMessage = "This server federates with no such server";
export const noSuchAppMessage = "Client does not exist.";
export const takenAppIdMessage = "Another owner here has this app's ID";
/** The longest app name kept */
const MAX_NAME_LENGTH = 100;

/** The app as a login needs it: this server's or a peer's */
export type LoginApp = Pick<App, "id" | "name" | "url" | "redirectUris"> &
  Partial<Omit<App, "id" | "name" | "url" | "redirectUris">> & {
    /** The peer that keeps it; none for this server's */
    server?: string;
  };

/** `apps.get`: what an app of this server is, for a peer's users' logins */
export function appCalls(config: ServerConfig) {
  return (take: TakeCall) => {
    take<{ appId: string }>(
      "apps.get",
      Joi.object({ appId: Joi.string().required() }),
      (peer) => isPeer(config, peer),
      async (_peer, { appId }) => {
        const found = await config.stores.apps.getById(appId);
        if (!found.success) {
          return { status: 500, body: { error: found.error.message } };
        }
        const app = found.value;
        if (app == null || app.deletedAt != null) {
          return { status: 404, body: { error: noSuchAppMessage } };
        }
        return {
          status: 200,
          body: {
            id: app.id,
            name: app.name,
            url: app.url,
            redirectUris: app.redirectUris,
          },
        };
      },
    );
  };
}

const answerSchema = Joi.object({
  id: Joi.string().required(),
  name: Joi.string().required(),
  url: Joi.string().allow("").required(),
  redirectUris: Joi.array().items(Joi.string()).required(),
}).unknown(true);

/**
 * `server`'s app `appId`, as it says now, kept here. Refused when `server`
 * isn't a peer, or another owner here has the ID
 */
export async function fetchPeerApp(
  config: ServerConfig,
  server: string,
  appId: string,
): Promise<Result<PeerAppRecord, { status: number; message: string }>> {
  if (!(await isPeer(config, server))) {
    return err({ status: 403, message: notAPeerAppMessage });
  }
  const peer = serverId(server);
  const holder = await idHolder(config, appId);
  if (!holder.success)
    return err({ status: 500, message: holder.error.message });
  if (
    holder.value != null &&
    !(holder.value.kind === "peerApp" && holder.value.home === peer)
  ) {
    return err({ status: 409, message: takenAppIdMessage });
  }
  const answer = await callPeer<unknown>(config, peer, "apps.get", { appId });
  if (!answer.success) {
    return err({
      status: answer.error.status === 404 ? 404 : 502,
      message:
        answer.error.status === 404 ? noSuchAppMessage : answer.error.message,
    });
  }
  const checked = answerSchema.validate(answer.value);
  const said = checked.value as LoginApp | undefined;
  if (checked.error != null || said?.id !== appId) {
    return err({ status: 502, message: `${peer}: not an app` });
  }
  const app: PeerAppRecord = {
    id: appId,
    server: peer,
    name: said.name.slice(0, MAX_NAME_LENGTH),
    url: said.url,
    redirectUris: said.redirectUris,
    fetchedAt: new Date(),
  };
  const local = localStores(config.stores);
  const kept =
    holder.value == null
      ? await local.peerApps.insert(app)
      : await local.peerApps.update(app);
  if (!kept.success) return err({ status: 500, message: kept.error.message });
  return ok(app);
}

/** The app `appId` for a login: this server's, else a peer's kept here */
export async function loginApp(
  config: Pick<ServerConfig, "stores">,
  appId: string,
): Promise<Result<LoginApp | null, DbError>> {
  const own = await config.stores.apps.getById(appId);
  if (!own.success) return own;
  if (own.value != null) return ok(own.value);
  const peers = await localStores(config.stores).peerApps.getById(appId);
  if (!peers.success) return peers;
  return ok(peers.value);
}

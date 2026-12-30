/**
 * Whether a tool's login still reaches an app's data (its socket, a file
 * URL): in use, with a data scope, reaching the app. Checked on connecting, on a socket's events (routes/api.ts) and on a
 * file URL's GET.
 */
import type { BazaarStores } from "../bazaar/stores.ts";
import type { SessionRecord, ToolLogin } from "../types/db-records.ts";
import { ok, type Result } from "../types/result.ts";
import { appAdmins } from "../utils/app-team.ts";
import {
  dataScopes,
  reaches,
  toolDataMessage,
  type ToolScope,
} from "./index.ts";

export const toolGrantEndedMessage = "The tool's connection ended";

const ran = (d: Date | string | undefined) =>
  d == null || new Date(d).getTime() <= Date.now();

export function isToolLogin(
  session: Pick<SessionRecord, "clientId"> | null | undefined,
): session is ToolLogin {
  return session?.clientId != null;
}

/** A tool's login with its token (its code exchanged), not run out */
export function inUse(session: SessionRecord): session is ToolLogin {
  return (
    isToolLogin(session) &&
    (session.accessTokenHash ?? "") !== "" &&
    !ran(session.accessTokenExpiresAt)
  );
}

/** Why tool login `grantId` of `userId` no longer reaches `appId` with one of `scopes` (its data), if so */
export async function toolTokenRefusal(
  stores: BazaarStores,
  grantId: string,
  userId: string,
  appId: string,
  scopes: ToolScope[] = dataScopes,
): Promise<Result<string | undefined, { message: string }>> {
  const found = await stores.sessions.getById(grantId);
  if (!found.success) return found;
  const grant = found.value;
  if (
    grant == null ||
    grant.userId !== userId ||
    !inUse(grant) ||
    !scopes.some((s) => grant.scope.includes(s)) ||
    !reaches(grant.apps, appId)
  ) {
    return ok(toolGrantEndedMessage);
  }
  return ok(undefined);
}

/** `toolTokenRefusal`, and whether the user still manages the app */
export async function toolReachRefusal(
  stores: BazaarStores,
  grantId: string,
  userId: string,
  appId: string,
): Promise<Result<string | undefined, { message: string }>> {
  const refusal = await toolTokenRefusal(stores, grantId, userId, appId);
  if (!refusal.success || refusal.value != null) return refusal;
  const manages = await managesAppId(stores, appId, userId);
  if (!manages.success) return manages;
  return ok(manages.value ? undefined : toolDataMessage);
}

/** Whether `userId` owns or administers app `appId` (a tool's data reach) */
export async function managesAppId(
  stores: BazaarStores,
  appId: string,
  userId: string,
): Promise<Result<boolean, { message: string }>> {
  const app = await stores.apps.getById(appId);
  if (!app.success) return app;
  if (app.value == null) return ok(false);
  const admins = await appAdmins(stores, app.value);
  if (!admins.success) return admins;
  return ok(admins.value.includes(userId));
}

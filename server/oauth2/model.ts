/**
 * Logins: how long they last, and the login a token is of. Each is a
 * `sessions` row: an app's (`appId`; controllers/oauth2.ts issues them), a
 * tool's (`clientId`; controllers/tools.ts), or a dashboard login (neither).
 */
import { randomBytes } from "node:crypto";
import { hashSecret } from "../utils/secret-hash.ts";
import type { SessionGrant, SessionStore } from "../bazaar/types.ts";
import type { SessionRecord } from "../types/db-records.ts";
import { ok, type Result } from "../types/result.ts";

const DAY_MS = 24 * 60 * 60_000;

/** Unused this long, an app login ends; each use starts it again */
export function sessionIdleMs(prod: boolean): number {
  return prod ? 30 * DAY_MS : DAY_MS;
}

/** How often a login in use is written, at most: daily in production */
export const touchStepMs = (idleMs: number) => idleMs / 30;

/**
 * The login was just used: it ends `idleMs` from now, written once due
 * (`touchStepMs`).
 */
export function touchSession(
  sessions: SessionStore,
  session: Pick<SessionRecord, "id" | "userId" | "accessTokenExpiresAt">,
  idleMs: number,
): Date | undefined {
  if (session.accessTokenExpiresAt == null) return undefined;
  const now = Date.now();
  const ends = new Date(session.accessTokenExpiresAt).getTime();
  if (ends <= now || ends - now > idleMs - touchStepMs(idleMs)) {
    return undefined;
  }
  const accessTokenExpiresAt = new Date(now + idleMs);
  void sessions.update({
    id: session.id,
    userId: session.userId,
    accessTokenExpiresAt,
  });
  return accessTokenExpiresAt;
}

/** A login's kind: a tool's (`clientId`), an app's (`appId`), else the dashboard's */
export type LoginKind = "app" | "tool" | "dashboard";

export function loginKind(
  session: Pick<SessionRecord, "appId" | "clientId">,
): LoginKind {
  if (session.clientId != null) return "tool";
  return session.appId === "" ? "dashboard" : "app";
}

export type Login = SessionGrant & {
  kind: LoginKind;
  accessTokenExpiresAt: Date;
};

/**
 * The login a token is of, if in use; extended when due (its new end in the
 * answer). Null for an unknown or run-out token. The one lookup of every
 * surface: each takes the kinds it serves (middleware/auth.ts,
 * middleware/sdk-auth.ts).
 */
export async function loginByToken(
  sessions: SessionStore,
  token: string,
  idleMs: number,
): Promise<Result<Login | null, { message: string }>> {
  const found = await sessions.byAccessTokenHash(hashSecret(token));
  if (!found.success) return found;
  const session = found.value;
  if (
    session == null ||
    session.accessTokenExpiresAt == null ||
    new Date(session.accessTokenExpiresAt).getTime() <= Date.now()
  ) {
    return ok(null);
  }
  const extended = touchSession(sessions, session, idleMs);
  return ok({
    ...session,
    kind: loginKind(session),
    accessTokenExpiresAt: extended ?? new Date(session.accessTokenExpiresAt),
  });
}

/** Dashboard tokens start with this, so secret scanners can tell them */
export const dashboardTokenPrefix = "bzr_dt_";

/** A new dashboard login of `userId`: its token, stored as its hash only */
export async function startDashboardLogin(
  sessions: SessionStore,
  userId: string,
  idleMs: number,
  userIp?: string,
): Promise<Result<string, { message: string }>> {
  const token = dashboardTokenPrefix + randomBytes(32).toString("base64url");
  const now = Date.now();
  const inserted = await sessions.insert({
    userId,
    appId: "",
    accessTokenHash: hashSecret(token),
    accessTokenExpiresAt: new Date(now + idleMs),
    created: new Date(now),
    ...(userIp != null && { userIp }),
  });
  if (!inserted.success) return inserted;
  return ok(token);
}

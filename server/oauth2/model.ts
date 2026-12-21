/**
 * App logins (controllers/oauth2.ts issues them) and dashboard logins: how
 * long they last, and the login a token is of. A dashboard login is a
 * `sessions` row with neither an app (`appId` "") nor a tool (`clientId`).
 */
import { randomBytes } from "node:crypto";
import { hashSecret } from "../utils/secret-hash.ts";
import type { SessionStore } from "../bazaar/types.ts";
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
 * (`touchStepMs`). A tool's app token never slides: it ends with its
 * grant's short life.
 */
export function touchSession(
  sessions: SessionStore,
  session: Pick<
    SessionRecord,
    "id" | "userId" | "accessTokenExpiresAt" | "toolGrantId"
  >,
  idleMs: number,
): Date | undefined {
  if (session.toolGrantId != null || session.accessTokenExpiresAt == null) {
    return undefined;
  }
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

/** An app token's login, as the socket and SDK REST take it */
export interface AppLogin {
  sessionId: string;
  user: { id: string };
  client: { id: string };
  scope: string[];
  accessTokenExpiresAt: Date;
  /** A tool's (controllers/tools.ts toolAppToken): checked on each use */
  toolGrantId?: string;
  readOnly?: boolean;
}

/**
 * The app login a token is of, if in use; extended when due. Null for an
 * unknown or run-out token, and for a tool's own (middleware/auth.ts takes it).
 */
export async function appLogin(
  sessions: SessionStore,
  token: string,
  idleMs: number,
): Promise<Result<AppLogin | null, { message: string }>> {
  const found = await sessions.byAccessTokenHash(hashSecret(token));
  if (!found.success) return found;
  const session = found.value;
  if (
    session == null ||
    // No app: a tool's or a dashboard login
    session.appId === "" ||
    session.accessTokenExpiresAt == null ||
    new Date(session.accessTokenExpiresAt).getTime() <= Date.now()
  ) {
    return ok(null);
  }
  const extended = touchSession(sessions, session, idleMs);
  return ok({
    sessionId: session.id,
    user: { id: session.userId },
    client: { id: session.appId },
    scope: session.scope ?? [],
    accessTokenExpiresAt: extended ?? new Date(session.accessTokenExpiresAt),
    ...(session.toolGrantId != null && {
      toolGrantId: session.toolGrantId,
      readOnly: session.readOnly === true,
    }),
  });
}

/** Dashboard tokens start with this, so secret scanners can tell them */
export const dashboardTokenPrefix = "bzr_dt_";

/** A new dashboard login of `userId`: its token, stored as its hash only */
export async function startDashboardLogin(
  sessions: SessionStore,
  userId: string,
  idleMs: number,
): Promise<Result<string, { message: string }>> {
  const token = dashboardTokenPrefix + randomBytes(32).toString("base64url");
  const now = Date.now();
  const inserted = await sessions.insert({
    userId,
    appId: "",
    accessTokenHash: hashSecret(token),
    accessTokenExpiresAt: new Date(now + idleMs),
    created: new Date(now),
  });
  if (!inserted.success) return inserted;
  return ok(token);
}

/**
 * The dashboard login a token is of, if in use; extended when due. Null for
 * an unknown or run-out token, and for an app's or a tool's.
 */
export async function dashboardLogin(
  sessions: SessionStore,
  token: string,
  idleMs: number,
): Promise<Result<{ id: string; userId: string } | null, { message: string }>> {
  const hash = hashSecret(token);
  const found = await sessions.byAccessTokenHash(hash);
  if (!found.success) return found;
  const login = found.value;
  if (
    login == null ||
    login.clientId != null ||
    login.appId !== "" ||
    login.accessTokenExpiresAt == null ||
    new Date(login.accessTokenExpiresAt).getTime() <= Date.now()
  ) {
    return ok(null);
  }
  touchSession(sessions, login, idleMs);
  return ok({ id: login.id, userId: login.userId });
}

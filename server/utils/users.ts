/** Users: each with a primary team of the same ID, and their email claimed */
import { uuidv4 } from "uuidv7";
import { localStores, type BazaarStores } from "../bazaar/stores.ts";
import type { UserRecord } from "../types/db-records.ts";
import type { Result } from "../types/result.ts";
import { ok, err } from "../types/result.ts";
import type { DbError } from "../types/db-error.ts";
import type { LocalStores } from "../bazaar/local.ts";
import { emailKey } from "./email-key.ts";
import { claimHandle, releaseHandle } from "./handles.ts";

export const emailTakenMessage = "This email already has an account";

/**
 * Create a user and their primary team (same ID). The email is claimed
 * first, so it can't become a second user.
 */
export async function createUser(
  stores: BazaarStores,
  fields: Partial<UserRecord> & { email: string },
): Promise<Result<UserRecord, DbError>> {
  const id = uuidv4();
  const key = emailKey(fields.email);
  const claimed = await stores.emails.insert({ id: key, userId: id });
  if (!claimed.success) {
    return claimed.error.type === "DUPLICATE_ID"
      ? err({ ...claimed.error, message: emailTakenMessage })
      : claimed;
  }

  const created = await insertUser(localStores(stores), id, fields);
  if (!created.success) {
    await stores.emails.delete(key);
    return created;
  }
  return created;
}

/**
 * The account here of a peer's user (peer/login.ts): their ID and
 * `name@host` handle from their server, and no email
 */
export async function createRemoteUser(
  stores: BazaarStores,
  user: { id: string; handle: string; name: string; home: string },
): Promise<Result<UserRecord, DbError>> {
  const claimed = await claimHandle(stores, user.handle, user.id, "user");
  if (!claimed.success) return claimed;
  if (!claimed.value) {
    return err({
      type: "DUPLICATE_ID",
      message: `${user.handle} is taken here`,
    });
  }
  const created = await insertUser(localStores(stores), user.id, {
    emailVerified: false,
    handle: user.handle,
    name: user.name,
    home: user.home,
    authProvider: "peer",
  });
  if (!created.success) await releaseHandle(stores, user.handle, user.id);
  return created;
}

/** The account of the user with this email on this server, else null */
export async function localAccountByEmail(
  stores: BazaarStores,
  email: string,
): Promise<Result<UserRecord | null, DbError>> {
  const local = localStores(stores);
  const claim = await local.emails.getById(emailKey(email));
  if (!claim.success) return claim;
  return claim.value == null
    ? ok(null)
    : local.users.getById(claim.value.userId);
}

async function insertUser(
  stores: LocalStores,
  id: string,
  fields: Partial<UserRecord>,
): Promise<Result<UserRecord, DbError>> {
  const now = new Date();
  const team = await stores.teams.insert({
    id,
    name: "Just me",
    ownerType: "user",
    ownerId: id,
    primary: true,
    createdAt: now,
    admins: [id],
    members: [],
    requests: [],
    invites: [],
  });
  if (!team.success) return team;
  const user: UserRecord = {
    createdAt: now,
    emailVerified: false,
    ...fields,
    id,
  };
  const inserted = await stores.users.insert(user);
  if (!inserted.success) return inserted;
  return ok(user);
}

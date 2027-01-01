import type { LocalStores } from "../bazaar/local.ts";
import type { Result } from "../types/result.ts";
import { ok, err } from "../types/result.ts";
import type { DbError } from "../types/db-error.ts";
import { emailKey } from "../utils/email-key.ts";

/**
 * Claim the handles and emails of users and orgs that have none claimed.
 * Runs at every start, so rows from before the claims get theirs once. A
 * handle or email someone else claimed first stays theirs.
 */
export async function fillClaims(
  stores: LocalStores,
): Promise<Result<void, DbError>> {
  const handles = await ids(stores.handles.getAll());
  if (!handles.success) return handles;
  const emails = await ids(stores.emails.getAll());
  if (!emails.success) return emails;

  const claim = async (
    taken: Set<string>,
    id: string,
    insert: () => Promise<Result<unknown, DbError>>,
  ): Promise<Result<void, DbError>> => {
    if (taken.has(id)) return ok(undefined);
    const inserted = await insert();
    // DUPLICATE_ID: claimed while this ran
    if (!inserted.success && inserted.error.type !== "DUPLICATE_ID") {
      return err(inserted.error);
    }
    taken.add(id);
    return ok(undefined);
  };

  const users = await stores.users.getAll();
  if (!users.success) return users;
  for (const user of users.value) {
    if (user.handle != null && user.handle !== "") {
      const handle = user.handle;
      const claimed = await claim(handles.value, handle, () =>
        stores.handles.insert({
          id: handle,
          ownerId: user.id,
          ownerType: "user",
        }),
      );
      if (!claimed.success) return claimed;
    }
    if (user.email != null) {
      const key = emailKey(user.email);
      const emailClaimed = await claim(emails.value, key, () =>
        stores.emails.insert({ id: key, userId: user.id }),
      );
      if (!emailClaimed.success) return emailClaimed;
    }
  }

  const orgs = await stores.orgs.getAll();
  if (!orgs.success) return orgs;
  for (const org of orgs.value) {
    if (org.handle != null && org.handle !== "") {
      const claimed = await claim(handles.value, org.handle, () =>
        stores.handles.insert({
          id: org.handle,
          ownerId: org.id,
          ownerType: "org",
        }),
      );
      if (!claimed.success) return claimed;
    }
  }

  return ok(undefined);
}

async function ids(
  rows: Promise<Result<{ id: string }[], DbError>>,
): Promise<Result<Set<string>, DbError>> {
  const result = await rows;
  return result.success ? ok(new Set(result.value.map((r) => r.id))) : result;
}

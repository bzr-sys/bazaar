import type { BazaarStores } from "../bazaar/stores.ts";
import { ErrorTypes } from "../errors/api.ts";
import { isProfileComplete } from "../utils/profile.ts";

/**
 * The profile gate. Until a user has a handle and a name they can only read
 * and finish their own profile: every JWT REST route refuses them unless it is
 * mounted with `authenticate(config, { allowIncompleteProfile: true })`, and
 * app access (OAuth2 tokens, Socket.IO, SDK REST) is refused at authentication.
 */

export const profileIncompleteMessage =
  "Finish setting up your Bazaar profile (handle and name) first.";

/** Body for REST responses (`res.status(403).json(...)`). */
export const profileIncompleteBody = {
  type: ErrorTypes.ProfileIncomplete,
  message: profileIncompleteMessage,
};

export type ProfileStatus = "complete" | "incomplete" | "missing";

/**
 * Look up a user's profile status for an auth check. A failed lookup is
 * reported as an error so callers can fail closed.
 */
export async function getProfileStatus(
  stores: Pick<BazaarStores, "users">,
  userId: string,
): Promise<ProfileStatus | Error> {
  const userResult = await stores.users.getById(userId);
  if (!userResult.success) return new Error(userResult.error.message);
  if (!userResult.value) return "missing";
  return isProfileComplete(userResult.value) ? "complete" : "incomplete";
}

/** Socket.IO connection error for an incomplete profile. */
export function profileIncompleteSocketError(): Error {
  const error = new Error(profileIncompleteMessage) as Error & {
    data: { type: number };
  };
  error.data = { type: ErrorTypes.ProfileIncomplete };
  return error;
}

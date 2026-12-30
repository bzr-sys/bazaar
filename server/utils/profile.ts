/**
 * The one definition of a finished profile, shared by the server and the
 * dashboard (exported as `@bzr/bazaar-server/utils/profile.js`).
 *
 * Onboarding collects a handle and a name, both required.
 */

import { ErrorTypes } from "@bzr/bazaar-types";

export type ProfileFields = {
  handle?: string | null;
  name?: string | null;
};

/** Error type for an action that needs a finished profile */
export const profileIncompleteErrorType = ErrorTypes.ProfileIncomplete;

function isMissing(value: string | null | undefined): boolean {
  return value == null || value === "";
}

export function missingProfileFields(user: ProfileFields): {
  requiresHandle: boolean;
  requiresName: boolean;
} {
  return {
    requiresHandle: isMissing(user.handle),
    requiresName: isMissing(user.name),
  };
}

export function isProfileComplete(user: ProfileFields): boolean {
  const { requiresHandle, requiresName } = missingProfileFields(user);
  return !requiresHandle && !requiresName;
}

import { profileIncompleteErrorType } from "@bzr/bazaar-server/utils/profile.js";
import { authReturnToStore } from "@/utils/auth-return";

/**
 * True for the server's answer to a user who has not finished onboarding:
 * 403 with `type: ErrorTypes.ProfileIncomplete` on every gated REST route.
 */
export function isProfileIncompleteResponse(
  response: { status?: number; data?: unknown } | undefined,
): boolean {
  if (response?.status !== 403) return false;
  const data = response.data as { type?: unknown } | null | undefined;
  return data?.type === profileIncompleteErrorType;
}

/**
 * Leave a page the server refused (opened before the router's profile guard
 * ran, or still open from before onboarding) for onboarding, and come back
 * to it afterwards.
 */
export function sendToOnboarding(): void {
  if (window.location.pathname === "/onboarding") return;
  sessionStorage.setItem(
    "authReturnTo",
    authReturnToStore(window.location.href),
  );
  window.location.href = "/onboarding";
}

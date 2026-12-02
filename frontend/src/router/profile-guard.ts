import type { RouteLocationNormalized, RouteLocationRaw } from "vue-router";
import { isProfileComplete } from "@bzr/bazaar-server/utils/profile.js";
import { useStateStore } from "@/stores/state";
import { authReturnToStore } from "@/utils/auth-return";
import { isLoggedIn } from "@/utils/token";
import { extensions } from "@/extensions";

/**
 * Send a logged-in user who has not finished onboarding to `/onboarding`,
 * after storing where they were going so onboarding resumes it (the OAuth
 * authorize page, a link, or a dashboard page). Routes with
 * `meta.allowIncompleteProfile` are left alone.
 */
export async function profileGuard(
  to: RouteLocationNormalized,
): Promise<true | RouteLocationRaw> {
  if (
    to.matched.some((record) => record.meta.allowIncompleteProfile === true)
  ) {
    return true;
  }
  if (!isLoggedIn()) return true;

  const store = useStateStore();
  if (store.info.id === "") {
    // A failed lookup (expired token, network) is left to the page and the
    // 401 handler rather than locking the user out.
    if ((await store.fetchMyInfo()) !== undefined) return true;
  }
  if (isProfileComplete(store.info)) {
    // A busy account: everything else is refused. This page says why, and waits
    return extensions?.accountBusy(store.info) === true && to.name !== "account"
      ? { name: "account" }
      : true;
  }

  sessionStorage.setItem(
    "authReturnTo",
    authReturnToStore(new URL(to.fullPath, window.location.origin).href),
  );
  return { name: "onboarding" };
}

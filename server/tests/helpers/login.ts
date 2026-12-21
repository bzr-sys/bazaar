import type { BazaarStores } from "../../bazaar/stores.ts";
import { startDashboardLogin } from "../../oauth2/model.ts";
import { unwrap } from "../../types/result.ts";

/** A new dashboard login of `userId`, as logging in makes one: its token */
export async function loginToken(
  stores: BazaarStores,
  userId: string,
): Promise<string> {
  return unwrap(await startDashboardLogin(stores.sessions, userId, 86_400_000));
}

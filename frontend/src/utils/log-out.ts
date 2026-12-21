import { http } from "@/http";
import { logoutUtil } from "@/utils";

/**
 * Log out: the server ends this login, then the token goes here. Gone either
 * way: a failed request (offline, already ended) still logs out here.
 */
export async function logOut(): Promise<void> {
  await http.post("/auth/logout").catch(() => undefined);
  logoutUtil();
}

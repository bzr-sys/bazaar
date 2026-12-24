import { extensions } from "@/extensions";

/**
 * Where to open `fullPath` when logins live on another site than this one
 * (the server's own host, when another site has the login); null: here
 */
export async function loginElsewhere(fullPath: string): Promise<string | null> {
  const site = (await extensions?.loginSite()) ?? null;
  if (site == null || site === "") return null;
  if (new URL(site).origin === window.location.origin) return null;
  return new URL(fullPath, site).href;
}

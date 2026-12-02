import type { BazaarStores } from "../bazaar/stores.ts";

/**
 * Resolve an ownerId (team ID) to a human-readable display name.
 *
 * - Primary user team → "User Name (@handle)"
 * - Primary org team  → "Organization Name (@handle)"
 * - Non-primary team  → "Team Name"
 * - Fallback          → "ID {ownerId}"
 */
export async function resolveOwnerDisplayName(
  stores: BazaarStores,
  ownerId: string,
): Promise<string> {
  const teamResult = await stores.teams.getById(ownerId);
  const team = teamResult.success ? teamResult.value : null;
  if (!team) return "ID " + ownerId;

  if (team.kind === "app") return "App " + team.name;
  if (!team.primary) return "Team " + team.name;

  if (team.ownerType === "org") {
    const orgResult = await stores.orgs.getById(team.ownerId);
    const org = orgResult.success ? orgResult.value : null;
    if (org) return "Organization " + org.name + " (@" + org.handle + ")";
  } else {
    const userResult = await stores.users.getById(team.ownerId);
    const user = userResult.success ? userResult.value : null;
    if (user) return "User " + user.name + " (@" + user.handle + ")";
  }

  return "ID " + ownerId;
}

import type { BazaarStores } from "../bazaar/stores.ts";
import type { App, TeamRecord } from "../types/db-records.ts";
import type { Result } from "../types/result.ts";
import { ok, err } from "../types/result.ts";

/**
 * Admins of an app: its user, or its org's admins. A deleted app has none,
 * so its DB stays readable but nobody changes it anymore.
 */
export async function appAdmins(
  stores: BazaarStores,
  app: App,
): Promise<Result<string[], { message: string }>> {
  if (app.deletedAt != null) return ok([]);
  if (app.ownerType !== "org") return ok([app.ownerId]);
  const orgResult = await stores.orgs.getById(app.ownerId);
  if (!orgResult.success) return err({ message: orgResult.error.message });
  return ok(orgResult.value?.admins ?? []);
}

/**
 * Create or update the app's team. Its ID is the app ID, so the app DB is
 * `{appId}_{appId}`. Its admins follow the app's owner.
 */
export async function ensureAppTeam(
  stores: BazaarStores,
  app: App,
): Promise<Result<TeamRecord, { message: string }>> {
  const adminsResult = await appAdmins(stores, app);
  if (!adminsResult.success) return adminsResult;

  const existingResult = await stores.teams.getById(app.id);
  if (!existingResult.success) {
    return err({ message: existingResult.error.message });
  }
  const existing = existingResult.value;
  const ownerId =
    app.deletedAt != null ? (app.originalOwner ?? app.ownerId) : app.ownerId;
  const team: TeamRecord = {
    id: app.id,
    name: app.name,
    ownerType: app.ownerType ?? "user",
    ownerId,
    kind: "app",
    // Not the user or org itself, so `primary` queries never take it for one
    primary: false,
    admins: adminsResult.value,
    members: [],
    requests: [],
    invites: [],
    createdAt: existing?.createdAt ?? new Date().toISOString(),
  };

  if (existing == null) {
    const insertResult = await stores.teams.insert(team);
    if (!insertResult.success) {
      return err({ message: insertResult.error.message });
    }
    return ok(team);
  }
  const updateResult = await stores.teams.update(team);
  if (!updateResult.success) {
    return err({ message: updateResult.error.message });
  }
  return ok(team);
}

/** Bring the teams of an org's apps in line with its admins. */
export async function syncOrgAppTeams(
  stores: BazaarStores,
  orgId: string,
): Promise<Result<void, { message: string }>> {
  const appsResult = await stores.apps.getAll({
    filter: { ownerId: orgId, ownerType: "org" },
  });
  if (!appsResult.success) return err({ message: appsResult.error.message });
  for (const app of appsResult.value) {
    const result = await ensureAppTeam(stores, app);
    if (!result.success) return result;
  }
  return ok(undefined);
}

/**
 * Entity creation helpers for test setup.
 */
import { collectionNames, getDbName } from "../../db/names.ts";
import { unwrap } from "../../types/result.ts";
import type { BazaarTestDb } from "./bazaar-db.ts";
import type { AppData } from "../../appdata/index.ts";

/** Insert a user record into the bazaar DB. */
export async function seedUser(
  db: BazaarTestDb,
  id: string,
  overrides: Record<string, unknown> = {},
) {
  const record = {
    id,
    name: overrides.name ?? `User ${id}`,
    handle: overrides.handle ?? id.replace(/[^a-z0-9]/gi, "").slice(0, 16),
    email: overrides.email ?? `${id}@bazaar.test`,
    ...overrides,
  };
  unwrap(await db.insertOne(collectionNames.users, record));
  return record;
}

/** Insert a user's primary team (teamId = userId). */
export async function seedPrimaryTeam(
  db: BazaarTestDb,
  userId: string,
  overrides: Record<string, unknown> = {},
) {
  const record = {
    id: userId,
    name: overrides.name ?? "Me",
    ownerType: "user",
    ownerId: userId,
    primary: true,
    admins: [userId],
    members: [],
    requests: [],
    invites: [],
    ...overrides,
  };
  unwrap(await db.insertOne(collectionNames.teams, record));
  return record;
}

/** Insert a user AND their primary team in one call. */
export async function seedUserWithTeam(
  db: BazaarTestDb,
  id: string,
  userOverrides: Record<string, unknown> = {},
  teamOverrides: Record<string, unknown> = {},
) {
  const user = await seedUser(db, id, userOverrides);
  const team = await seedPrimaryTeam(db, id, teamOverrides);
  return { user, team };
}

/** Insert an organization record. */
export async function seedOrganization(
  db: BazaarTestDb,
  id: string,
  adminIds: string[],
  overrides: Record<string, unknown> = {},
) {
  const record = {
    id,
    name: overrides.name ?? `Org ${id}`,
    handle: overrides.handle ?? id.replace(/[^a-z0-9]/gi, "").slice(0, 16),
    admins: adminIds,
    ...overrides,
  };
  unwrap(await db.insertOne(collectionNames.organizations, record));
  return record;
}

/** Insert an org-owned team. */
export async function seedOrgTeam(
  db: BazaarTestDb,
  teamId: string,
  orgId: string,
  overrides: Record<string, unknown> = {},
) {
  const record = {
    id: teamId,
    name: overrides.name ?? `${orgId} Team`,
    ownerType: "org",
    ownerId: orgId,
    primary: overrides.primary ?? true,
    admins: overrides.admins ?? [],
    members: overrides.members ?? [],
    requests: [],
    invites: [],
    ...overrides,
  };
  unwrap(await db.insertOne(collectionNames.teams, record));
  return record;
}

/** Create an app DB and return its CollectionDB reference. */
export async function seedAppDB(
  dbs: { appData: AppData },
  ownerId: string,
  appId: string,
) {
  const dbName = getDbName(ownerId, appId);
  return unwrap(await dbs.appData.open(dbName, { createFor: ownerId })).db;
}

import type { Org, Team } from "@/types";

/**
 * Org detail the management card can render.
 * `Org.primaryTeam` on the SDK type omits invite and request lists, but the
 * card reads them. Migrated records may omit those arrays entirely.
 */
export type OrgDetail = Omit<Org, "admins" | "primaryTeam"> & {
  admins: string[];
  primaryTeam: Team;
};

function idList(value: unknown): string[] {
  if (!Array.isArray(value)) return [];
  return value.filter((id): id is string => typeof id === "string");
}

/**
 * Fill in the arrays the org card reads. A migrated org (for example id
 * `bzr`) can come back without `admins`, `invites`, or `requests`. Reading
 * `.length` on those throws during render, and Vue replaces the whole card
 * with an empty node — the back control and the body both disappear.
 */
export function normalizeOrgDetail(data: unknown): OrgDetail | null {
  if (typeof data !== "object" || data === null) return null;
  const record = data as Record<string, unknown>;
  const teamRaw = record.primaryTeam;
  const team =
    typeof teamRaw === "object" && teamRaw !== null
      ? (teamRaw as Record<string, unknown>)
      : {};
  const id = typeof record.id === "string" ? record.id : "";

  return {
    ...(record as Omit<OrgDetail, "admins" | "primaryTeam">),
    id,
    admins: idList(record.admins),
    primaryTeam: {
      ...(team as Omit<
        Team,
        "admins" | "members" | "invites" | "requests" | "id"
      >),
      id: typeof team.id === "string" ? team.id : id,
      admins: idList(team.admins),
      members: idList(team.members),
      invites: idList(team.invites),
      requests: idList(team.requests),
    },
  };
}

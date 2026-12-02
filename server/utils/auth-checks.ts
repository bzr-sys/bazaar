export function isAdmin(entity: { admins: string[] }, userId: string): boolean {
  return Array.isArray(entity.admins) && entity.admins.includes(userId);
}

export function isMember(
  team: { admins: string[]; members: string[] },
  userId: string,
): boolean {
  return (
    (Array.isArray(team.admins) && team.admins.includes(userId)) ||
    (Array.isArray(team.members) && team.members.includes(userId))
  );
}

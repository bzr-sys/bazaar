/**
 * Team membership module.
 *
 * Absorbs all membership state transitions (promote, demote, invite, etc.),
 * tells the limits when an org's people change, and sends email
 * notifications. Controllers become thin HTTP adapters.
 */
import type { EmailHandler, ServerConfig } from "../types/config.ts";
import { findPeerUser } from "../peer/users.ts";
import type { Organization, TeamRecord } from "../types/db-records.ts";
import type { BazaarStores } from "../bazaar/stores.ts";
import type { Result } from "../types/result.ts";
import { ok, err } from "../types/result.ts";
import { isAdmin } from "./auth-checks.ts";
import { limits } from "../limits/hooks.ts";
import { safeTry } from "./safe-try.ts";
import { debugPrefix } from "./names.ts";
import debug from "debug";
import { copyTeam, teamElsewhereMessage } from "../peer/teams.ts";

const debugEmail = debug(debugPrefix + "email");

// ── Types ─────────────────────────────────────────────────────────────

export type MembershipError = { status: 400 | 404 | 500; message: string };

type MembershipResult = Promise<Result<TeamRecord, MembershipError>>;

// ── Private helpers ───────────────────────────────────────────────────

function mErr(
  status: 400 | 404 | 500,
  message: string,
): Result<never, MembershipError> {
  return err({ status, message });
}

async function fetchTeam(
  stores: BazaarStores,
  teamId: string,
): Promise<Result<TeamRecord, MembershipError>> {
  const result = await stores.teams.getById(teamId);
  if (!result.success) return mErr(500, result.error.message);
  if (!result.value) return mErr(404, "Team does not exist");
  // A copy of a peer's team
  if (result.value.home != null) return mErr(400, teamElsewhereMessage);
  return ok(result.value);
}

function checkNotPrimaryUser(team: TeamRecord): MembershipError | null {
  // App teams follow the app's owner, never their own membership changes
  if ((team.primary && team.ownerType === "user") || team.kind === "app") {
    return { status: 400, message: "Team cannot be modified" };
  }
  return null;
}

async function saveTeam(
  stores: BazaarStores,
  config: ServerConfig,
  team: TeamRecord,
): Promise<MembershipError | null> {
  // An org's people are its primary team: note who was in; peers' users'
  // homes have copies
  const orgPrimary = team.primary && team.ownerType === "org";
  const old = await stores.teams.getById(team.id);
  const before =
    orgPrimary && old.success
      ? [...(old.value?.admins ?? []), ...(old.value?.members ?? [])]
      : [];
  const found = orgPrimary ? await stores.orgs.getById(team.ownerId) : null;
  const org = found != null && found.success ? found.value : null;

  if (org != null) {
    const error = await limits().membersChanging(config, org, team, before);
    if (error != null) return { status: 500, message: error };
  }

  const result = await stores.teams.update(team);
  if (!result.success) return { status: 500, message: result.error.message };

  if (org != null) {
    await limits().membersChanged(config, org, team, before);
  }
  await copyTeam(config, team, old.success ? old.value : null);
  return null;
}

/**
 * Everyone in an org is in its primary team: its admins and the people of
 * its other teams. Puts `userId` there if they aren't yet, refused (400)
 * when the org takes no one else (`Limits.memberRefusal`).
 */
export async function joinPrimaryTeam(
  stores: BazaarStores,
  config: ServerConfig,
  orgId: string,
  userId: string,
): Promise<MembershipError | null> {
  // Primary team ID === org ID
  const ptResult = await stores.teams.getById(orgId);
  if (!ptResult.success)
    return { status: 500, message: ptResult.error.message };
  if (!ptResult.value)
    return { status: 500, message: "Primary team not found" };
  const primaryTeam = ptResult.value;

  if (
    primaryTeam.admins.includes(userId) ||
    primaryTeam.members.includes(userId)
  ) {
    return null;
  }

  primaryTeam.members.push(userId);
  const refusal = await admit(stores, config, primaryTeam, userId);
  if (refusal && !refusal.success) return refusal.error;
  return saveTeam(stores, config, primaryTeam);
}

/**
 * Who leaves an org's primary team leaves the org: refused for an org admin,
 * and for the last admin of another of its teams. Otherwise they leave its
 * other teams too.
 */
async function leaveOrgTeams(
  stores: BazaarStores,
  config: ServerConfig,
  primaryTeam: TeamRecord,
  userId: string,
  self: boolean,
): Promise<MembershipError | null> {
  const orgResult = await stores.orgs.getById(primaryTeam.ownerId);
  if (!orgResult.success)
    return { status: 500, message: orgResult.error.message };
  if (orgResult.value?.admins.includes(userId) === true) {
    return {
      status: 400,
      message: self
        ? "You're an org admin: step down as org admin first"
        : "They're an org admin: remove them as org admin first",
    };
  }
  const teamsResult = await stores.teams.ownedBy(primaryTeam.ownerId, {
    ownerType: "org",
    primary: false,
  });
  if (!teamsResult.success)
    return { status: 500, message: teamsResult.error.message };
  // App teams follow the org's admins
  const teams = teamsResult.value.filter(
    (t) =>
      t.kind !== "app" &&
      (t.admins.includes(userId) || t.members.includes(userId)),
  );
  const lastAdminOf = teams.find(
    (t) => t.admins.length === 1 && t.admins[0] === userId,
  );
  if (lastAdminOf != null) {
    return {
      status: 400,
      message: `Team ${lastAdminOf.name} needs another admin first`,
    };
  }
  for (const team of teams) {
    team.admins = team.admins.filter((id) => id !== userId);
    team.members = team.members.filter((id) => id !== userId);
    const saveErr = await saveTeam(stores, config, team);
    if (saveErr) return saveErr;
  }
  return null;
}

/** Where an email's reader acts: the dashboard, linked when its URL is known */
function goTo(config: ServerConfig, action: string): string {
  return config.dashboardUrl != null
    ? `Go to ${config.dashboardUrl} to ${action}.`
    : `Open the dashboard to ${action}.`;
}

async function sendEmail(
  email: EmailHandler,
  toEmail: string | undefined,
  subject: string,
  message: string,
): Promise<void> {
  // A peer's user has no email here
  if (toEmail == null) return;
  const [emailErr, emailResult] = await safeTry(
    email.sendBzrEmail(toEmail, subject, message),
  );
  if (emailErr) debugEmail("error sending email:", emailErr);
  else debugEmail("Email sent", emailResult);
}

// ── Public methods ────────────────────────────────────────────────────

export async function promote(
  stores: BazaarStores,
  config: ServerConfig,
  email: EmailHandler,
  teamId: string,
  actorId: string,
  targetUserId: string,
): MembershipResult {
  const teamResult = await fetchTeam(stores, teamId);
  if (!teamResult.success) return teamResult;
  const team = teamResult.value;

  const immutableErr = checkNotPrimaryUser(team);
  if (immutableErr) return mErr(immutableErr.status, immutableErr.message);

  if (!isAdmin(team, actorId)) {
    // Org admin can add themselves as admin to any sub-team in their org
    if (team.ownerType === "org" && targetUserId === actorId) {
      const orgResult = await stores.orgs.getById(team.ownerId);
      if (
        orgResult.success &&
        orgResult.value &&
        isAdmin(orgResult.value, actorId)
      ) {
        if (!team.admins.includes(actorId)) {
          const joinErr = await joinPrimaryTeam(
            stores,
            config,
            team.ownerId,
            actorId,
          );
          if (joinErr) return mErr(joinErr.status, joinErr.message);
          const memberIdx = team.members.indexOf(actorId);
          if (memberIdx >= 0) team.members.splice(memberIdx, 1);
          team.admins.push(actorId);
          const saveErr = await saveTeam(stores, config, team);
          if (saveErr) return mErr(saveErr.status, saveErr.message);
        }
        return ok(team);
      }
    }
    // Team owner can add themselves as admin to their own user-owned team
    if (
      team.ownerType === "user" &&
      team.ownerId === actorId &&
      targetUserId === actorId
    ) {
      if (!team.admins.includes(actorId)) {
        const memberIdx = team.members.indexOf(actorId);
        if (memberIdx >= 0) team.members.splice(memberIdx, 1);
        team.admins.push(actorId);
        const saveErr2 = await saveTeam(stores, config, team);
        if (saveErr2) return mErr(saveErr2.status, saveErr2.message);
      }
      return ok(team);
    }
    return mErr(400, "Only team admins can add other admins");
  }

  if (team.admins.includes(targetUserId)) {
    return mErr(400, "User is already admin");
  }

  const i = team.members.indexOf(targetUserId);
  if (i < 0) return mErr(400, "Only members can become admins");
  team.members.splice(i, 1);
  team.admins.push(targetUserId);

  const saveErr = await saveTeam(stores, config, team);
  if (saveErr) return mErr(saveErr.status, saveErr.message);

  return ok(team);
}

export async function demote(
  stores: BazaarStores,
  config: ServerConfig,
  email: EmailHandler,
  teamId: string,
  actorId: string,
  targetUserId: string,
): MembershipResult {
  const teamResult = await fetchTeam(stores, teamId);
  if (!teamResult.success) return teamResult;
  const team = teamResult.value;

  const immutableErr = checkNotPrimaryUser(team);
  if (immutableErr) return mErr(immutableErr.status, immutableErr.message);

  if (!isAdmin(team, actorId)) {
    return mErr(400, "Only team admins can remove other admins");
  }

  if (team.admins.length < 2) {
    return mErr(400, "There needs to be at least one admin");
  }

  const i = team.admins.indexOf(targetUserId);
  if (i < 0) return mErr(400, "User is not an admin");
  team.admins.splice(i, 1);
  team.members.push(targetUserId);

  const saveErr = await saveTeam(stores, config, team);
  if (saveErr) return mErr(saveErr.status, saveErr.message);

  return ok(team);
}

export async function invite(
  stores: BazaarStores,
  config: ServerConfig,
  email: EmailHandler,
  teamId: string,
  actorId: string,
  query: string,
): MembershipResult {
  const byHandle = await stores.users.byHandle(query);
  if (!byHandle.success) return mErr(500, byHandle.error.message);
  const byEmail =
    byHandle.value == null ? await stores.users.byEmail(query) : byHandle;
  if (!byEmail.success) return mErr(500, byEmail.error.message);
  let user = byEmail.value;
  // A peer's user never seen here: the registry knows them
  if (user == null) {
    const peers = await findPeerUser(config, query);
    if (!peers.success) return mErr(500, peers.error.message);
    user = peers.value;
  }
  if (user == null) return mErr(404, "User not found");

  const teamResult = await fetchTeam(stores, teamId);
  if (!teamResult.success) return teamResult;
  const team = teamResult.value;

  const immutableErr = checkNotPrimaryUser(team);
  if (immutableErr) return mErr(immutableErr.status, immutableErr.message);

  if (!team.admins.includes(actorId)) {
    return mErr(400, "Only team admins can invite members");
  }

  if (team.admins.includes(user.id)) return mErr(400, "Cannot invite admins");
  if (team.members.includes(user.id)) return mErr(400, "Cannot invite members");

  if (team.invites.includes(user.id)) {
    // Already invited
    return ok(team);
  }

  const i = team.requests.indexOf(user.id);
  if (i > -1) {
    // User requested so lets add them
    team.members.push(user.id);
    team.requests.splice(i, 1);
    const refusal = await admit(stores, config, team, user.id);
    if (refusal) return refusal;
  } else {
    team.invites.push(user.id);
  }

  const saveErr = await saveTeam(stores, config, team);
  if (saveErr) return mErr(saveErr.status, saveErr.message);

  // Email notification (best-effort)
  const orgResult = await stores.orgs.getById(team.ownerId);
  const org = orgResult.success ? orgResult.value : null;
  if (org) {
    void sendEmail(
      email,
      user.email,
      "Invitation to join organization",
      `You were invited to join ${org.name} (${org.handle}).\n${goTo(config, "accept")}`,
    );
  }

  return ok(team);
}

export async function rescindInvite(
  stores: BazaarStores,
  config: ServerConfig,
  email: EmailHandler,
  teamId: string,
  actorId: string,
  targetUserId: string,
): MembershipResult {
  const teamResult = await fetchTeam(stores, teamId);
  if (!teamResult.success) return teamResult;
  const team = teamResult.value;

  const immutableErr = checkNotPrimaryUser(team);
  if (immutableErr) return mErr(immutableErr.status, immutableErr.message);

  if (!isAdmin(team, actorId)) {
    return mErr(400, "Only team admins can rescind invites");
  }

  const i = team.invites.indexOf(targetUserId);
  if (i < 0) return mErr(404, "Invite does not exist");
  team.invites.splice(i, 1);

  const saveErr = await saveTeam(stores, config, team);
  if (saveErr) return mErr(saveErr.status, saveErr.message);

  return ok(team);
}

/**
 * `team`, with `userId` in its `members`, may take them: the org takes
 * another person for its primary team, a place in the primary team for any
 * other.
 */
async function admit(
  stores: BazaarStores,
  config: ServerConfig,
  team: TeamRecord,
  userId: string,
): Promise<ReturnType<typeof mErr> | null> {
  if (!team.primary) {
    if (team.ownerType !== "org") return null;
    const joinErr = await joinPrimaryTeam(stores, config, team.ownerId, userId);
    return joinErr ? mErr(joinErr.status, joinErr.message) : null;
  }
  const orgResult = await stores.orgs.getById(team.ownerId);
  if (!orgResult.success) return mErr(500, orgResult.error.message);
  if (!orgResult.value) return mErr(404, "Team org does not exist");
  const org = orgResult.value;
  const refusal = limits().memberRefusal(org);
  if (refusal != null) return mErr(400, refusal);
  return null;
}

export async function acceptInvite(
  stores: BazaarStores,
  config: ServerConfig,
  email: EmailHandler,
  teamId: string,
  userId: string,
): MembershipResult {
  const teamResult = await fetchTeam(stores, teamId);
  if (!teamResult.success) return teamResult;
  const team = teamResult.value;

  const immutableErr = checkNotPrimaryUser(team);
  if (immutableErr) return mErr(immutableErr.status, immutableErr.message);

  const i = team.invites.indexOf(userId);
  if (i < 0) return mErr(400, "User is not invited");
  team.members.push(userId);
  team.invites.splice(i, 1);

  const refusal = await admit(stores, config, team, userId);
  if (refusal) return refusal;

  const saveErr = await saveTeam(stores, config, team);
  if (saveErr) return mErr(saveErr.status, saveErr.message);

  return ok(team);
}

export async function requestMembership(
  stores: BazaarStores,
  config: ServerConfig,
  email: EmailHandler,
  teamId: string,
  userId: string,
): MembershipResult {
  const teamResult = await fetchTeam(stores, teamId);
  if (!teamResult.success) return teamResult;
  const team = teamResult.value;

  const immutableErr = checkNotPrimaryUser(team);
  if (immutableErr) return mErr(immutableErr.status, immutableErr.message);

  if (isAdmin(team, userId)) return mErr(400, "Already an admin");
  if (team.members.includes(userId)) return mErr(400, "Already a member");

  if (team.requests.includes(userId)) {
    // Already requested
    return ok(team);
  }

  const i = team.invites.indexOf(userId);
  if (i > -1) {
    // User invited so lets add them
    team.members.push(userId);
    team.invites.splice(i, 1);
    const refusal = await admit(stores, config, team, userId);
    if (refusal) return refusal;
  } else {
    team.requests.push(userId);
  }

  const saveErr = await saveTeam(stores, config, team);
  if (saveErr) return mErr(saveErr.status, saveErr.message);

  // Email notifications to admins (best-effort)
  const orgResult = await stores.orgs.getById(team.ownerId);
  const org = orgResult.success ? orgResult.value : null;
  const userResult = await stores.users.getById(userId);
  const user = userResult.success ? userResult.value : null;
  if (org && user) {
    const adminsResult = await stores.users.getMany(team.admins);
    for (const admin of adminsResult.success
      ? adminsResult.value.values()
      : []) {
      void sendEmail(
        email,
        admin.email,
        "Request to join organization",
        `${user.name} (${user.handle}) asks to join ${org.name} (${org.handle}).\n${goTo(config, "approve")}`,
      );
    }
  }

  return ok(team);
}

export async function acceptRequest(
  stores: BazaarStores,
  config: ServerConfig,
  email: EmailHandler,
  teamId: string,
  actorId: string,
  targetUserId: string,
): MembershipResult {
  const teamResult = await fetchTeam(stores, teamId);
  if (!teamResult.success) return teamResult;
  const team = teamResult.value;

  const immutableErr = checkNotPrimaryUser(team);
  if (immutableErr) return mErr(immutableErr.status, immutableErr.message);

  if (!team.admins.includes(actorId)) {
    return mErr(400, "Only team admins can accept requests");
  }

  if (team.admins.includes(targetUserId)) return mErr(400, "Already an admin");
  if (team.members.includes(targetUserId)) return mErr(400, "Already a member");

  const i = team.requests.indexOf(targetUserId);
  if (i < 0) return mErr(400, "User has not requested membership");
  team.members.push(targetUserId);
  team.requests.splice(i, 1);

  // Handle org membership; a user's team has none
  let org: Organization | null = null;
  if (team.ownerType === "org") {
    const orgResult = await stores.orgs.getById(team.ownerId);
    if (!orgResult.success) return mErr(500, orgResult.error.message);
    if (!orgResult.value) return mErr(404, "Team org does not exist");
    org = orgResult.value;
  }

  const refusal = await admit(stores, config, team, targetUserId);
  if (refusal) return refusal;

  // Notify requester (best-effort)
  const userResult = await stores.users.getById(targetUserId);
  const user = userResult.success ? userResult.value : null;
  if (user) {
    void sendEmail(
      email,
      user.email,
      org != null ? "Accepted to join organization" : "Accepted to join team",
      org != null
        ? `Your request to join ${org.name} (${org.handle}) has been accepted.`
        : `Your request to join ${team.name} has been accepted.`,
    );
  }

  const saveErr = await saveTeam(stores, config, team);
  if (saveErr) return mErr(saveErr.status, saveErr.message);

  return ok(team);
}

export async function removeMember(
  stores: BazaarStores,
  config: ServerConfig,
  email: EmailHandler,
  teamId: string,
  actorId: string,
  targetUserId: string,
): MembershipResult {
  const teamResult = await fetchTeam(stores, teamId);
  if (!teamResult.success) return teamResult;
  const team = teamResult.value;

  const immutableErr = checkNotPrimaryUser(team);
  if (immutableErr) return mErr(immutableErr.status, immutableErr.message);

  if (!isAdmin(team, actorId)) {
    return mErr(400, "Only team admins can remove members");
  }

  const i = team.members.indexOf(targetUserId);
  if (i < 0) return mErr(400, "Not a member");
  if (team.primary && team.ownerType === "org") {
    const leaveErr = await leaveOrgTeams(
      stores,
      config,
      team,
      targetUserId,
      false,
    );
    if (leaveErr) return mErr(leaveErr.status, leaveErr.message);
  }
  team.members.splice(i, 1);

  const saveErr = await saveTeam(stores, config, team);
  if (saveErr) return mErr(saveErr.status, saveErr.message);

  return ok(team);
}

export async function leaveMembership(
  stores: BazaarStores,
  config: ServerConfig,
  email: EmailHandler,
  teamId: string,
  userId: string,
): MembershipResult {
  const teamResult = await fetchTeam(stores, teamId);
  if (!teamResult.success) return teamResult;
  const team = teamResult.value;

  const immutableErr = checkNotPrimaryUser(team);
  if (immutableErr) return mErr(immutableErr.status, immutableErr.message);

  const i = team.members.indexOf(userId);
  if (i < 0) return mErr(400, "User is not member");
  if (team.primary && team.ownerType === "org") {
    const leaveErr = await leaveOrgTeams(stores, config, team, userId, true);
    if (leaveErr) return mErr(leaveErr.status, leaveErr.message);
  }
  team.members.splice(i, 1);

  const saveErr = await saveTeam(stores, config, team);
  if (saveErr) return mErr(saveErr.status, saveErr.message);

  return ok(team);
}

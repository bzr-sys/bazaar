/**
 * Teams with peers' users. A team is kept, and managed, at the server it
 * was made at. Each peer whose users are in it (admins, members, invites,
 * requests) gets a copy, marked with that server (`home`), so its users'
 * team lists and access checks find it there: `teams.index` puts or
 * replaces the copy, `teams.unindex` takes it out once none of them are.
 * A copy is read only where it is.
 */
import Joi from "joi";
import type { ServerConfig } from "../types/config.ts";
import type { TeamRecord } from "../types/db-records.ts";
import { localStores } from "../bazaar/stores.ts";
import { logger } from "../logger.ts";
import { callPeer, idHolder, isPeer, type TakeCall } from "./peer.ts";
import { notYourOwnerMessage } from "./grants.ts";
import { userIdPattern } from "./login.ts";

const log = logger.child({ module: "peer" });

export const teamElsewhereMessage =
  "This team is kept at another server: manage it there";
export const notATeamMessage = "Not a team by this server's rules";
/** A peer's user makes teams at their home */
export const teamsAtHomeMessage =
  "Your account is on another server: make teams there";

const involved = (team?: Partial<TeamRecord> | null): string[] =>
  team == null
    ? []
    : [
        ...(team.admins ?? []),
        ...(team.members ?? []),
        ...(team.invites ?? []),
        ...(team.requests ?? []),
      ];

/** The homes of the peers' users in `ids` */
async function homesOf(
  config: ServerConfig,
  ids: string[],
): Promise<Set<string>> {
  const homes = new Set<string>();
  const users = localStores(config.stores).users;
  for (const id of new Set(ids)) {
    const user = await users.getById(id);
    if (user.success && user.value?.home != null) homes.add(user.value.home);
  }
  return homes;
}

/** Told again this often, until each peer has taken its copy */
export const RETRY_COPY_MS = 5 * 60 * 1000;

/**
 * Bring the copies of a team of this server's in line with who is in it:
 * at each peer whose users are in it now, and out of those whose users
 * were (`before`) and aren't. A peer that doesn't take it is told again
 * (`copyTo`, `retryCopies`): until then its copy may be behind
 */
export async function copyTeam(
  config: ServerConfig,
  team: TeamRecord,
  before?: Partial<TeamRecord> | null,
): Promise<void> {
  if (config.acceptsPeer == null || team.home != null) return;
  const now = await homesOf(config, involved(team));
  const then = await homesOf(config, involved(before));
  const owed = new Set(team.copyTo ?? []);
  const {
    home: _home,
    copyTo: _copyTo,
    copyWanted: _copyWanted,
    ...copy
  } = team;
  const failed: string[] = [];
  for (const peer of new Set([...now, ...then, ...owed])) {
    const told = now.has(peer)
      ? await callPeer(config, peer, "teams.index", { team: copy })
      : await callPeer(config, peer, "teams.unindex", { teamId: team.id });
    if (!told.success) {
      failed.push(peer);
      log.warn({ peer, team: team.id, error: told.error }, "Copy not told");
    }
  }
  if (failed.length === 0 && owed.size === 0) return;
  const saved = await localStores(config.stores).teams.update({
    id: team.id,
    copyTo: failed,
    copyWanted: failed.length > 0,
  });
  if (!saved.success) {
    log.warn({ team: team.id, error: saved.error }, "Copies owed not kept");
  }
}

/** Tell the peers whose copies are behind again */
export async function retryCopies(config: ServerConfig): Promise<void> {
  const owed = await localStores(config.stores).teams.getAll({
    filter: { copyWanted: true },
  });
  if (!owed.success) return;
  for (const team of owed.value) await copyTeam(config, team);
}

/** Whether `ids` hold a user of this server's (not a peer's) */
async function holdsOwnUser(
  config: ServerConfig,
  ids: string[],
): Promise<boolean> {
  const users = localStores(config.stores).users;
  for (const id of new Set(ids)) {
    const user = await users.getById(id);
    if (user.success && user.value != null && user.value.home == null) {
      return true;
    }
  }
  return false;
}

/** The calls a peer makes for copies of its teams here */
export function teamCalls(config: ServerConfig) {
  const local = () => localStores(config.stores);
  const ids = Joi.array().items(Joi.string()).max(10_000).default([]);
  const teamSchema = Joi.object({
    id: Joi.string().required(),
    name: Joi.string().allow("").max(200).required(),
    ownerType: Joi.string().valid("user", "org").required(),
    ownerId: Joi.string().required(),
    primary: Joi.boolean().required(),
    kind: Joi.string().valid("app"),
    admins: ids,
    members: ids,
    invites: ids,
    requests: ids,
    createdAt: Joi.string().required(),
  }).unknown(true);

  /** Whether `teamId` is free here, or the caller's copy */
  async function theirs(
    peer: string,
    teamId: string,
  ): Promise<true | { status: number; body: { error: string } }> {
    const holder = await idHolder(config, teamId);
    if (!holder.success) {
      return { status: 500, body: { error: holder.error.message } };
    }
    if (
      holder.value != null &&
      (holder.value.kind !== "team" || holder.value.home !== peer)
    ) {
      return { status: 403, body: { error: notYourOwnerMessage } };
    }
    return true;
  }

  return (take: TakeCall) => {
    take<{ team: TeamRecord }>(
      "teams.index",
      Joi.object({ team: teamSchema.required() }),
      (peer) => isPeer(config, peer),
      async (peer, { team }) => {
        // IDs name DBs: UUIDs, as this server's
        if (!userIdPattern.test(team.id) || !userIdPattern.test(team.ownerId)) {
          return { status: 400, body: { error: notATeamMessage } };
        }
        const free = await theirs(peer, team.id);
        if (free !== true) return free;
        // Owned by the caller's users or orgs, or ones unknown here
        const owner = await idHolder(config, team.ownerId);
        if (!owner.success) {
          return { status: 500, body: { error: owner.error.message } };
        }
        if (owner.value != null && owner.value.home !== peer) {
          return { status: 403, body: { error: notYourOwnerMessage } };
        }
        // Only for this server's users
        if (!(await holdsOwnUser(config, involved(team)))) {
          return {
            status: 404,
            body: { error: "None of its people are here" },
          };
        }
        const copy: TeamRecord = {
          id: team.id,
          name: team.name,
          ownerType: team.ownerType,
          ownerId: team.ownerId,
          primary: team.primary,
          ...(team.kind != null && { kind: team.kind }),
          admins: team.admins,
          members: team.members,
          invites: team.invites,
          requests: team.requests,
          createdAt: team.createdAt,
          home: peer,
        };
        const had = await local().teams.getById(team.id);
        if (!had.success) {
          return { status: 500, body: { error: had.error.message } };
        }
        const saved =
          had.value == null
            ? await local().teams.insert(copy)
            : await local().teams.update(copy);
        if (!saved.success) {
          return { status: 500, body: { error: saved.error.message } };
        }
        return { status: 200, body: {} };
      },
    );

    take<{ teamId: string }>(
      "teams.unindex",
      Joi.object({ teamId: Joi.string().required() }),
      (peer) => isPeer(config, peer),
      async (peer, { teamId }) => {
        const free = await theirs(peer, teamId);
        if (free !== true) return free;
        const deleted = await local().teams.delete(teamId);
        if (!deleted.success && deleted.error.type !== "COLLECTION_NOT_FOUND") {
          return { status: 500, body: { error: deleted.error.message } };
        }
        return { status: 200, body: {} };
      },
    );
  };
}

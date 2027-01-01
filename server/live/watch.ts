/**
 * Watches this server's teams, orgs and purchases: whoever a written row
 * concerns hears of it (`usersChanged`). Every writer is covered: the
 * dashboard, the API, and a deployment's own, e.g. where purchases are paid.
 */
import type { ServerConfig } from "../types/config.ts";
import type {
  Organization,
  PurchaseRecord,
  TeamRecord,
} from "../types/db-records.ts";
import type { SubscriptionChange, SubscriptionCursor } from "../types/api.ts";
import { localStores } from "../bazaar/stores.ts";
import { usersChanged } from "./changes.ts";
import type { Result } from "../types/result.ts";
import type { DbError } from "../types/db-error.ts";
import { logger } from "../logger.ts";

type Row<T> = T | null;

function people(team: Row<TeamRecord>): string[] {
  return team == null ? [] : [...team.admins, ...team.members];
}

/** Storage counts, rewritten by the periodic count: not worth telling anyone */
const counted = /UsedBytes$/;

/** Whether the row changed besides its storage counts */
export function changedBesidesCounts(
  oldRow: Record<string, unknown> | null,
  newRow: Record<string, unknown> | null,
): boolean {
  if (oldRow == null || newRow == null) return oldRow !== newRow;
  const keys = new Set([...Object.keys(oldRow), ...Object.keys(newRow)]);
  for (const key of keys) {
    if (counted.test(key)) continue;
    if (JSON.stringify(oldRow[key]) !== JSON.stringify(newRow[key]))
      return true;
  }
  return false;
}

/** Those in the team before or after, and those whose membership moved */
export function teamChange(
  oldTeam: Row<TeamRecord>,
  newTeam: Row<TeamRecord>,
): { everyone: string[]; moved: string[] } {
  const before = new Set(people(oldTeam));
  const after = new Set(people(newTeam));
  const everyone = [...new Set([...before, ...after])];
  const role = (team: Row<TeamRecord>, id: string) =>
    team?.admins.includes(id) === true
      ? "admin"
      : team?.members.includes(id) === true
        ? "member"
        : null;
  const moved = everyone.filter(
    (id) => role(oldTeam, id) !== role(newTeam, id),
  );
  return { everyone, moved };
}

/** Starts watching; returns the function that stops it */
export async function watchAccounts(config: ServerConfig): Promise<() => void> {
  const local = localStores(config.stores);
  const cursors: SubscriptionCursor[] = [];

  const watch = async <T>(
    name: string,
    subscribe: () => Promise<Result<SubscriptionCursor, DbError>>,
    onChange: (oldRow: Row<T>, newRow: Row<T>) => Promise<void> | void,
  ) => {
    const cursor = await subscribe();
    if (!cursor.success) {
      logger.warn({ table: name }, "Couldn't watch for account changes");
      return;
    }
    cursors.push(cursor.value);
    cursor.value.each((e, change: SubscriptionChange) => {
      if (e != null || change == null) return;
      void Promise.resolve(
        onChange(change.oldDoc as Row<T>, change.newDoc as Row<T>),
      ).catch(() => undefined);
    });
  };

  await watch<TeamRecord>(
    "teams",
    () => local.teams.subscribeAll(),
    (oldTeam, newTeam) => {
      if (!changedBesidesCounts(oldTeam as never, newTeam as never)) return;
      const { everyone, moved } = teamChange(oldTeam, newTeam);
      usersChanged(config, { userIds: everyone, what: ["orgs"] });
      usersChanged(config, { userIds: moved, what: ["access"] });
    },
  );
  await watch<Organization>(
    "orgs",
    () => local.orgs.subscribeAll(),
    async (oldOrg, newOrg) => {
      if (!changedBesidesCounts(oldOrg as never, newOrg as never)) return;
      const id = (newOrg ?? oldOrg)!.id;
      // An org's people are its primary team's, whose ID is the org's
      const team = await local.teams.getById(id);
      const members = team.success ? people(team.value ?? null) : [];
      const admins = [...(oldOrg?.admins ?? []), ...(newOrg?.admins ?? [])];
      usersChanged(config, {
        userIds: [...new Set([...members, ...admins])],
        what: ["orgs"],
      });
    },
  );
  await watch<PurchaseRecord>(
    "purchases",
    () => local.purchases.subscribeAll(),
    (oldPurchase, newPurchase) => {
      const buyers = [oldPurchase?.buyerId, newPurchase?.buyerId].filter(
        (id): id is string => id != null,
      );
      usersChanged(config, {
        userIds: [...new Set(buyers)],
        what: ["purchases", "access"],
      });
    },
  );

  return () => {
    for (const cursor of cursors) cursor.close();
  };
}

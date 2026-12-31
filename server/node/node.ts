/**
 * A data node: a server that keeps app DBs and files of the owners its main
 * server places on it (`getDataLocation` there names the node's URL), and
 * nothing else. Accounts, teams, grants and notifications stay on main. The
 * node serves only the context API, to server tokens main issued for it.
 *
 * What the node needs of main it asks by signed calls (node/calls.ts), each
 * answer kept 30 s:
 *
 * - `owner`: the team record of an owner placed here; none for others
 * - `access`: a user's teams and their purchases in the app, for an owner
 *   placed here whose DB they open, given that user's server token for this
 *   node as proof
 * - `grant`/`ungrant`: a permission given or taken here goes into the
 *   grantee's index on main, which notifies
 * - `sizes`: what each owner's DBs and files take here, every hour
 */
import { matchFilter } from "../db/filter/filter.ts";
import { getOwnerIdFromDb } from "../db/names.ts";
import type { AppData, PermissionRef } from "../appdata/index.ts";
import type { Route } from "../bazaar/partition.ts";
import type { DbError } from "../types/db-error.ts";
import type {
  PermissionRecord,
  PurchaseRecord,
  TeamRecord,
} from "../types/db-records.ts";
import { err, ok, type Result } from "../types/result.ts";
import { serverId, type ServerKey } from "../oauth2/signed.ts";
import type { ServerConfig } from "../types/config.ts";
import { ErrorTypes } from "../errors/api.ts";
import type { ApiError } from "../types/api.ts";
import { measureDb } from "../utils/space.ts";
import { askingFor } from "./asking-for.ts";
import express from "express";
import Joi from "joi";
import {
  sendCall,
  verifyCall,
  type CallArgs,
  type CallRefusal,
} from "./calls.ts";
import type { SharingNotification } from "@bzr/bazaar-types";

/** How long an answer of main is kept */
export const NODE_CACHE_MS = 30_000;
/** How often the node tells main what its owners' data takes */
export const SIZES_EVERY_MS = 60 * 60_000;

export const notOnNodeMessage = (what: string) =>
  `A data node doesn't keep ${what}: ask the main server`;
export const noTokenMessage =
  "No server token of this user here: connect again";
const noOwnerMessage = "A user's teams are asked for only for an owner's DB";

/** The part of a team record a node gets for access checks */
export type MemberTeam = Pick<TeamRecord, "id" | "primary" | "ownerType">;

export interface Access {
  teams: MemberTeam[];
  purchases: PurchaseRecord[];
}

export interface OwnerSizes {
  ownerId: string;
  /** Bytes of the owner's DBs here; null when the backend can't tell */
  db: number | null;
  /** Bytes of the owner's files here */
  files: number;
}

export interface NodeLink {
  /** The main server's URL */
  main: string;
  /** Keep a user's newest server token: calls about them carry it as proof */
  remember(login: {
    userId: string;
    appId: string;
    token: string;
    expiresAt: Date;
  }): void;
  /** The team record of an owner placed on this node; null if not placed here */
  owner(ownerId: string): Promise<Result<TeamRecord | null, DbError>>;
  /** Store calls: those main answers go to main, the rest are refused */
  route: Route;
  /** Put a grant of a permission here into the grantee's index on main */
  grant(args: {
    userId: string;
    appId: string;
    ownerId: string;
    permissionId: string;
    granteeId: string;
    notification?: SharingNotification;
  }): Promise<Result<void, CallRefusal>>;
  /** Take a permission's grants out of the index on main */
  ungrant(args: {
    ownerId: string;
    appId: string;
    permissionId: string;
    granteeId?: string;
  }): Promise<Result<void, CallRefusal>>;
  /** Tell main what each owner's data takes here */
  reportSizes(appData: AppData): Promise<Result<void, CallRefusal>>;
}

const external = (message: string): DbError => ({
  type: "EXTERNAL_ERROR",
  message,
});

export function nodeLink(opts: {
  main: string;
  /** This node's public URL */
  self: () => string | undefined;
  key: ServerKey;
}): NodeLink {
  const { main, key } = opts;
  const call = <T>(name: string, args: CallArgs) => {
    const self = opts.self();
    if (self == null) {
      return Promise.resolve(
        err({ status: 0, message: "This node has no public URL" }),
      ) as Promise<Result<T, CallRefusal>>;
    }
    return sendCall<T>(key, self, main, name, args);
  };

  /** Per user, per app: their newest token */
  const tokens = new Map<string, Map<string, { token: string; exp: number }>>();
  const tokenOf = (userId: string, appId?: string) => {
    const now = Date.now();
    const ofUser = [...(tokens.get(userId)?.entries() ?? [])].filter(
      ([app, t]) => t.exp > now && (appId == null || app === appId),
    );
    return ofUser.sort((a, b) => b[1].exp - a[1].exp)[0];
  };

  const owners = new Map<string, { at: number; team: TeamRecord | null }>();
  const accesses = new Map<string, { at: number; access: Access }>();

  const owner = async (
    ownerId: string,
  ): Promise<Result<TeamRecord | null, DbError>> => {
    const kept = owners.get(ownerId);
    if (kept != null && Date.now() - kept.at < NODE_CACHE_MS) {
      return ok(kept.team);
    }
    const answer = await call<{ team: TeamRecord | null }>("owner", {
      ownerId,
    });
    // Main refuses calls about owners not placed here
    const notHere = !answer.success && answer.error.status === 403;
    if (!answer.success && !notHere) return err(external(answer.error.message));
    const team = answer.success ? answer.value.team : null;
    owners.set(ownerId, { at: Date.now(), team });
    return ok(team);
  };

  /** The user's teams and, for `appId` (else any app they came with), purchases */
  const access = async (
    userId: string,
    appId?: string,
  ): Promise<Result<Access, DbError>> => {
    const held = tokenOf(userId, appId);
    if (held == null) return err(external(noTokenMessage));
    const ownerId = askingFor.getStore();
    if (ownerId == null) return err(external(noOwnerMessage));
    const [app, { token }] = held;
    const cacheKey = `${userId}\n${app}\n${ownerId}`;
    const kept = accesses.get(cacheKey);
    if (kept != null && Date.now() - kept.at < NODE_CACHE_MS) {
      return ok(kept.access);
    }
    const answer = await call<Access>("access", { token, ownerId });
    if (!answer.success) return err(external(answer.error.message));
    accesses.set(cacheKey, { at: Date.now(), access: answer.value });
    return ok(answer.value);
  };

  const route: Route = (ctx, store, method, def) => {
    const name = `${store}.${method}`;
    switch (name) {
      case "teams.getMany":
        return async (...args) => {
          const found = new Map<string, TeamRecord>();
          for (const id of args[0] as string[]) {
            const team = await owner(id);
            if (!team.success) return team;
            if (team.value != null) found.set(id, team.value);
          }
          return ok(found);
        };
      case "teams.memberOf":
        return async (...args) => {
          const got = await access(args[0] as string);
          return got.success ? ok(got.value.teams) : got;
        };
      case "purchases.of":
        return async (...args) => {
          const options = args[1] as { filter?: Record<string, unknown> };
          const appId = options?.filter?.appId;
          const got = await access(
            args[0] as string,
            typeof appId === "string" ? appId : undefined,
          );
          if (!got.success) return got;
          return ok(
            got.value.purchases.filter((p) =>
              matchFilter(
                p as unknown as Record<string, unknown>,
                options?.filter ?? {},
              ),
            ),
          );
        };
    }
    // Built on other methods: those decide
    if (def.at.kind === "local") return (...args) => def.run(ctx, ...args);
    return () => Promise.resolve(err(external(notOnNodeMessage(name))));
  };

  return {
    main,
    remember({ userId, appId, token, expiresAt }) {
      const exp = expiresAt.getTime();
      let ofUser = tokens.get(userId);
      if (ofUser == null) {
        ofUser = new Map();
        tokens.set(userId, ofUser);
      }
      const held = ofUser.get(appId);
      if (held == null || held.exp <= exp) ofUser.set(appId, { token, exp });
      // Expired ones go
      for (const [app, t] of ofUser)
        if (t.exp <= Date.now()) ofUser.delete(app);
    },
    owner,
    route,
    async grant({ userId, appId, notification, ...rest }) {
      const held = tokenOf(userId, appId);
      if (held == null) return err({ status: 401, message: noTokenMessage });
      const answer = await call<object>("grant", {
        token: held[1].token,
        ...rest,
        ...(notification != null && { notification }),
      });
      return answer.success ? ok(undefined) : answer;
    },
    async ungrant(args) {
      const answer = await call<object>("ungrant", { ...args });
      return answer.success ? ok(undefined) : answer;
    },
    async reportSizes(appData) {
      const sizes = new Map<string, OwnerSizes>();
      for (const dbName of await appData.list()) {
        // App DBs only: `{ownerId}_{appId}`
        if (!dbName.includes("_")) continue;
        const measured = await measureDb(appData, dbName);
        if (measured == null) continue;
        const ownerId = getOwnerIdFromDb(dbName);
        const entry = sizes.get(ownerId) ?? { ownerId, db: 0, files: 0 };
        entry.db =
          entry.db == null || measured.db == null
            ? null
            : entry.db + measured.db;
        entry.files += measured.blob;
        sizes.set(ownerId, entry);
      }
      if (sizes.size === 0) return ok(undefined);
      const answer = await call<object>("sizes", {
        owners: [...sizes.values()],
      });
      return answer.success ? ok(undefined) : answer;
    },
  };
}

export const tokensOnlyMessage =
  "This server takes server tokens only: update @bzr/bazaar";
export const notPlacedMessage = "This server doesn't keep this owner's data";
export const ownerElsewhereMessage =
  "Another server keeps this owner's data: open a context for it";
export const dataElsewhereMessage =
  "Your data is on another server: update @bzr/bazaar to reach it";
export const nodeEventMessage = (event: string) =>
  `A data node serves only the context API: ${event} goes to the main server`;

/** Events of the context API: an owner's DB, as a data node serves them */
export const isContextEvent = (event: string): boolean =>
  /^v1:(createContext|releaseContext|refreshToken|collection|collections|table|tables|permissions|groups|files)(:|$)/.test(
    event,
  );

export const linksElsewhereMessage =
  "Links to data on another server aren't supported yet";

/** A link's creation: it opens the owner's DB on this server */
export const isLinkCreate = (event: string): boolean =>
  /^(v1:)?links:create$/.test(event);

/** Calls on an owner's DB (`collection:getAll`, `v1:files:list`, ...) */
export const isDataEvent = (event: string): boolean =>
  /^(v1:)?(collection|collections|table|tables|permissions|groups|files):/.test(
    event,
  );

/** Whether the data of another server's URL `at` is not this server's */
export const elsewhere = (
  config: Pick<ServerConfig, "publicUrl">,
  at: string | undefined,
): boolean => {
  const self = config.publicUrl?.();
  return at != null && (self == null || serverId(at) !== serverId(self));
};

/**
 * Why this server doesn't serve the owner's data (default: the user's own),
 * or null if it does. A data node serves the owners placed on it; another
 * server not a user whose own data is elsewhere (`ownAt`: where, if known).
 */
export async function dataRefusal(
  config: Pick<
    ServerConfig,
    "node" | "publicUrl" | "getDataLocation" | "acceptsPeer"
  >,
  userId: string,
  ownerId: string | undefined,
  ownAt?: string | null,
): Promise<ApiError | null> {
  const owner = ownerId == null || ownerId === "" ? userId : ownerId;
  if (config.node != null) {
    const placed = await config.node.owner(owner);
    if (!placed.success) {
      return { type: ErrorTypes.Unspecified, message: placed.error.message };
    }
    return placed.value == null
      ? { type: ErrorTypes.DatabaseDoesNotExist, message: notPlacedMessage }
      : null;
  }
  if (owner !== userId) {
    // Another owner's data a peer keeps: that peer serves it (peer/)
    if (config.acceptsPeer == null) return null;
    const there = await config.getDataLocation({ ownerId: owner });
    return elsewhere(config, there)
      ? {
          type: ErrorTypes.DatabaseDoesNotExist,
          message: ownerElsewhereMessage,
        }
      : null;
  }
  const at =
    ownAt !== undefined
      ? (ownAt ?? undefined)
      : await config.getDataLocation({ ownerId: userId });
  return elsewhere(config, at)
    ? { type: ErrorTypes.NoPermission, message: dataElsewhereMessage }
    : null;
}

/** The calls a data node takes from its main server */
export function nodeSideRouter(config: ServerConfig): express.Router {
  const router = express.Router();
  router.use(express.json({ limit: "100kb" }));
  const node = config.node!;
  // The permission of a grant main indexed, for the grantee's list
  router.post("/permission", (req, res, next) => {
    void (async () => {
      const self = config.publicUrl?.();
      if (self == null || config.issuerKeys == null) {
        res.status(404).json({ error: "This server takes no calls" });
        return;
      }
      const call = await verifyCall(req.body, {
        self,
        name: "permission",
        keys: config.issuerKeys,
        allowed: async (iss) => iss === serverId(node.main),
      });
      if (!call.success) {
        res.status(call.error.status).json({ error: call.error.message });
        return;
      }
      const ref = permissionRefSchema.validate(call.value.args);
      if (ref.error) {
        res.status(400).json({ error: ref.error.message });
        return;
      }
      const found = await config.appData.localPermission(
        ref.value as PermissionRef,
      );
      if (!found.success) {
        res.status(500).json({ error: found.error.message });
        return;
      }
      res.json({ permission: found.value });
    })().catch(next);
  });
  return router;
}

const permissionRefSchema = Joi.object({
  ownerId: Joi.string().required(),
  appId: Joi.string().required(),
  permissionId: Joi.string().required(),
});

/**
 * The permission of a grant whose owner a data node keeps, asked of the node;
 * null if gone or the node can't say. For grants the owner's server doesn't
 * hold (`grantedPermissions.permission` found none).
 */
export async function permissionOnNode(
  config: ServerConfig,
  ref: PermissionRef,
): Promise<PermissionRecord | null> {
  const self = config.publicUrl?.();
  if (self == null || config.serverKey == null) return null;
  const at = await config.getDataLocation({ ownerId: ref.ownerId });
  if (!elsewhere(config, at)) return null;
  const answer = await sendCall<{ permission: PermissionRecord | null }>(
    config.serverKey,
    self,
    at!,
    "permission",
    { ownerId: ref.ownerId, appId: ref.appId, permissionId: ref.permissionId },
  );
  return answer.success ? answer.value.permission : null;
}

/**
 * Grants to a peer's user, or to a team a peer keeps. A permission stays in
 * its owner's DB; the grantee's list of what they were granted is with the
 * grantee, so at their home. The owner's server indexes it there
 * (`grants.index`, `grants.unindex`), and the home asks it for the
 * permission behind each grant when the grantee lists them
 * (`grants.permission`). The home marks each such grant with the server
 * that keeps the owner's data (`server`).
 */
import Joi from "joi";
import type { ServerConfig } from "../types/config.ts";
import type {
  GrantedPermissionRecord,
  PermissionRecord,
} from "../types/db-records.ts";
import type { PermissionRef } from "../appdata/index.ts";
import type { DbError } from "../types/db-error.ts";
import { err, ok, type Result } from "../types/result.ts";
import { permissionOnNode } from "../node/node.ts";
import { logger } from "../logger.ts";
import {
  callPeer,
  idHolder,
  isPeer,
  peerDataAt,
  type TakeCall,
} from "./peer.ts";
import { noSuchUserMessage } from "./contacts.ts";
import { userIdPattern } from "./login.ts";

const log = logger.child({ module: "peer" });

export const notYourOwnerMessage = "This owner's data isn't on your server";
export const noSuchPermissionMessage = "No such permission";
export const notAnOwnerMessage = "Not an owner by this server's rules";

/** A grant as peers name it */
export type Grant = Pick<
  GrantedPermissionRecord,
  "granteeId" | "ownerId" | "appId" | "permissionId"
>;

const grantSchema = Joi.object({
  granteeId: Joi.string().required(),
  ownerId: Joi.string().required(),
  appId: Joi.string().required(),
  permissionId: Joi.string().required(),
});

/** Index `grant` with its grantee: at their home when a peer keeps them */
export async function indexGrantWith(
  config: ServerConfig,
  grant: Grant,
): Promise<Result<void, DbError>> {
  const home = await peerDataAt(config, grant.granteeId);
  if (home == null) {
    const inserted = await config.stores.grantedPermissions.insert(grant);
    return inserted.success ? ok(undefined) : err(inserted.error);
  }
  const told = await callPeer(config, home, "grants.index", { grant });
  return told.success
    ? ok(undefined)
    : err({
        type: "EXTERNAL_ERROR",
        message: told.error.message,
      });
}

/** Drop `grant` from its grantee's index, wherever it is */
export async function unindexGrantWith(
  config: ServerConfig,
  grant: Grant,
): Promise<Result<void, DbError>> {
  const home = await peerDataAt(config, grant.granteeId);
  if (home == null) {
    const { granteeId, ...of } = grant;
    const deleted = await config.stores.grantedPermissions.deleteOf(
      granteeId,
      of,
    );
    return deleted.success ? ok(undefined) : err(deleted.error);
  }
  // Taken back whether or not the home hears of it: a grant it keeps then
  // finds no permission here (`grants.permission`), and lists nothing
  const told = await callPeer(config, home, "grants.unindex", { grant });
  if (!told.success) {
    log.warn({ home, error: told.error }, "Grant not taken out of the index");
  }
  return ok(undefined);
}

/** The permission behind a grant indexed here by the peer `server` */
export async function permissionAtPeer(
  config: ServerConfig,
  grant: Grant & { server: string },
): Promise<PermissionRecord | null> {
  const { server, granteeId, ownerId, appId, permissionId } = grant;
  const answer = await callPeer<{ permission: PermissionRecord }>(
    config,
    server,
    "grants.permission",
    { grant: { granteeId, ownerId, appId, permissionId } },
  );
  if (!answer.success) {
    if (answer.error.status !== 404) {
      log.warn({ server, error: answer.error }, "Permission not had");
    }
    return null;
  }
  return answer.value.permission;
}

/**
 * The permission a grant indexed here is for: from its owner's app DB, a
 * data node, or the peer that indexed it. Null if gone
 */
export async function grantPermission(
  config: ServerConfig,
  grant: Grant & { server?: string },
): Promise<PermissionRecord | null> {
  if (grant.server != null) {
    return permissionAtPeer(config, { ...grant, server: grant.server });
  }
  const found = await config.stores.grantedPermissions.permission(grant);
  if (!found.success) return null;
  return found.value ?? (await permissionOnNode(config, grant));
}

/** The calls of a peer about grants of its owners' data */
export function grantCalls(config: ServerConfig) {
  /** A user or team of this server, not a peer's */
  async function ownGrantee(id: string): Promise<boolean> {
    const holder = await idHolder(config, id);
    return (
      holder.success &&
      holder.value != null &&
      holder.value.home == null &&
      (holder.value.kind === "user" || holder.value.kind === "team")
    );
  }

  return (take: TakeCall) => {
    take<{ grant: Grant }>(
      "grants.index",
      Joi.object({ grant: grantSchema.required() }),
      (peer) => isPeer(config, peer),
      async (peer, { grant }) => {
        // Owner IDs name DBs: UUIDs, as this server's
        if (!userIdPattern.test(grant.ownerId)) {
          return { status: 400, body: { error: notAnOwnerMessage } };
        }
        if (!(await ownGrantee(grant.granteeId))) {
          return { status: 404, body: { error: noSuchUserMessage } };
        }
        // The owner is the caller's, or one this server doesn't know
        const owner = await idHolder(config, grant.ownerId);
        if (!owner.success) {
          return { status: 500, body: { error: owner.error.message } };
        }
        if (owner.value != null && owner.value.home !== peer) {
          return { status: 403, body: { error: notYourOwnerMessage } };
        }
        const { granteeId, ...of } = grant;
        const had = await config.stores.grantedPermissions.of(granteeId, {
          filter: { ...of, server: peer },
        });
        if (!had.success) {
          return { status: 500, body: { error: had.error.message } };
        }
        if (had.value.length === 0) {
          const inserted = await config.stores.grantedPermissions.insert({
            ...grant,
            server: peer,
          });
          if (!inserted.success) {
            return { status: 500, body: { error: inserted.error.message } };
          }
        }
        return { status: 200, body: {} };
      },
    );

    take<{ grant: Grant }>(
      "grants.unindex",
      Joi.object({ grant: grantSchema.required() }),
      (peer) => isPeer(config, peer),
      async (peer, { grant }) => {
        const { granteeId, ...of } = grant;
        // Only the caller's grants
        const deleted = await config.stores.grantedPermissions.deleteOf(
          granteeId,
          { ...of, server: peer },
        );
        if (!deleted.success) {
          return { status: 500, body: { error: deleted.error.message } };
        }
        return { status: 200, body: {} };
      },
    );

    take<{ grant: Grant }>(
      "grants.permission",
      Joi.object({ grant: grantSchema.required() }),
      (peer) => isPeer(config, peer),
      async (peer, { grant }) => {
        // For the caller's user or team only
        const grantee = await idHolder(config, grant.granteeId);
        if (!grantee.success) {
          return { status: 500, body: { error: grantee.error.message } };
        }
        if (grantee.value?.home !== peer) {
          return { status: 404, body: { error: noSuchPermissionMessage } };
        }
        const ref: PermissionRef = {
          ownerId: grant.ownerId,
          appId: grant.appId,
          permissionId: grant.permissionId,
        };
        // Of an owner here (or on a data node of this server's)
        if ((await peerDataAt(config, ref.ownerId)) != null) {
          return { status: 404, body: { error: noSuchPermissionMessage } };
        }
        const found = await config.stores.grantedPermissions.permission(ref);
        const permission = found.success
          ? (found.value ?? (await permissionOnNode(config, ref)))
          : null;
        if (permission?.granteeId !== grant.granteeId) {
          return { status: 404, body: { error: noSuchPermissionMessage } };
        }
        return { status: 200, body: { permission } };
      },
    );
  };
}

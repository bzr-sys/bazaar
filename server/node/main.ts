/**
 * The main server's side of data nodes (node/node.ts): the calls a node
 * makes (node/calls.ts). A node is the server `getDataLocation` names for an
 * owner; each call is about owners placed on the calling node, or about a
 * user who gave the node a server token for it. Nothing else is answered,
 * and no other server's keys are fetched.
 */
import express from "express";
import Joi from "joi";
import type { ServerConfig } from "../types/config.ts";
import type { PermissionRecord, PurchaseRecord } from "../types/db-records.ts";
import {
  serverId,
  verifyServerToken,
  type ServerTokenClaims,
} from "../oauth2/signed.ts";
import {
  granteeTeam,
  indexGrant,
  notificationSchema,
} from "../api/permissions.ts";
import { ErrorTypes } from "../errors/api.ts";
import { sendCall, verifyCall, type CallArgs } from "./calls.ts";
import { elsewhere, type MemberTeam, type OwnerSizes } from "./node.ts";
import type { PermissionRef } from "../appdata/index.ts";

/** Whether `ownerId`'s data is on `node` */
async function placedOn(
  config: ServerConfig,
  ownerId: unknown,
  node: string,
): Promise<boolean> {
  if (typeof ownerId !== "string" || ownerId === "") return false;
  const at = await config.getDataLocation({ ownerId });
  return at != null && serverId(at) === node;
}

/** A server token this server issued for `node` */
async function userAt(
  config: ServerConfig,
  token: unknown,
  node: string,
): Promise<ServerTokenClaims | null> {
  const self = config.publicUrl?.();
  if (typeof token !== "string" || self == null || !config.issuerKeys) {
    return null;
  }
  const own = serverId(self);
  const verified = await verifyServerToken(token, {
    self: node,
    trusts: (iss) => iss === own,
    keys: config.issuerKeys,
  });
  return verified.success ? verified.value : null;
}

const ownerArgs = Joi.object({ ownerId: Joi.string().required() });
const accessArgs = Joi.object({
  token: Joi.string().required(),
  ownerId: Joi.string().required(),
});
const grantArgs = Joi.object({
  token: Joi.string().required(),
  ownerId: Joi.string().required(),
  permissionId: Joi.string().required(),
  granteeId: Joi.string().required(),
  notification: notificationSchema,
});
const ungrantArgs = Joi.object({
  ownerId: Joi.string().required(),
  appId: Joi.string().required(),
  permissionId: Joi.string().required(),
  granteeId: Joi.string(),
});
const sizesArgs = Joi.object({
  owners: Joi.array()
    .items(
      Joi.object({
        ownerId: Joi.string().required(),
        db: Joi.number().min(0).allow(null).required(),
        files: Joi.number().min(0).required(),
      }),
    )
    .min(1)
    .max(10_000)
    .required(),
});

type Answer = { status: number; body: object };

export function nodeCallsRouter(config: ServerConfig): express.Router {
  const router = express.Router();
  router.use(express.json({ limit: "1mb" }));

  /**
   * Take a call: arguments as `schema` says, the caller allowed by
   * `allowed` (asked before its keys are fetched), answered by `answer`
   */
  const take = <A>(
    name: string,
    schema: Joi.ObjectSchema,
    allowed: (node: string, args: A) => Promise<boolean>,
    answer: (node: string, args: A) => Promise<Answer>,
  ) => {
    router.post(`/${name}`, (req, res, next) => {
      void (async () => {
        const self = config.publicUrl?.();
        if (self == null || config.issuerKeys == null) {
          res.status(404).json({ error: "This server takes no calls" });
          return;
        }
        let args: A | undefined;
        const call = await verifyCall(req.body, {
          self,
          name,
          keys: config.issuerKeys,
          allowed: async (iss: string, raw: CallArgs) => {
            const checked = schema.validate(raw);
            if (checked.error) return false;
            args = checked.value as A;
            return allowed(iss, args);
          },
        });
        if (!call.success) {
          res.status(call.error.status).json({ error: call.error.message });
          return;
        }
        const { status, body } = await answer(call.value.iss, args!);
        res.status(status).json(body);
      })().catch(next);
    });
  };

  const failed = (message: string): Answer => ({
    status: 500,
    body: { error: message },
  });

  // An owner's team record, for the node holding its data
  take<{ ownerId: string }>(
    "owner",
    ownerArgs,
    (node, { ownerId }) => placedOn(config, ownerId, node),
    async (_node, { ownerId }) => {
      const team = await config.stores.teams.getById(ownerId);
      if (!team.success) return failed(team.error.message);
      return { status: 200, body: { team: team.value } };
    },
  );

  // A user's teams and their purchases in the app, for the node holding the
  // owner whose DB they open
  take<{ token: string; ownerId: string }>(
    "access",
    accessArgs,
    async (node, { token, ownerId }) =>
      (await placedOn(config, ownerId, node)) &&
      (await userAt(config, token, node)) != null,
    async (node, { token }) => {
      const user = (await userAt(config, token, node))!;
      const teams = await config.stores.teams.memberOf(user.sub);
      if (!teams.success) return failed(teams.error.message);
      const purchases = await config.stores.purchases.of(user.sub, {
        filter: { appId: user.app },
      });
      if (!purchases.success) return failed(purchases.error.message);
      const body: { teams: MemberTeam[]; purchases: PurchaseRecord[] } = {
        // Not who else is in them
        teams: teams.value.map(({ id, primary, ownerType }) => ({
          id,
          primary,
          ownerType,
        })),
        purchases: purchases.value,
      };
      return { status: 200, body };
    },
  );

  // A permission given on the node: into the grantee's index, and told
  take<{
    token: string;
    ownerId: string;
    permissionId: string;
    granteeId: string;
    notification?: Parameters<typeof indexGrant>[2]["notification"];
  }>(
    "grant",
    grantArgs,
    async (node, { token, ownerId }) =>
      (await placedOn(config, ownerId, node)) &&
      (await userAt(config, token, node)) != null,
    async (node, args) => {
      const user = (await userAt(config, args.token, node))!;
      const grantee = await granteeTeam(config.stores, args.granteeId);
      if (!grantee.success) {
        const missing = grantee.error.type === ErrorTypes.TeamDoesNotExist;
        return {
          status: missing ? 404 : 500,
          body: { error: grantee.error.message },
        };
      }
      const indexed = await indexGrant(config.stores, config, {
        granteeId: args.granteeId,
        grantee: grantee.value,
        ownerId: args.ownerId,
        appId: user.app,
        permissionId: args.permissionId,
        callerId: user.sub,
        notification: args.notification,
      });
      if (!indexed.success) return failed(indexed.error.message);
      return { status: 200, body: {} };
    },
  );

  // A permission taken on the node: its grants out of the index
  take<{
    ownerId: string;
    appId: string;
    permissionId: string;
    granteeId?: string;
  }>(
    "ungrant",
    ungrantArgs,
    (node, { ownerId }) => placedOn(config, ownerId, node),
    async (_node, { granteeId, ...grant }) => {
      const { grantedPermissions } = config.stores;
      const deleted =
        granteeId != null
          ? await grantedPermissions.deleteOf(granteeId, grant)
          : await grantedPermissions.deleteEverywhere(grant);
      if (!deleted.success) return failed(deleted.error.message);
      return { status: 200, body: {} };
    },
  );

  // What the node's owners' data takes there
  take<{ owners: OwnerSizes[] }>(
    "sizes",
    sizesArgs,
    async (node, { owners }) => {
      for (const { ownerId } of owners) {
        if (!(await placedOn(config, ownerId, node))) return false;
      }
      return true;
    },
    async (node, { owners }) => {
      await config.onNodeSizes?.(node, owners);
      return { status: 200, body: {} };
    },
  );

  return router;
}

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

import type { ServerConfig } from "../types/index.ts";
import express from "express";

import { authenticate } from "../middleware/auth.ts";
import { atOwner } from "../middleware/owner.ts";
import {
  acceptInvite,
  acceptRequest,
  promoteAdmin,
  createTeam,
  getMyTeams,
  // getTeam,
  inviteMember,
  demoteAdmin,
  requestMembership,
  rescindInvite,
  removeMember,
  leaveMembership,
} from "../controllers/teams.ts";
import { teamPermissionsRouter } from "./team-permissions.ts";

export const teamRouter = (config: ServerConfig): express.Router => {
  const router = express.Router();
  router.use(authenticate(config));
  router.get("/", getMyTeams(config));
  router.post(
    "/",
    atOwner(config, (req) => (req.body as { ownerId?: unknown })?.ownerId),
    createTeam(config),
  );
  // Everything about one team
  router.use(
    "/:teamId",
    atOwner(config, (req) => req.params.teamId),
  );

  router.put("/:teamId/promoteAdmin", promoteAdmin(config));
  router.put("/:teamId/demoteAdmin", demoteAdmin(config));
  router.put("/:teamId/inviteMember", inviteMember(config));
  router.put("/:teamId/acceptInvite", acceptInvite(config));
  router.put("/:teamId/rescindInvite", rescindInvite(config));
  router.put("/:teamId/requestMembership", requestMembership(config));
  router.put("/:teamId/acceptRequest", acceptRequest(config));
  router.put("/:teamId/removeMember", removeMember(config));
  router.put("/:teamId/leaveMembership", leaveMembership(config));
  router.use("/:teamId/permissions", teamPermissionsRouter(config));

  // Get private and public team info (TODO unused)
  // router.get("/:teamId", getTeam(config)); // Not sure authenticate is needed

  return router;
};

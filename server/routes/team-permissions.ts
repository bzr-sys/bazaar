import type { ServerConfig } from "../types/index.ts";
import express from "express";

import { authenticate } from "../middleware/auth.ts";
import {
  listTeamPermissions,
  listTeamPermissionApps,
  getDefaultTeamPermissions,
  createTeamPermission,
  deleteTeamPermission,
} from "../controllers/team-permissions.ts";

export const teamPermissionsRouter = (config: ServerConfig): express.Router => {
  const router = express.Router({ mergeParams: true });
  router.use(authenticate(config));
  router.get("/", listTeamPermissions(config));
  router.get("/apps", listTeamPermissionApps(config));
  router.get("/defaults", getDefaultTeamPermissions(config));
  router.post("/", createTeamPermission(config));
  router.delete("/:permissionId", deleteTeamPermission(config));
  return router;
};

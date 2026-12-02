import { dbErrorToApiError } from "../errors/api.ts";
import Joi from "joi";
import type { TeamsListPayload } from "../types/payloads.ts";
import { createBazaarHandler } from "./handler-factory.ts";

const teamsListSchema = Joi.object({
  type: Joi.string().valid("org", "user").optional(),
});

export const teamsList = createBazaarHandler<TeamsListPayload>(
  { schema: teamsListSchema, event: "teams:list" },
  async ({ value, socket, stores, callback }) => {
    const getTeamsResult = await stores.teams.involving(socket.userId);
    if (!getTeamsResult.success) {
      callback({
        error: dbErrorToApiError(getTeamsResult.error, "Error listing teams"),
      });
      return;
    }
    // App teams belong to their app, not to the user's team list
    const teams = getTeamsResult.value.filter(
      (t) =>
        t.kind !== "app" &&
        (value.type == null || t.ownerType === value.type) &&
        (t.admins.includes(socket.userId) || t.members.includes(socket.userId)),
    );
    callback({
      data: teams.map((team) => ({
        id: team.id,
        name: team.name,
        ownerType: team.ownerType,
        ownerId: team.ownerId,
        primary: team.primary,
        admins: team.admins,
        members: team.members,
      })),
    });
  },
);

import Joi from "joi";

import { collectionNames } from "../db/names.ts";
import { ErrorTypes, dbErrorToApiError } from "../errors/api.ts";
import type {
  GroupsGetPayload,
  GroupsListPayload,
  GroupsCreatePayload,
  GroupsAddMemberPayload,
  GroupsRemoveMemberPayload,
  GroupsDeletePayload,
} from "../types/payloads.ts";
import { createHandler } from "./handler-factory.ts";

// ---------------------------------------------------------------------------
// Joi schemas
// ---------------------------------------------------------------------------

const groupIdOwnerSchema = Joi.object({
  groupId: Joi.string().required(),
  ownerId: Joi.string(),
});

const ownerOnlySchema = Joi.object({
  ownerId: Joi.string(),
});

const groupsCreateSchema = Joi.object({
  group: Joi.object({
    label: Joi.string().max(30).required(),
    members: Joi.array().items(Joi.string()).min(1),
  }),
  ownerId: Joi.string(),
});

const groupMemberSchema = Joi.object({
  groupId: Joi.string().required(),
  userId: Joi.string().required(),
  ownerId: Joi.string(),
});

// ---------------------------------------------------------------------------
// Shared
// ---------------------------------------------------------------------------

const groupsTarget = { collectionName: collectionNames.groups };

// ---------------------------------------------------------------------------
// Handlers
// ---------------------------------------------------------------------------

export const groupsGet = createHandler<GroupsGetPayload>(
  {
    schema: groupIdOwnerSchema,
    event: "groups:get",
    permissionType: "read",
    permissionTarget: groupsTarget,
  },
  async ({ value, appStores, callback }) => {
    const getResult = await appStores.groups.getById(value.groupId);
    if (!getResult.success) {
      callback({
        error: dbErrorToApiError(getResult.error, "Error getting group"),
      });
      return;
    }
    if (!getResult.value) {
      callback({
        error: { type: ErrorTypes.BadRequest, message: "Group does not exist" },
      });
      return;
    }
    callback({ data: getResult.value });
  },
);

export const groupsList = createHandler<GroupsListPayload>(
  {
    schema: ownerOnlySchema,
    event: "groups:list",
    permissionType: "read",
    permissionTarget: groupsTarget,
  },
  async ({ appStores, callback }) => {
    const listResult = await appStores.groups.getAll();
    if (!listResult.success) {
      callback({
        error: dbErrorToApiError(listResult.error, "Error listing groups"),
      });
      return;
    }
    callback({ data: listResult.value });
  },
);

export const groupsCreate = createHandler<GroupsCreatePayload>(
  {
    schema: groupsCreateSchema,
    event: "groups:create",
    permissionType: "insert",
    permissionTarget: groupsTarget,
  },
  async ({ value, appStores, callback }) => {
    const { group } = value;

    const insertResult = await appStores.groups.insert(group);
    if (!insertResult.success) {
      callback({
        error: dbErrorToApiError(insertResult.error, "Error creating group"),
      });
      return;
    }
    callback({ id: insertResult.value });
  },
);

export const groupsAddMember = createHandler<GroupsAddMemberPayload>(
  {
    schema: groupMemberSchema,
    event: "groups:addMember",
    permissionType: "update",
    permissionTarget: groupsTarget,
  },
  async ({ value, appStores, callback }) => {
    const { groupId, userId } = value;

    const getResult = await appStores.groups.getById(groupId);
    if (!getResult.success) {
      callback({
        error: dbErrorToApiError(getResult.error, "Error getting group"),
      });
      return;
    }
    if (!getResult.value) {
      callback({
        error: { type: ErrorTypes.BadRequest, message: "Group does not exist" },
      });
      return;
    }
    const group = getResult.value;

    if (group.members.includes(userId)) {
      callback({ message: "Already member" });
      return;
    }

    group.members.push(userId);
    const updateResult = await appStores.groups.update(group);
    if (!updateResult.success) {
      callback({
        error: dbErrorToApiError(updateResult.error, "Error updating group"),
      });
      return;
    }
    callback({ message: "Successfully added member" });
  },
);

export const groupsRemoveMember = createHandler<GroupsRemoveMemberPayload>(
  {
    schema: groupMemberSchema,
    event: "groups:removeMember",
    permissionType: "update",
    permissionTarget: groupsTarget,
  },
  async ({ value, appStores, callback }) => {
    const { groupId, userId } = value;

    const getResult = await appStores.groups.getById(groupId);
    if (!getResult.success) {
      callback({
        error: dbErrorToApiError(getResult.error, "Error getting group"),
      });
      return;
    }
    if (!getResult.value) {
      callback({
        error: { type: ErrorTypes.BadRequest, message: "Group does not exist" },
      });
      return;
    }
    const group = getResult.value;

    if (group.members.length < 2) {
      callback({
        error: {
          type: ErrorTypes.BadRequest,
          message: `Group needs at least one member`,
        },
      });
      return;
    }

    const i = group.members.indexOf(userId);
    if (i > -1) {
      group.members.splice(i, 1);
    }

    const updateResult = await appStores.groups.update(group);
    if (!updateResult.success) {
      callback({
        error: dbErrorToApiError(updateResult.error, "Error updating group"),
      });
      return;
    }
    callback({ message: "Successfully removed member" });
  },
);

export const groupsDelete = createHandler<GroupsDeletePayload>(
  {
    schema: groupIdOwnerSchema,
    event: "groups:delete",
    permissionType: "delete",
    permissionTarget: groupsTarget,
  },
  async ({ value, appStores, callback }) => {
    const { groupId } = value;

    const getResult = await appStores.groups.getById(groupId);
    if (!getResult.success) {
      callback({
        error: dbErrorToApiError(getResult.error, "Error getting group"),
      });
      return;
    }
    if (!getResult.value) {
      callback({
        error: { type: ErrorTypes.BadRequest, message: "Group does not exist" },
      });
      return;
    }

    const deleteResult = await appStores.groups.delete(groupId);
    if (!deleteResult.success) {
      callback({
        error: dbErrorToApiError(deleteResult.error, "Error deleting group"),
      });
      return;
    }
    callback({ message: `Group deleted` });
  },
);

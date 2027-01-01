/**
 * The API spec: what socket events, the SDK and dashboard REST routes
 * promise about who may call them. Who may do what in a DB is the
 * permission spec's (perm-spec/rules.ts); here, each route asks it the
 * right question. sdk/test/e2e/api-spec.test.ts checks the socket and SDK
 * rules on a running server, rest.test.ts the REST ones.
 */
import type { Rule } from "../spec/decide.ts";

export const rules = {
  route:
    "A socket event on another owner's DB gets past the permission check exactly when a grant of its access on its target applies (`socketRoutes`)",
  refused: "A refused call changes nothing",
  sdk: "The SDK answers what its socket event answers: the same value, or an error of the same type and message",
  team: "Team routes answer by team, caller and action as the table says, and change the team as their action says",
  shown:
    "REST answers show users and orgs as the permission spec's visible fields say",
  answers:
    "Every REST route answers: looking up what isn't there is a 404 or an empty list",
} as const;

/** Events that check permissions elsewhere, or not in another's DB */
export const notChecked = [
  "`granted_permissions:*`, which check the grantee's own DB (API_INVARIANTS.md → BUG)",
  "`files` uploads and downloads (SDK REST), whose permission check is the same `_files` one",
  "What an allowed call does: the DB spec's",
] as const;

/** Where an event's access is checked: its own collection or table, or a system collection */
export type Target =
  "collection" | "table" | "_meta_db" | "_permissions" | "_groups" | "_files";

/** Each event's access type and target in another owner's DB */
export const socketRoutes: Record<string, [string, Target]> = {
  "collections:create": ["insert", "_meta_db"],
  "collections:drop": ["delete", "_meta_db"],
  "collections:list": ["read", "_meta_db"],
  "collection:getOne": ["read", "collection"],
  "collection:getAll": ["read", "collection"],
  "collection:insertOne": ["insert", "collection"],
  "collection:updateOne": ["update", "collection"],
  "collection:replaceOne": ["update", "collection"],
  "collection:deleteOne": ["delete", "collection"],
  "collection:deleteAll": ["delete", "collection"],
  "collection:subscribeOne": ["read", "collection"],
  "collection:subscribeAll": ["read", "collection"],
  "tables:create": ["insert", "_meta_db"],
  "tables:drop": ["delete", "_meta_db"],
  "tables:list": ["read", "_meta_db"],
  "tables:describe": ["read", "_meta_db"],
  "tables:addColumn": ["update", "_meta_db"],
  "tables:removeColumn": ["update", "_meta_db"],
  "tables:renameColumn": ["update", "_meta_db"],
  "tables:alterColumn": ["update", "_meta_db"],
  "table:getOne": ["read", "table"],
  "table:getAll": ["read", "table"],
  "table:insertOne": ["insert", "table"],
  "table:updateOne": ["update", "table"],
  "table:replaceOne": ["update", "table"],
  "table:deleteOne": ["delete", "table"],
  "table:deleteAll": ["delete", "table"],
  "table:subscribeOne": ["read", "table"],
  "table:subscribeAll": ["read", "table"],
  "files:getMetadata": ["read", "_files"],
  "files:getUrl": ["read", "_files"],
  "files:list": ["read", "_files"],
  "files:updateMetadata": ["update", "_files"],
  "files:delete": ["delete", "_files"],
  "files:subscribePath": ["read", "_files"],
  "permissions:create": ["insert", "_permissions"],
  "permissions:list": ["read", "_permissions"],
  "permissions:delete": ["delete", "_permissions"],
  "permissions:apply": ["read", "_permissions"],
  "links:create": ["insert", "_permissions"],
  "links:list": ["read", "_permissions"],
  "links:delete": ["delete", "_permissions"],
  "links:subscribe": ["read", "_permissions"],
  "groups:get": ["read", "_groups"],
  "groups:list": ["read", "_groups"],
  "groups:create": ["insert", "_groups"],
  "groups:addMember": ["update", "_groups"],
  "groups:removeMember": ["update", "_groups"],
  "groups:delete": ["delete", "_groups"],
};

/**
 * A team route by who calls it. The team: a user's primary team, a team a
 * user owns, an org's team (its org subscribed). The caller: an admin, a
 * member, invited, requested, its owner (a user team's user, an org
 * team's org admin) not in it, or a stranger
 */
export const teamDims = {
  team: ["primaryUser", "userTeam", "orgTeam"],
  caller: ["admin", "member", "invited", "requested", "owner", "stranger"],
  action: [
    "promoteSelf",
    "promoteMember",
    "demoteAdmin",
    "invite",
    "rescind",
    "acceptRequest",
    "remove",
    "acceptInvite",
    "request",
    "leave",
  ],
} as const;

export type TeamOutcome = { ok: true } | { status: number; message: string };
const others = ["member", "invited", "requested", "owner", "stranger"] as const;
const notAdmin = (
  id: string,
  action: (typeof teamDims.action)[number],
  message: string,
  callers: readonly (typeof teamDims.caller)[number][] = others,
): Rule<typeof teamDims, TeamOutcome>[] => [
  {
    id: `${id}`,
    text: `An admin may ${action}`,
    when: {
      team: ["userTeam", "orgTeam"],
      action: [action],
      caller: ["admin"],
    },
    then: { ok: true },
  },
  {
    id: `${id}NotAdmin`,
    text: `Only admins may ${action}`,
    when: { team: ["userTeam", "orgTeam"], action: [action], caller: callers },
    then: { status: 400, message },
  },
];

/**
 * The actions: promote yourself or a member to admin, demote another
 * admin, invite a stranger, rescind an invite, accept a request, remove a
 * member; accept your invite, request to join, leave
 */
export const teamRules: Rule<typeof teamDims, TeamOutcome>[] = [
  {
    id: "primary",
    text: "A user's primary team can't be changed",
    when: { team: ["primaryUser"] },
    then: { status: 400, message: "Team cannot be modified" },
  },
  {
    id: "promoteSelfAdmin",
    text: "An admin is admin already",
    when: {
      team: ["userTeam", "orgTeam"],
      action: ["promoteSelf"],
      caller: ["admin"],
    },
    then: { status: 400, message: "User is already admin" },
  },
  {
    id: "promoteSelfOwner",
    text: "A team's owner may make itself admin",
    when: {
      team: ["userTeam", "orgTeam"],
      action: ["promoteSelf"],
      caller: ["owner"],
    },
    then: { ok: true },
  },
  {
    id: "promoteSelfOthers",
    text: "No one else may make itself admin",
    when: {
      team: ["userTeam", "orgTeam"],
      action: ["promoteSelf"],
      caller: ["member", "invited", "requested", "stranger"],
    },
    then: { status: 400, message: "Only team admins can add other admins" },
  },
  ...notAdmin(
    "promote",
    "promoteMember",
    "Only team admins can add other admins",
  ),
  ...notAdmin(
    "demote",
    "demoteAdmin",
    "Only team admins can remove other admins",
  ),
  ...notAdmin("invite", "invite", "Only team admins can invite members"),
  ...notAdmin("rescind", "rescind", "Only team admins can rescind invites"),
  ...notAdmin(
    "acceptRequest",
    "acceptRequest",
    "Only team admins can accept requests",
  ),
  ...notAdmin("remove", "remove", "Only team admins can remove members"),
  {
    id: "acceptInvite",
    text: "The invited may accept",
    when: {
      team: ["userTeam", "orgTeam"],
      action: ["acceptInvite"],
      caller: ["invited"],
    },
    then: { ok: true },
  },
  {
    id: "acceptInviteNotInvited",
    text: "No one else may accept",
    when: {
      team: ["userTeam", "orgTeam"],
      action: ["acceptInvite"],
      caller: ["admin", "member", "requested", "owner", "stranger"],
    },
    then: { status: 400, message: "User is not invited" },
  },
  {
    id: "requestAdmin",
    text: "An admin can't request to join",
    when: {
      team: ["userTeam", "orgTeam"],
      action: ["request"],
      caller: ["admin"],
    },
    then: { status: 400, message: "Already an admin" },
  },
  {
    id: "requestMember",
    text: "Nor a member",
    when: {
      team: ["userTeam", "orgTeam"],
      action: ["request"],
      caller: ["member"],
    },
    then: { status: 400, message: "Already a member" },
  },
  {
    id: "request",
    text: "Anyone else may: the invited join, a request stands",
    when: {
      team: ["userTeam", "orgTeam"],
      action: ["request"],
      caller: ["invited", "requested", "owner", "stranger"],
    },
    then: { ok: true },
  },
  {
    id: "leave",
    text: "A member may leave",
    when: {
      team: ["userTeam", "orgTeam"],
      action: ["leave"],
      caller: ["member"],
    },
    then: { ok: true },
  },
  {
    id: "leaveNotMember",
    text: "No one else, admins neither: they're demoted first",
    when: {
      team: ["userTeam", "orgTeam"],
      action: ["leave"],
      caller: ["admin", "invited", "requested", "owner", "stranger"],
    },
    then: { status: 400, message: "User is not member" },
  },
];

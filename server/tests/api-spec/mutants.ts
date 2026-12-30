/** Bugs the API spec must catch (spec/mutants.ts) */
import type { Mutant, Run } from "../spec/mutants.ts";

/** The REST half here, the socket and SDK half in the SDK's e2e tests */
export const runs: Run[] = [
  ["npx", ["vitest", "run", "tests/api-spec"], "."],
  [
    "npx",
    [
      "vitest",
      "run",
      "--config",
      "vitest.e2e.config.ts",
      "test/e2e/api-spec.test.ts",
    ],
    "../sdk",
  ],
];

const H = "api/handler-factory.ts";

export const mutants: Mutant[] = [
  [
    "collection:deleteAll asks for update",
    "api/collection.ts",
    '    event: "collection:deleteAll",\n    permissionType: "delete",',
    '    event: "collection:deleteAll",\n    permissionType: "update",',
  ],
  [
    "tables:describe asks for update",
    "api/tables.ts",
    '    event: "tables:describe",\n    permissionType: "read",',
    '    event: "tables:describe",\n    permissionType: "update",',
  ],
  [
    "groups:addMember asks for insert",
    "api/groups.ts",
    '    event: "groups:addMember",\n    permissionType: "update",',
    '    event: "groups:addMember",\n    permissionType: "insert",',
  ],
  [
    "files:delete asks for read",
    "api/files.ts",
    '    event: "files:delete",\n    permissionType: "delete",',
    '    event: "files:delete",\n    permissionType: "read",',
  ],
  [
    "files:getUrl asks for delete",
    "api/files.ts",
    '    event: "files:getUrl",\n    permissionType: "read",',
    '    event: "files:getUrl",\n    permissionType: "delete",',
  ],
  [
    "links:delete asks for read",
    "api/links.ts",
    '      target: { collectionName: collectionNames.permissions },\n      type: "delete",',
    '      target: { collectionName: collectionNames.permissions },\n      type: "read",',
  ],
  [
    "the owner asked for is ignored",
    H,
    "    ownerId: value.ownerId,\n    target,",
    "    ownerId: undefined,\n    target,",
  ],
  [
    "links:create refuses the SDK's empty description",
    "api/links.ts",
    '  description: Joi.string().max(30).allow("").default(""),',
    '  description: Joi.string().max(30).default(""),',
  ],
  [
    "anyone may rescind invites",
    "utils/team-membership.ts",
    '  if (!isAdmin(team, actorId)) {\n    return mErr(400, "Only team admins can rescind invites");',
    '  if (false) {\n    return mErr(400, "Only team admins can rescind invites");',
  ],
  [
    "a member may request to join again",
    "utils/team-membership.ts",
    '  if (team.members.includes(userId)) return mErr(400, "Already a member");',
    "",
  ],
  [
    "/users shows the whole record",
    "controllers/users.ts",
    "      ...ownUser(user, config.extensions?.shown),",
    "      ...user,",
  ],
  [
    "an org shows everything to anyone",
    "controllers/organizations.ts",
    "    res.status(200).send({\n      ...(await orgStorage(stores, org, tier)),\n      ...orgView(org, tier, config.extensions?.shown),\n      primaryTeam: teamFor(team, userId, tier),\n    });",
    "    res.status(200).send({ ...org, primaryTeam: team });",
  ],
  [
    "an org's storage to every viewer",
    "controllers/organizations.ts",
    '  if (tier !== "owner") return {};\n',
    "",
  ],
];

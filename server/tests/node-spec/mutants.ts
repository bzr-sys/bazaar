/**
 * Data nodes (node/): bugs the tests must catch (`pnpm spec:mutants node`).
 */
import type { Mutant, Run } from "../spec/mutants.ts";

export const runs: Run[] = [
  ["npx", ["vitest", "run", "tests/data-node.test.ts"], "."],
];

export const mutants: Mutant[] = [
  [
    "main answers a node about owners placed elsewhere",
    "node/main.ts",
    "return at != null && serverId(at) === node;",
    "return true;",
  ],
  [
    "a call's signature isn't checked",
    "node/calls.ts",
    "    jwt.verify(token, key, {",
    "    jwt.decode(token, {",
  ],
  [
    "main tells any server a user's teams",
    "node/main.ts",
    `    accessArgs,
    async (node, { token, ownerId }) =>
      (await placedOn(config, ownerId, node)) &&
      (await userAt(config, token, node)) != null,`,
    `    accessArgs,
    async (node, { token }) => (await userAt(config, token, node)) != null,`,
  ],
  [
    "main tells a node a user's teams without their token for it",
    "node/main.ts",
    `    accessArgs,
    async (node, { token, ownerId }) =>
      (await placedOn(config, ownerId, node)) &&
      (await userAt(config, token, node)) != null,`,
    `    accessArgs,
    async (node, { ownerId }) => await placedOn(config, ownerId, node),`,
  ],
  [
    "main takes sizes of owners placed elsewhere",
    "node/main.ts",
    "if (!(await placedOn(config, ownerId, node))) return false;",
    "",
  ],
  [
    "a node takes login tokens",
    "middleware/auth.ts",
    "if (where.node != null && !isServerToken(token)) {",
    "if (false) {",
  ],
  [
    "a node serves more than the context API",
    "routes/api.ts",
    "if (isContextEvent(event)) return next();",
    "return next();",
  ],
  [
    "a node serves the accounts REST API",
    "server.ts",
    'if (node == null) app.use("/api/v1", api);',
    'app.use("/api/v1", api);',
  ],
  [
    "a node checks its owners' storage with main's limits",
    "controllers/handler-factory.ts",
    "if (options.checkStorageQuota === true && config.node == null) {",
    "if (options.checkStorageQuota === true) {",
  ],
  [
    "a node serves owners not placed on it",
    "node/node.ts",
    "return placed.value == null",
    "return false",
  ],
  [
    "a node takes main's refusal for an owner as an error",
    "node/node.ts",
    "const notHere = !answer.success && answer.error.status === 403;",
    "const notHere = false;",
  ],
  [
    "a node takes calls from servers other than its main one",
    "node/node.ts",
    "allowed: async (iss) => iss === serverId(node.main),",
    "allowed: async () => true,",
  ],
  [
    "main makes links to a placed user's data",
    "api/handler-factory.ts",
    "config.node != null || isDataEvent(options.event) || link",
    "config.node != null || isDataEvent(options.event)",
  ],
  [
    "main serves a placed user's own data",
    "node/node.ts",
    "? { type: ErrorTypes.NoPermission, message: dataElsewhereMessage }",
    "? null",
  ],
  [
    "a grant on a node isn't indexed on main",
    "api/permissions.ts",
    "if (realGrantee && config.node != null) {",
    "if (false) {",
  ],
  [
    "a grant main refused stays on the node",
    "api/permissions.ts",
    "        // Not indexed: not kept either\n        await appStores.permissions.delete(id);",
    "",
  ],
  [
    "the login doesn't say where the user's data is",
    "controllers/oauth2.ts",
    "...(elsewhere(config, dataAt) && { data_uri: serverId(dataAt!) }),",
    "",
  ],
];

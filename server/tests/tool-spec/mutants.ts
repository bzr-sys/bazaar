/** Bugs the tool spec must catch (spec/mutants.ts): apps chosen, data scopes */
import type { Mutant, Run } from "../spec/mutants.ts";

/** The spec, and the tests of a tool's login: its token, expiry, sockets */
export const runs: Run[] = [
  [
    "npx",
    [
      "vitest",
      "run",
      "tests/tool-spec",
      "tests/tools.test.ts",
      "tests/close-at-expiry.test.ts",
      "tests/oauth2-model.test.ts",
      "tests/logout-everywhere.test.ts",
    ],
    ".",
  ],
];

export const mutants: Mutant[] = [
  [
    "a route's app isn't checked against the grant",
    "middleware/auth.ts",
    "if (appId != null && !reaches(grant.apps, appId)) {",
    "if (false) {",
  ],
  [
    "the app list shows apps the grant leaves out",
    "controllers/apps.ts",
    "const shown = grant ? apps.filter((a) => reaches(grant.apps, a.id)) : apps;",
    "const shown = apps;",
  ],
  [
    "a tool given only some apps creates one",
    "controllers/apps.ts",
    'if (only != null && "only" in only) {',
    "if (false) {",
  ],
  [
    "all-except reaches the excluded",
    "tools/index.ts",
    ": !apps.except.includes(appId);",
    ": true;",
  ],
  [
    "data:read writes",
    "routes/api.ts",
    'if (kind === "write" && socket.readOnly === true) {',
    "if (false) {",
  ],
  [
    "a write event counts as a read",
    "tools/events.ts",
    '"v1:collection:insertOne": "write",',
    '"v1:collection:insertOne": "read",',
  ],
  [
    "an event not for tools goes through",
    "routes/api.ts",
    "if (kind == null) return refuse(toolEventMessage(event));",
    "if (kind == null) return next();",
  ],
  [
    "an open socket outlives its grant",
    "routes/api.ts",
    "if (refusal.value == null) {",
    "if (true) {",
  ],
  [
    "a new socket outlives its grant",
    "middleware/auth.ts",
    "if (refusal.value != null) return next(new Error(refusal.value));",
    "",
  ],
  [
    "the grant check ignores the app",
    "tools/grant-check.ts",
    "    !reaches(grant.apps, appId)\n",
    "    false\n",
  ],
  [
    "a malformed app choice is taken as all",
    "tools/index.ts",
    'if (keys.length !== 1 || (key !== "only" && key !== "except")) return null;',
    'if (keys.length !== 1 || (key !== "only" && key !== "except")) return undefined;',
  ],
  [
    "an ended tool login leaves its own sockets open",
    "controllers/tools.ts",
    "await closeRevoked(config, { userId: login.userId, sessionId: login.id });",
    "",
  ],
  [
    "changing a tool login's apps leaves its own sockets open",
    "controllers/tools.ts",
    "await closeRevoked(config, { userId, sessionId: grant.id });",
    "",
  ],
  [
    "logging out everywhere leaves sockets open",
    "controllers/users.ts",
    "await closeRevoked(config, { userId });",
    "",
  ],
  [
    "a tool's socket isn't checked against its login",
    "middleware/auth.ts",
    "      if (tool) {\n        const refusal = await toolReachRefusal(",
    "      if (false) {\n        const refusal = await toolReachRefusal(",
  ],
  [
    "a tool's socket connects for no app",
    "middleware/auth.ts",
    'if (tool && (typeof auth.appId !== "string" || auth.appId === "")) {',
    "if (false) {",
  ],
  [
    "a tool's socket writes with data:read",
    "middleware/auth.ts",
    'who.readOnly = !login!.scope!.includes("data:write");',
    "who.readOnly = false;",
  ],
  [
    "an app token check takes a tool's login",
    "middleware/auth.ts",
    'if (!tool && login?.kind !== "app") {',
    "if (!tool && login == null) {",
  ],
  [
    "a tool's login isn't extended by use",
    "oauth2/model.ts",
    "const extended = touchSession(sessions, session, idleMs);",
    "const extended = undefined;",
  ],
  [
    "a tool's open socket isn't extended",
    "server.ts",
    "const slides = socket.sessionId != null && socket.serverToken !== true;",
    "const slides = socket.toolGrantId == null && socket.serverToken !== true;",
  ],
  [
    "a run-out tool login still works",
    "oauth2/model.ts",
    "new Date(session.accessTokenExpiresAt).getTime() <= Date.now()",
    "false",
  ],
  [
    "a refresh token gets new tokens",
    "controllers/tools.ts",
    'if (body.grant_type === "refresh_token") {',
    "if (false) {",
  ],
  [
    "logging out everywhere keeps app logins",
    "controllers/users.ts",
    "if (sendResult(res, await stores.sessions.deleteOf(userId)) === null) {",
    "if (false) {",
  ],
  [
    "revoking closes sockets on this server only",
    "controllers/tools.ts",
    "  await closeRevoked(config, { userId: login.userId, sessionId: login.id });",
    "  await config.disconnectRevoked?.({\n    userId: login.userId,\n    sessionId: login.id,\n  });",
  ],
  [
    "the first event on a socket isn't checked",
    "routes/api.ts",
    "let checkedAt = 0;",
    "let checkedAt = Date.now();",
  ],
  [
    "every event asks for the grant",
    "routes/api.ts",
    "if (Date.now() - checkedAt < GRANT_CHECK_MS) return next();",
    "",
  ],
  [
    "a checked socket is never checked again",
    "routes/api.ts",
    "if (Date.now() - checkedAt < GRANT_CHECK_MS) return next();",
    "if (checkedAt > 0) return next();",
  ],
  [
    "a store error closes the socket as a refusal",
    "routes/api.ts",
    "if (!refusal.success) return failed(refusal.error);",
    "if (!refusal.success) return socket.conn.close();",
  ],
  [
    "a store error on connecting isn't marked to try again",
    "middleware/auth.ts",
    'if (!refusal.success) return next(serverSocketError("Internal error"));',
    'if (!refusal.success) return next(new Error("Internal error"));',
  ],
  [
    "a tool notifies by sharing",
    "api/permissions.ts",
    "socket.toolGrantId != null && notifies(notification)",
    "false",
  ],
  [
    "a tool notifies by sharing without createNotification",
    "api/permissions.ts",
    "notifies(notification)",
    "notification?.createNotification",
  ],
  [
    "a tool's file URL doesn't name its grant",
    "api/files.ts",
    "        ...(socket.toolGrantId != null && { grant: socket.toolGrantId }),\n",
    "",
  ],
  [
    "a tool's file URL outlives its grant",
    "middleware/sdk-auth.ts",
    "if (!(await grantHolds(stores, grant, user, app, res))) return;",
    "",
  ],
  [
    "a tool's file URL outlives managing the app",
    "tools/grant-check.ts",
    "return ok(manages.value ? undefined : toolDataMessage);",
    "return ok(undefined);",
  ],
  [
    "socket audit rows don't name the grant",
    "routes/api.ts",
    "metadata: { toolGrantId: bzSocket.toolGrantId },",
    "",
  ],
  [
    "PATCH isn't audited",
    "audit/categories.ts",
    '["POST", "PUT", "PATCH", "DELETE"]',
    '["POST", "PUT", "DELETE"]',
  ],
];

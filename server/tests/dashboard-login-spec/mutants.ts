/**
 * Dashboard logins (oauth2/model.ts, middleware/auth.ts): bugs the tests
 * must catch (`pnpm spec:mutants dashboard-login`).
 */
import type { Mutant, Run } from "../spec/mutants.ts";

export const runs: Run[] = [
  [
    "npx",
    [
      "vitest",
      "run",
      "tests/auth.test.ts",
      "tests/oauth2-model.test.ts",
      "tests/logout-everywhere.test.ts",
      "tests/list-secrets.test.ts",
      "tests/migrate.test.ts",
    ],
    ".",
  ],
];

export const mutants: Mutant[] = [
  [
    "a dashboard token is stored as is",
    "oauth2/model.ts",
    "accessTokenHash: hashSecret(token),",
    "accessTokenHash: token,",
  ],
  [
    "an app's token logs in to the dashboard",
    "middleware/auth.ts",
    '} else if (login?.kind !== "dashboard") {',
    "} else if (login == null) {",
  ],
  [
    "a dashboard token works as an app's",
    "middleware/sdk-auth.ts",
    'if (login?.kind !== "app") {',
    "if (login == null) {",
  ],
  [
    "a run-out dashboard login works",
    "oauth2/model.ts",
    "new Date(session.accessTokenExpiresAt).getTime() <= Date.now()",
    "false",
  ],
  [
    "a dashboard login never slides",
    "oauth2/model.ts",
    "const extended = touchSession(sessions, session, idleMs);",
    "const extended = undefined;",
  ],
  [
    "log out leaves the login",
    "controllers/login.ts",
    "id: req.sessionId!,",
    'id: "none",',
  ],
  [
    "the dashboard's own logins aren't listed",
    "controllers/sessions.ts",
    ".filter((s) => s.clientId == null)",
    '.filter((s) => s.clientId == null && s.appId !== "")',
  ],
  [
    "no login is marked as this one",
    "controllers/sessions.ts",
    "current: session.id === req.sessionId",
    "current: false",
  ],
  [
    "another device's dashboard login can't be ended",
    "controllers/sessions.ts",
    "if (session.clientId != null) {",
    'if (session.clientId != null || session.appId === "") {',
  ],
  [
    "a dashboard login keeps no IP",
    "oauth2/model.ts",
    "    ...(userIp != null && { userIp }),\n",
    "",
  ],
  [
    "tokenVersion stays in the users table",
    "db/lifecycle/migrate.ts",
    'dropColumn(db, collectionNames.users, "tokenVersion")',
    "ok(undefined)",
  ],
];

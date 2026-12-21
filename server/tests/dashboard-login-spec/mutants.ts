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
    "oauth2/model.ts",
    'login.appId !== "" ||',
    "",
  ],
  [
    "a dashboard token works as an app's",
    "oauth2/model.ts",
    'session.appId === "" ||',
    "",
  ],
  [
    "a run-out dashboard login works",
    "oauth2/model.ts",
    "new Date(login.accessTokenExpiresAt).getTime() <= Date.now()",
    "false",
  ],
  [
    "a dashboard login never slides",
    "oauth2/model.ts",
    "touchSession(sessions, login, idleMs);",
    "",
  ],
  [
    "log out leaves the login",
    "controllers/login.ts",
    "id: req.sessionId!,",
    'id: "none",',
  ],
  [
    "the dashboard's own logins are listed as apps'",
    "controllers/sessions.ts",
    '.filter((s) => s.clientId == null && s.appId !== "")',
    ".filter((s) => s.clientId == null)",
  ],
  [
    "tokenVersion stays in the users table",
    "db/lifecycle/migrate.ts",
    'dropColumn(db, collectionNames.users, "tokenVersion")',
    "ok(undefined)",
  ],
];

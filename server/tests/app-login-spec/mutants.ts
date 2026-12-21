/**
 * App logins (controllers/oauth2.ts, oauth2/model.ts): bugs the OAuth tests
 * must catch (`pnpm spec:mutants app-login`).
 */
import type { Mutant, Run } from "../spec/mutants.ts";

export const runs: Run[] = [
  [
    "npx",
    [
      "vitest",
      "run",
      "tests/oauth2.test.ts",
      "tests/oauth2-model.test.ts",
      "tests/auth.test.ts",
    ],
    ".",
  ],
];

export const mutants: Mutant[] = [
  [
    "a code is issued without PKCE S256",
    "controllers/oauth2.ts",
    'body.code_challenge_method !== "S256" ||',
    "",
  ],
  [
    "a code is issued to a redirect URI the app didn't register",
    "controllers/oauth2.ts",
    "!redirectUriMatches(app.redirectUris, redirectUri)",
    "false",
  ],
  [
    "a code is stored as is",
    "controllers/oauth2.ts",
    "authorizationCode: hashSecret(code),",
    "authorizationCode: code,",
  ],
  [
    "a code is swapped without its verifier",
    "controllers/oauth2.ts",
    "verifier == null || s256(verifier) !== auth.codeChallenge",
    "false",
  ],
  [
    "a code is swapped twice",
    "controllers/oauth2.ts",
    "      authorizationCode: null,\n",
    "",
  ],
  [
    "a code is swapped for another app",
    "controllers/oauth2.ts",
    "auth == null || auth.appId !== clientId",
    "auth == null",
  ],
  [
    "a code is swapped after its 5 minutes",
    "controllers/oauth2.ts",
    "new Date(auth.expiresAt).getTime() <= Date.now()",
    "false",
  ],
  [
    "a code is swapped at another redirect URI",
    "controllers/oauth2.ts",
    "body.redirect_uri !== auth.redirectUri",
    "false",
  ],
  [
    "a refresh token is taken",
    "controllers/oauth2.ts",
    'if (body.grant_type === "refresh_token") {',
    "if (false) {",
  ],
  [
    "a run-out app token works",
    "oauth2/model.ts",
    "new Date(session.accessTokenExpiresAt).getTime() <= Date.now()",
    "false",
  ],
  [
    "an app token is looked up as is",
    "oauth2/model.ts",
    "sessions.byAccessTokenHash(hashSecret(token))",
    "sessions.byAccessTokenHash(token)",
  ],
  [
    "an unknown app token connects",
    "middleware/auth.ts",
    "if (found.value == null) return next(new Error(appTokenInvalidMessage));",
    "",
  ],
];

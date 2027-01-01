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
      "tests/app-login-spec/exchange.test.ts",
      "tests/dashboard-csp.test.ts",
      "tests/apps.test.ts",
      "tests/sites.test.ts",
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
    "!redirectUriMatches(app.redirectUris, atSite ?? redirectUri)",
    "false",
  ],
  [
    "a code goes to a preview of another app's site",
    "controllers/sites.ts",
    "if (preview?.[2] !== slug) return null;",
    "if (preview == null) return null;",
  ],
  [
    "an app registers a redirect URI over http off localhost",
    "controllers/apps.ts",
    'secureRedirect(uri) ? uri : helpers.error("string.insecure")',
    "uri",
  ],
  [
    "a code goes over http to a redirect URI stored before the check",
    "controllers/oauth2.ts",
    "if (!secureRedirect(redirectUri)) {",
    "if (false) {",
  ],
  [
    "a token is issued straight to the redirect URI (implicit grant)",
    "controllers/oauth2.ts",
    'if (body.response_type !== "code") {',
    "if (false) {",
  ],
  [
    "an older code still works after a newer one",
    "controllers/oauth2.ts",
    "existing != null",
    "false",
  ],
  [
    "another site may frame the consent page",
    "server.ts",
    'res.setHeader("X-Frame-Options", "DENY");',
    "",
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
    "a grant other than a code is taken",
    "controllers/oauth2.ts",
    'if (body.grant_type !== "authorization_code") {',
    "if (false) {",
  ],
  [
    "a token answer may be cached",
    "controllers/oauth2.ts",
    'res.setHeader("Cache-Control", "no-store");',
    "",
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
    'if (!tool && login?.kind !== "app") {',
    'if (!tool && login != null && login.kind !== "app") {',
  ],
  [
    "an app login stores the scopes it asked for",
    "controllers/oauth2.ts",
    "accessTokenHash: hashSecret(accessToken),",
    'accessTokenHash: hashSecret(accessToken),\n      scope: ["openid", "profile", "email"],',
  ],
];

/**
 * Server tokens (oauth2/signed.ts): bugs the tests must catch
 * (`pnpm spec:mutants server-token`).
 */
import type { Mutant, Run } from "../spec/mutants.ts";

export const runs: Run[] = [
  [
    "npx",
    [
      "vitest",
      "run",
      "tests/server-tokens.test.ts",
      "tests/close-at-expiry.test.ts",
    ],
    ".",
  ],
];

export const mutants: Mutant[] = [
  [
    "a token for another server is taken",
    "oauth2/signed.ts",
    "if (aud !== serverId(opts.self)) {",
    "if (false) {",
  ],
  [
    "a token from any issuer is taken",
    "oauth2/signed.ts",
    "if (!(await opts.trusts(serverId(iss)))) {",
    "if (false) {",
  ],
  [
    "a token's signature isn't checked",
    "oauth2/signed.ts",
    "payload = jwt.verify(token, key, {",
    "payload = jwt.decode(token, {",
  ],
  [
    "a token without both data scopes is taken",
    "oauth2/signed.ts",
    '!scopes.includes("data:read") || !scopes.includes("data:write")',
    "false",
  ],
  [
    "a socket takes a newer token of another login",
    "oauth2/signed.ts",
    "login.sessionId !== socket.sessionId",
    "false",
  ],
  [
    "an unknown key asks the issuer every time",
    "oauth2/signed.ts",
    "(!entry.keys.has(kid) && age > REFETCH_MS)",
    "!entry.keys.has(kid)",
  ],
  [
    "a dashboard login is swapped for a server token",
    "controllers/oauth2.ts",
    'if (login?.kind !== "app") {',
    "if (login == null) {",
  ],
  [
    "a user with an unfinished profile gets a server token",
    "controllers/oauth2.ts",
    `  if (status === "incomplete") {
    return res.status(403).send({ error: profileIncompleteBody });
  }
  // A peer takes it`,
    "  // A peer takes it",
  ],
  [
    "a server token's socket is kept open past its expiry",
    "server.ts",
    "socket.sessionId != null && socket.serverToken !== true",
    "socket.sessionId != null",
  ],
  [
    "a failed ask for keys is asked again by every caller",
    "oauth2/signed.ts",
    "? age > REFETCH_MS || entry.error == null",
    "? true",
  ],
  [
    "a login that ended here isn't remembered",
    "server.ts",
    "    ended.add({ userId, appId, sessionId });\n",
    "",
  ],
  [
    "a token of an ended login is taken",
    "oauth2/signed.ts",
    "if (config.endedLogins?.has(claims) === true) {",
    "if (false) {",
  ],
  [
    "an ended login is forgotten at the next",
    "oauth2/signed.ts",
    "ended = ended.filter((e) => now - e.at <= SERVER_TOKEN_TTL_S * 1000);",
    "ended = [];",
  ],
  [
    "an ended login ends the tokens of every user",
    "oauth2/signed.ts",
    "          e.userId === claims.sub &&\n",
    "",
  ],
  [
    "an ended app ends the user's other apps",
    "oauth2/signed.ts",
    "          (e.appId === undefined || e.appId === claims.app) &&\n",
    "",
  ],
  [
    "an ended login ends the user's other logins",
    "oauth2/signed.ts",
    ": e.sessionId === claims.sid),",
    ": true),",
  ],
  [
    "logging out everywhere refuses the logins after",
    "oauth2/signed.ts",
    "? claims.iat * 1000 <= e.at",
    "? true",
  ],
  [
    "a socket whose login ended while it connected stays open",
    "server.ts",
    "if (ended.has({ sub: s.userId, app: s.appId, sid: s.sessionId!, iat })) {",
    "if (false) {",
  ],
  [
    "a token meant to hold longer than ended logins are kept is taken",
    "oauth2/signed.ts",
    "    payload.exp - payload.iat > SERVER_TOKEN_TTL_S\n",
    "    false\n",
  ],
];

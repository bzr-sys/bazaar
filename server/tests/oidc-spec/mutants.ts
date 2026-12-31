/**
 * OIDC login (controllers/oidc-auth.ts): bugs the tests must catch
 * (`pnpm spec:mutants oidc`).
 */
import type { Mutant, Run } from "../spec/mutants.ts";

export const runs: Run[] = [
  ["npx", ["vitest", "run", "tests/oidc-login.test.ts"], "."],
];

export const mutants: Mutant[] = [
  [
    "the ID token's signature isn't checked",
    "controllers/oidc-auth.ts",
    "      const claims = jwt.verify(idToken, key, {",
    "      const claims = jwt.decode(idToken, {",
  ],
  [
    "an ID token for another client is taken",
    "controllers/oidc-auth.ts",
    "        audience: oidc.clientId,\n",
    "",
  ],
  [
    "an ID token of another issuer is taken",
    "controllers/oidc-auth.ts",
    "        issuer: p.issuer,\n",
    "",
  ],
  [
    "an ID token of another login is taken",
    "controllers/oidc-auth.ts",
    '      if (claims.nonce !== state) throw new Error("ID token nonce mismatch");\n',
    "",
  ],
  [
    "a login started in another browser is finished",
    "controllers/workos-auth.ts",
    "    !secretMatches(loginState(nonce), state)",
    "    false",
  ],
  [
    "an unverified email logs in",
    "controllers/oidc-auth.ts",
    'if (typeof claims.email !== "string" || !verified) {',
    'if (typeof claims.email !== "string") {',
  ],
  [
    "the PKCE verifier isn't sent",
    "controllers/oidc-auth.ts",
    "      code_verifier: nonce,\n",
    "",
  ],
  [
    "Basic client credentials aren't form-encoded",
    "controllers/oidc-auth.ts",
    "  new URLSearchParams({ v }).toString().slice(2);",
    "  encodeURIComponent(v);",
  ],
  [
    "a provider taking the secret only in the form gets it as Basic",
    "controllers/oidc-auth.ts",
    '!methods.includes("client_secret_basic") &&',
    "false &&",
  ],
  [
    "an email_verified sent as a string counts as unverified",
    "controllers/oidc-auth.ts",
    'claims.email_verified === true || claims.email_verified === "true";',
    "claims.email_verified === true;",
  ],
  [
    "an ID token naming no key finds none",
    "controllers/oidc-auth.ts",
    "  return set.keys.size === 1 ? [...set.keys.values()][0] : undefined;",
    "  return undefined;",
  ],
];

/**
 * Peers and the logins between them (peer/): bugs the tests must catch
 * (`pnpm spec:mutants peer`).
 */
import type { Mutant, Run } from "../spec/mutants.ts";

export const runs: Run[] = [
  ["npx", ["vitest", "run", "tests/peer-login.test.ts"], "."],
];

export const mutants: Mutant[] = [
  // Who's a peer
  [
    "a server no one listed is a peer",
    "peer/peer.ts",
    "  return (url) => peers.has(serverId(url));",
    "  return () => true;",
  ],
  [
    "any server registers",
    "peer/peer.ts",
    "    (peer) => isPeer(config, peer),",
    "    () => true,",
  ],
  // This server as its users' OpenID provider
  [
    "a code goes to a server that isn't a registered peer",
    "peer/provider.ts",
    "        !(await isRegistered(config, clientId)) ||\n",
    "",
  ],
  [
    "a code goes back elsewhere than the peer",
    "peer/provider.ts",
    "        !redirectAllowed(clientId, redirectUri)",
    "        false",
  ],
  [
    "it vouches for a peer's user as its own",
    "peer/provider.ts",
    "      if (user.value.home != null) {",
    "      if (false) {",
  ],
  [
    "a server that isn't a registered peer swaps codes",
    "peer/provider.ts",
    "          !(await isRegistered(config, clientId))\n",
    "          false\n",
  ],
  [
    "the client assertion's signature isn't checked",
    "peer/provider.ts",
    "          jwt.verify(assertion, key, {",
    "          jwt.decode(assertion, {",
  ],
  [
    "a client assertion for another server is taken",
    "peer/provider.ts",
    "            audience: [`${iss}/api/v1/peer-login/token`, iss],\n",
    "",
  ],
  [
    "a code for one peer is swapped by another",
    "peer/provider.ts",
    "issuer: iss,\n              audience: client,\n",
    "issuer: iss,\n",
  ],
  [
    "another of its tokens counts as a code",
    "peer/provider.ts",
    "?.header.typ !== codeType) {",
    "?.header.typ === undefined) {",
  ],
  [
    "a code is swapped for another redirect URI",
    "peer/provider.ts",
    "          grant.redirect_uri !== body.redirect_uri ||\n",
    "",
  ],
  [
    "a code is swapped without its PKCE verifier",
    "peer/provider.ts",
    '          createHash("sha256").update(verifier).digest("base64url") !==\n            grant.code_challenge',
    "          false",
  ],
  [
    "a code is swapped twice",
    "peer/provider.ts",
    "        if (!useOnce(grant.jti!, grant.exp!)) {",
    "        if (false) {",
  ],
  // Logging in a peer's user
  [
    "a login starts at a server that isn't a peer",
    "peer/login.ts",
    "      !(await isPeer(config, server))",
    "      false",
  ],
  [
    "a callback for another peer than the browser chose is taken",
    "peer/login.ts",
    "    peerState(peer, nonce) !== state",
    "    false",
  ],
  [
    "the ID token's signature isn't checked",
    "peer/login.ts",
    "      const verified = jwt.verify(tokens.id_token, key, {",
    "      const verified = jwt.decode(tokens.id_token, {",
  ],
  [
    "an ID token for another server is taken",
    "peer/login.ts",
    "        audience: me,\n",
    "",
  ],
  [
    "an ID token of another login is taken",
    "peer/login.ts",
    "      if (verified.nonce !== state)",
    "      if (false)",
  ],
  [
    "a peer's user's ID may be any string",
    "peer/login.ts",
    "    !userIdPattern.test(sub) ||",
    "    false ||",
  ],
  [
    "a peer's user may have a team's or org's ID",
    "peer/login.ts",
    "    if (team.value != null || org.value != null) {",
    "    if (false) {",
  ],
  [
    "a handle against the rules comes in",
    "peer/login.ts",
    "    handle.error != null ||",
    "    false ||",
  ],
  [
    "a peer logs in an account that isn't its user's",
    "peer/login.ts",
    "  if (found.value.home !== user.home) {",
    "  if (false) {",
  ],
  [
    "a peer's user isn't found as one who signed up",
    "bazaar/types.ts",
    "  u.emailVerified || u.home != null;",
    "  u.emailVerified;",
  ],
  [
    "a former peer's users stay logged in",
    "server.ts",
    "    void endFormerPeersLogins(config);\n",
    "",
  ],
];

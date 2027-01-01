/**
 * Peers and the logins between them (peer/): bugs the tests must catch
 * (`pnpm spec:mutants peer`).
 */
import type { Mutant, Run } from "../spec/mutants.ts";

export const runs: Run[] = [
  [
    "npx",
    ["vitest", "run", "tests/peer-login.test.ts", "tests/registry.test.ts"],
    ".",
  ],
];

export const mutants: Mutant[] = [
  // Who's a peer: the registry says (peer/registry.ts)
  [
    "a server the registry suspended is a peer",
    "peer/registry.ts",
    "      asked.value.active === true &&\n",
    "",
  ],
  [
    "a data node is a peer",
    "peer/registry.ts",
    '      asked.value.tier === "backend";',
    "      true;",
  ],
  [
    "the registry is asked each time",
    "peer/registry.ts",
    "    if (known != null && Date.now() - known.at < CACHE_MS) {",
    "    if (false) {",
  ],
  [
    "an unreachable registry ends all peers",
    "peer/registry.ts",
    "      return known?.accepted;",
    "      return false;",
  ],
  [
    "a code the registry refused links it",
    "peer/registry.ts",
    "  if (!joined.success) {\n    return err({",
    "  if (false) {\n    return err({",
  ],
  [
    "a registry at a plain http URL is joined",
    "peer/registry.ts",
    '  if (protocol !== "https:" && !(protocol === "http:" && local)) {',
    "  if (false) {",
  ],
  [
    "a second registry is added to the first",
    "peer/registry.ts",
    "    if (link.id !== url) await config.stores.registry.delete(link.id);\n",
    "",
  ],
  // Users listed at the registry, found through it (peer/registry.ts, peer/login.ts)
  [
    "a peer's users are listed as this server's",
    "peer/registry.ts",
    "  const own = users.filter((u) => u.home == null && u.handle != null);",
    "  const own = users.filter((u) => u.handle != null);",
  ],
  [
    "users not signed up are listed",
    "peer/registry.ts",
    "  const own = users.filter((u) => u.home == null && u.handle != null);",
    "  const own = users.filter((u) => u.home == null);",
  ],
  [
    "users aren't listed when the server joins",
    "peer/registry.ts",
    "  await listUsers({ registry: registryClient(config) }, users.value);\n",
    "",
  ],
  [
    "the registry gets plain emails",
    "peer/registry.ts",
    "emailHash: emailKey(user.email)",
    "emailHash: user.email",
  ],
  [
    "a user who completes their profile isn't listed",
    "controllers/workos-auth.ts",
    "    await listUsers(config, [user]);\n",
    "",
  ],
  [
    "a user who signs up by dev login isn't listed",
    "controllers/workos-auth.ts",
    "    if (listed) await listUsers(config, [user]);\n",
    "",
  ],
  [
    "an account's typed text goes to the registry",
    "peer/login.ts",
    "    emailHash: emailKey(account),",
    "    handle: account,",
  ],
  [
    "a registry that can't say ends peers' users' logins",
    "peer/registry.ts",
    "    if (accepted === false) await endLoginsOf(config, home);",
    "    if (accepted !== true) await endLoginsOf(config, home);",
  ],
  [
    "any URL of a server is asked of the registry",
    "peer/peer.ts",
    "  if (new URL(url).origin !== serverId(url)) return false;",
    "",
  ],
  [
    "a peer names another server's user",
    "peer/login.ts",
    "    if (config.registry != null) {",
    "    if (false) {",
  ],
  [
    "a user isn't listed again as their server vouches for them",
    "peer/provider.ts",
    "        await listUsers(config, [user.value]);\n",
    "",
  ],
  [
    "any server tells of a removal",
    "peer/peer.ts",
    "      return link.success && link.value === caller;",
    "      return true;",
  ],
  [
    "a removed server's calls are taken until the registry is asked again",
    "peer/registry.ts",
    "    answers.set(cacheKey(self, url), { accepted: false, at: Date.now() });\n",
    "",
  ],
  [
    "a removed server's users stay logged in",
    "peer/registry.ts",
    "  await endLoginsOf(config, serverId(url));",
    "",
  ],
  // This server as its users' OpenID provider
  [
    "a code goes to a server that isn't a peer",
    "peer/provider.ts",
    "        !(await isPeer(config, clientId)) ||\n",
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
    "a server that isn't a peer swaps codes",
    "peer/provider.ts",
    "          !(await isPeer(config, clientId))\n",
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
  // A home and the peers it logged its users in at
  [
    "a peer ends or renames someone else's user",
    "peer/peer.ts",
    "  if (found.value.home !== peer) {",
    "  if (false) {",
  ],
  [
    "the home forgets where it logged a user in",
    "peer/provider.ts",
    "        await vouched(config, user.value.id, client);\n",
    "",
  ],
  [
    "logging out everywhere leaves the logins at peers",
    "controllers/users.ts",
    '    void tellPeers(config, userId, "sessions.close", { userId });\n',
    "",
  ],
  [
    "a new name stays at home",
    "controllers/users.ts",
    'void tellPeers(config, userId, "users.update", {',
    'void ("users.update", {',
  ],
  [
    "a peer's user renames themself where they're not at home",
    "controllers/users.ts",
    "    if (me.value?.home != null) {",
    "    if (false) {",
  ],
  [
    "a peer over its limit is answered",
    "node/calls.ts",
    "        if (refusal != null) {",
    "        if (false) {",
  ],
  [
    "a peer that didn't take a user's logins ending isn't asked again",
    "peer/home.ts",
    "          closeWanted: wanted,",
    "          closeWanted: false,",
  ],
  [
    "a peer that took it is asked again and again",
    "peer/home.ts",
    "      await config.stores.vouches.update({ id: vouch.id, closeWanted: false });\n",
    "",
  ],
];

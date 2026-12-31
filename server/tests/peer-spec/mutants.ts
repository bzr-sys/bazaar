/**
 * Peers and the logins between them (peer/): bugs the tests must catch
 * (`pnpm spec:mutants peer`).
 */
import type { Mutant, Run } from "../spec/mutants.ts";

export const runs: Run[] = [
  ["npx", ["vitest", "run", "tests/peer-login.test.ts"], "."],
  ["npx", ["vitest", "run", "tests/peer-home.test.ts"], "."],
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
    "    Joi.object({}),\n    (peer) => isPeer(config, peer),",
    "    Joi.object({}),\n    () => true,",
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
    "    if (team.value != null || org.value != null || app.value != null) {",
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
  // Data and app logins at the user's home
  [
    "a peer's server token is taken for anyone",
    "oauth2/signed.ts",
    "    if (user.value?.home !== claims.iss) {",
    "    if (false) {",
  ],
  [
    "a peer's user logs in to apps here",
    "controllers/oauth2.ts",
    "    if (me.value?.home != null) {",
    "    if (false) {",
  ],
  [
    "a peer's app's code doesn't name the home",
    "controllers/oauth2.ts",
    '      back.searchParams.set("iss", serverId(self));',
    "      void self;",
  ],
  [
    "a server token for a peer without telling it of the user",
    "controllers/oauth2.ts",
    "    const told = await vouchAt(config, login.userId, serverId(audience!));\n    if (!told.success) return refuse(told.error.message, told.error.status);",
    "",
  ],
  [
    "any server is asked for its apps",
    "peer/apps.ts",
    "  if (!(await isPeer(config, server))) {",
    "  if (false) {",
  ],
  [
    "a peer's app may have another owner's ID",
    "peer/apps.ts",
    '    !(holder.value.kind === "peerApp" && holder.value.home === peer)',
    "    false",
  ],
  [
    "data a peer keeps is served here",
    "node/node.ts",
    "    return elsewhere(config, there)",
    "    return false",
  ],
  [
    "a home vouches for a peer's user",
    "peer/home.ts",
    "  if (user.value.home != null) {\n    return err({ status: 403, message: notOwnUserMessage });",
    "  if (false) {\n    return err({ status: 403, message: notOwnUserMessage });",
  ],
  [
    "a peer's app ID isn't a UUID",
    "peer/apps.ts",
    "  if (!userIdPattern.test(appId)) {",
    "  if (false) {",
  ],
  [
    "a peer's app names another app's DBs",
    "peer/apps.ts",
    "    if (apps.value.length > 0 || peerApps.value.length > 0) {",
    "    if (false) {",
  ],
  [
    "anyone keeps a peer's app by looking at it",
    "peer/apps.ts",
    "  if (!keep) return ok(app);\n",
    "",
  ],
  [
    "an owner known only by a grant opens here",
    "peer/peer.ts",
    "  return granted.value.find((g) => g.server != null)?.server;",
    "  return undefined;",
  ],
  [
    "data a peer keeps isn't looked up again",
    "node/node.ts",
    "          type: ErrorTypes.DatabaseDoesNotExist,\n          message: ownerElsewhereMessage,",
    "          type: ErrorTypes.NoPermission,\n          message: ownerElsewhereMessage,",
  ],
  // Social calls
  [
    "a peer writes contacts of another server's user",
    "peer/contacts.ts",
    "    if (mine.value == null || mine.value.home != null) {",
    "    if (mine.value == null) {",
  ],
  [
    "a peer accepts a request no one sent",
    "peer/contacts.ts",
    "        if (copies.value.length === 0) {",
    "        if (false) {",
  ],
  [
    "a peer's user's contacts are served here",
    "middleware/auth.ts",
    "  if (options.atHome === true && userResult.value.home != null) {",
    "  if (false) {",
  ],
  [
    "a notification reaches a peer's user unasked",
    "peer/notifications.ts",
    "        if (!(await reachedBy(config.stores, to, appId, them.value.id))) {",
    "        if (false) {",
  ],
  [
    "a peer indexes grants of an owner it doesn't keep",
    "peer/grants.ts",
    "        if (owner.value != null && owner.value.home !== peer) {",
    "        if (false) {",
  ],
  [
    "a peer indexes grants for another server's user",
    "peer/grants.ts",
    "      holder.value.home == null &&",
    "",
  ],
  [
    "a peer reads a permission granted to another server's user",
    "peer/grants.ts",
    "        if (grantee.value?.home !== peer) {",
    "        if (false) {",
  ],
  [
    "a contact stays when its home doesn't answer",
    "controllers/contacts.ts",
    '      peerLog.warn({ to: other.value.home, error: told.error }, "Not told");',
    "      res.status(502).end();\n      return false;",
  ],
  [
    "a request stays when its sender's home doesn't answer",
    "controllers/connection_requests.ts",
    '        peerLog.warn({ to: sender.value.home, error: told.error }, "Not told");',
    "        res.status(502).end();\n        return;",
  ],
  [
    "a grant stays when its grantee's home doesn't answer",
    "peer/grants.ts",
    '    log.warn({ home, error: told.error }, "Grant not taken out of the index");',
    '    return err({ type: "EXTERNAL_ERROR", message: told.error.message });',
  ],
  [
    "a grant its grantee's home didn't take is kept",
    "api/permissions.ts",
    "        // Not indexed (e.g. a peer's user's home is down): not kept either\n        await appStores.permissions.delete(id);\n",
    "",
  ],
  [
    "a team's grant its grantee's home didn't take is kept",
    "controllers/team-permissions.ts",
    "      if (!indexed.success) {\n        await appStores.permissions.delete(permissionId);",
    "      if (false) {\n        await appStores.permissions.delete(permissionId);",
  ],
  [
    "a peer indexes grants of an owner ID that isn't a UUID",
    "peer/grants.ts",
    "        if (!userIdPattern.test(grant.ownerId)) {",
    "        if (false) {",
  ],
  [
    "a peer copies its team over an owner here",
    "peer/teams.ts",
    '      (holder.value.kind !== "team" || holder.value.home !== peer)',
    "      false",
  ],
  [
    "a peer copies a team none of this server's users are in",
    "peer/teams.ts",
    "        if (!(await holdsOwnUser(config, involved(team)))) {",
    "        if (false) {",
  ],
  [
    "a peer copies a team a user here owns",
    "peer/teams.ts",
    "        if (owner.value != null && owner.value.home !== peer) {",
    "        if (false) {",
  ],
  [
    "a peer copies a team whose IDs aren't UUIDs",
    "peer/teams.ts",
    "        if (!userIdPattern.test(team.id) || !userIdPattern.test(team.ownerId)) {",
    "        if (false) {",
  ],
  [
    "a home that missed a team's copy isn't told again",
    "peer/teams.ts",
    "  if (failed.length === 0 && owed.size === 0) return;",
    "  return;",
  ],
  [
    "a peer's user makes teams here",
    "controllers/teams.ts",
    "      if (user.home != null) {\n        res.status(400).send({ message: teamsAtHomeMessage });",
    "      if (false) {\n        res.status(400).send({ message: teamsAtHomeMessage });",
  ],
  [
    "a copy of a peer's team is managed here",
    "utils/team-membership.ts",
    "  if (result.value.home != null) return mErr(400, teamElsewhereMessage);",
    "",
  ],
  [
    "a peer's user is made an org admin",
    "controllers/organizations.ts",
    "    if (user.home != null) {\n      res.status(400).send({ message: orgAdminsHereMessage });",
    "    if (false) {\n      res.status(400).send({ message: orgAdminsHereMessage });",
  ],
];

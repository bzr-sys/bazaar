/**
 * App logins as a property: random sequences of authorizing, swapping codes
 * and waiting, checked against a small model. The rule: `/oauth2/token`
 * gives a token only for the app's latest code, unused, under 5 minutes old,
 * swapped by the app it's for, at the redirect URI it went to, with its
 * verifier. A code is used up by any swap its own app tries, refused or not.
 */
import * as fc from "fast-check";
import request from "supertest";
import type http from "http";

import { genAuthToken } from "../../controllers/login.ts";
import { APP_CODE_TTL_MS } from "../../controllers/oauth2.ts";
import { collectionNames } from "../../db/names.ts";
import { server } from "../../server.ts";
import { s256 } from "../../tools/index.ts";
import type { ServerConfig } from "../../types/config.ts";
import { unwrap } from "../../types/result.ts";
import { hashSecret } from "../../utils/secret-hash.ts";
import { bazaarDb } from "../helpers/bazaar-db.ts";
import { useTestContextOnce } from "../helpers/context.ts";
import { getDbCases } from "../helpers/db-cases.ts";

const RUNS = Number(process.env.SPEC_RUNS) || 100;
const oauth2Url = "/api/v1/oauth2";

const apps = ["prop-app-a", "prop-app-b"];
const registered = ["https://a.test/cb", "https://b.test/cb"];
const verifiers = [
  "verifier-one-".padEnd(43, "1"),
  "verifier-two-".padEnd(43, "2"),
];
const other = (i: number) => 1 - i;

/** Mostly the honest value, sometimes a wrong one */
const mostly = <T extends string>(honest: T, ...wrong: T[]) =>
  fc.oneof(
    { arbitrary: fc.constant(honest), weight: 8 },
    ...wrong.map((w) => ({ arbitrary: fc.constant(w), weight: 1 })),
  );

const authorizeStep = fc.record({
  kind: fc.constant("authorize" as const),
  app: fc.nat(1),
  /** At the app's URI, with a slash added, or at the other app's */
  uri: mostly("own", "slash", "other"),
  verifier: fc.nat(1),
});
const swapStep = fc.record({
  kind: fc.constant("swap" as const),
  app: fc.nat(1),
  /** The app's latest code, any code given out, or a made-up one */
  code: mostly("latest", "any", "made-up"),
  /** `any`'s pick */
  pick: fc.nat(20),
  client: mostly("own", "other"),
  uri: mostly("own", "slash", "other"),
  verifier: mostly("own", "other", "none"),
});
const waitStep = fc.record({
  kind: fc.constant("wait" as const),
  ms: fc.oneof(
    { arbitrary: fc.nat(60_000), weight: 3 },
    {
      arbitrary: fc.constantFrom(
        APP_CODE_TTL_MS - 1,
        APP_CODE_TTL_MS,
        APP_CODE_TTL_MS + 1,
      ),
      weight: 1,
    },
  ),
});
const steps = fc.array(
  fc.oneof(
    { arbitrary: authorizeStep, weight: 2 },
    { arbitrary: swapStep, weight: 3 },
    { arbitrary: waitStep, weight: 1 },
  ),
  { minLength: 4, maxLength: 16 },
);

interface Issued {
  code: string;
  app: number;
  uri: string;
  verifier: string;
  at: number;
}

for (const { factory, name } of getDbCases()) {
  describe(name, () => {
    describe("App logins (property)", () => {
      const ctx = useTestContextOnce({ factory });
      let http: http.Server;
      let run = 0;
      /** Both outcomes must come up, not only refusals */
      let tokens = 0;
      let refusals = 0;

      beforeAll(async () => {
        const { dbs, serverConfig } = ctx();
        const sc = serverConfig as Record<string, unknown>;
        sc.frontendDir = "./";
        sc.getDataLocation = async () => undefined;
        http = server(serverConfig as unknown as ServerConfig);
        for (const [i, id] of apps.entries()) {
          await bazaarDb(dbs).insertOne(collectionNames.apps, {
            id,
            ownerId: "prop-owner",
            name: id,
            redirectUris: [registered[i]],
            url: registered[i],
          });
        }
      });

      afterAll(() => {
        http?.close();
        vi.useRealTimers();
      });

      it("a token only for the latest, unused, fresh code, at its app, URI and verifier", async () => {
        await fc.assert(
          fc.asyncProperty(steps, async (steps) => {
            const { dbs, serverConfig } = ctx();
            // A user of its own per run: no codes from earlier runs
            run++;
            const userId = `prop-user-${run}`;
            await bazaarDb(dbs).insertOne(collectionNames.users, {
              id: userId,
              name: "Prop",
              handle: `prop_${run}`,
              email: `${userId}@prop.test`,
            });
            const jwt = genAuthToken(userId, serverConfig.jwtPrivateKey);

            vi.useFakeTimers({ toFake: ["Date"] });
            let now = Date.now();
            /** Each app's latest code, until used */
            const pending: (Issued | null)[] = [null, null];
            const issued: Issued[] = [];
            try {
              for (const s of steps) {
                if (s.kind === "wait") {
                  now += s.ms;
                  vi.setSystemTime(now);
                  continue;
                }

                if (s.kind === "authorize") {
                  const uri =
                    s.uri === "own"
                      ? registered[s.app]!
                      : s.uri === "slash"
                        ? `${registered[s.app]}/`
                        : registered[other(s.app)]!;
                  const verifier = verifiers[s.verifier]!;
                  const res = await request(http)
                    .post(`${oauth2Url}/authorize`)
                    .set("Authorization", `Bearer ${jwt}`)
                    .send({
                      client_id: apps[s.app],
                      redirect_uri: uri,
                      response_type: "code",
                      code_challenge: s256(verifier),
                      code_challenge_method: "S256",
                    });
                  if (s.uri === "other") {
                    // Not the app's URI: refused, never sent there
                    expect(res.body.error).toBeDefined();
                    expect(res.body.redirectURL).toBeUndefined();
                    continue;
                  }
                  const code = res.body.data.authorizationCode as string;
                  const back = new URL(res.body.redirectURL);
                  expect(back.searchParams.get("code")).toBe(code);
                  expect(`${back.origin}${back.pathname}`).toBe(uri);
                  const given = { code, app: s.app, uri, verifier, at: now };
                  pending[s.app] = given;
                  issued.push(given);
                  continue;
                }

                // A swap, of a code as it was given out unless changed
                const latest = [...issued]
                  .reverse()
                  .find((i) => i.app === s.app);
                const base =
                  s.code === "latest"
                    ? latest
                    : s.code === "any" && issued.length > 0
                      ? issued[s.pick % issued.length]
                      : undefined;
                const codeApp = base?.app ?? s.app;
                const code = base?.code ?? `made-up-${s.pick}`;
                const client = s.client === "own" ? codeApp : other(codeApp);
                const own = base?.uri ?? registered[codeApp]!;
                const uri =
                  s.uri === "own"
                    ? own
                    : s.uri === "slash"
                      ? own.endsWith("/")
                        ? own.slice(0, -1)
                        : `${own}/`
                      : registered[other(codeApp)]!;
                const ownVerifier = base?.verifier ?? verifiers[0]!;
                const verifier =
                  s.verifier === "own"
                    ? ownVerifier
                    : s.verifier === "other"
                      ? verifiers.find((v) => v !== ownVerifier)
                      : undefined;
                const res = await request(http)
                  .post(`${oauth2Url}/token`)
                  .type("form")
                  .send({
                    grant_type: "authorization_code",
                    code,
                    client_id: apps[client],
                    redirect_uri: uri,
                    ...(verifier != null && { code_verifier: verifier }),
                  });

                // The model
                const p = pending[codeApp];
                let ok = false;
                if (p != null && p.code === code && client === codeApp) {
                  pending[codeApp] = null;
                  ok =
                    now < p.at + APP_CODE_TTL_MS &&
                    uri === p.uri &&
                    verifier === p.verifier;
                }

                if (!ok) {
                  refusals++;
                  expect(res.status).toBe(400);
                  expect(res.body.access_token).toBeUndefined();
                  continue;
                }
                tokens++;
                expect(res.status).toBe(200);
                const token = res.body.access_token as string;
                expect(res.body).toEqual({
                  access_token: token,
                  token_type: "Bearer",
                });
                // A login of this user for the code's app
                const session = unwrap(
                  await dbs.stores.sessions.byAccessTokenHash(
                    hashSecret(token),
                  ),
                );
                expect(session).toMatchObject({ userId, appId: apps[codeApp] });
              }
            } finally {
              vi.useRealTimers();
            }
          }),
          { numRuns: RUNS },
        );
        expect(tokens).toBeGreaterThan(RUNS / 4);
        expect(refusals).toBeGreaterThan(RUNS);
      }, 120_000);
    });
  });
}

import request from "supertest";
import type http from "http";

import { loginToken } from "./helpers/login.ts";
import { server } from "../server.ts";
import { collectionNames } from "../db/names.ts";
import { getDbCases } from "./helpers/db-cases.ts";
import { useTestContextOnce } from "./helpers/context.ts";
import type { ServerConfig } from "../types/config.ts";
import { bazaarDb } from "./helpers/bazaar-db.ts";

for (const { factory, name } of getDbCases()) {
  describe(name, () => {
    /** Users and orgs share one handle namespace, kept by the `handles` table */
    describe("handles over the API", () => {
      const ctx = useTestContextOnce({ factory });
      const api = "/api/v1";
      const onboarding = ["hd-new-1", "hd-new-2", "hd-new-3", "hd-new-4"];
      const adminId = "hd-admin";
      let httpServer: http.Server;

      const jwtFor = async (userId: string) =>
        `Bearer ${await loginToken(ctx().serverConfig.stores, userId)}`;
      const completeProfile = async (userId: string, handle: string) =>
        request(httpServer)
          .post(`${api}/auth/complete-profile`)
          .set("Authorization", await jwtFor(userId))
          .send({ handle, name: "New" });
      const createOrg = async (handle: string) =>
        request(httpServer)
          .post(`${api}/organizations`)
          .set("Authorization", await jwtFor(adminId))
          .send({ handle, name: "Org" });
      const checkHandle = async (handle: string) =>
        (
          await request(httpServer)
            .post(`${api}/auth/check-handle`)
            .send({ handle })
        ).body.valid as boolean;

      beforeAll(async () => {
        const { dbs, serverConfig } = ctx();
        const sc = serverConfig as Record<string, unknown>;
        sc.frontendDir = "./";
        sc.getDataLocation = async () => undefined;
        // Listening once: given a server that isn't, supertest listens and
        // closes it per request, which cuts the other concurrent request off
        httpServer = server(serverConfig as unknown as ServerConfig).listen(0);

        for (const id of onboarding) {
          await bazaarDb(dbs).insertOne(collectionNames.users, {
            id,
            email: `${id}@handles.test`,
          });
        }
        await bazaarDb(dbs).insertOne(collectionNames.users, {
          id: adminId,
          email: "admin@handles.test",
          name: "Admin",
          handle: "hdadmin",
        });
      });

      afterAll(() => {
        httpServer?.close();
      });

      it("gives a handle to one of two users finishing onboarding at once", async () => {
        const [a, b] = await Promise.all([
          completeProfile(onboarding[0]!, "samehandle"),
          completeProfile(onboarding[1]!, "samehandle"),
        ]);
        expect([a.status, b.status].sort()).toEqual([200, 400]);
        const refused = a.status === 400 ? a : b;
        expect(refused.body.message).toBe("Handle is already taken");
        expect(await checkHandle("samehandle")).toBe(false);
      });

      it("refuses an org a user's handle, and a user an org's", async () => {
        unwrap(await completeProfile(onboarding[2]!, "userfirst"));
        const org = await createOrg("userfirst");
        expect(org.status).toBe(400);
        expect(org.body.message).toBe("Please choose a different handle");

        expect((await createOrg("orgfirst")).status).toBe(200);
        const user = await completeProfile(onboarding[3]!, "orgfirst");
        expect(user.status).toBe(400);
        expect(user.body.message).toBe("Handle is already taken");
      });

      it("dev login claims the handle it creates a user with", async () => {
        const devLogin = (email: string) =>
          request(httpServer)
            .post(`${api}/auth/dev-login`)
            .send({ email, handle: "devhandle", name: "Dev" });
        expect((await devLogin("dev1@example.com")).status).toBe(200);
        const second = await devLogin("dev2@example.com");
        expect(second.status).toBe(400);
        expect(second.body.message).toBe("Handle is already taken");
        expect((await createOrg("devhandle")).status).toBe(400);
      });

      it("keeps a user's handle once set", async () => {
        const res = await completeProfile(onboarding[2]!, "renamed");
        expect(res.status).toBe(400);
        expect(res.body.message).toBe("Handle can't be changed");
        expect(await checkHandle("userfirst")).toBe(false);
        expect(await checkHandle("renamed")).toBe(true);
        // Finishing again with the same handle still works
        expect(
          (await completeProfile(onboarding[2]!, "userfirst")).status,
        ).toBe(200);
      });

      it("checks a handle's shape and reserved names", async () => {
        const check = async (handle: string) =>
          (
            await request(httpServer)
              .post(`${api}/auth/check-handle`)
              .send({ handle })
          ).body as { valid: boolean; message: string };
        for (const ok of [
          "ab_cd",
          "a_b_c_d",
          "abc_1234567890",
          "ABc_D",
          "farmbazaar",
          "badminton",
        ]) {
          expect((await check(ok)).valid, ok).toBe(true);
        }
        for (const bad of [
          "_abcd",
          "abcd_",
          "ab__cd",
          "ab-cd",
          "ab cd",
          "abc",
          "abcdefghijklmnop",
          "abcdé",
        ]) {
          const r = await check(bad);
          expect(r.valid, bad).toBe(false);
          expect(r.message, bad).not.toBe("Handle is already taken");
        }
        for (const reserved of [
          "admin",
          "Bazaar",
          "su_pport",
          "a_d_m_i_n",
          "bazaar_shop",
          "bzr_sys",
          "official_bazaar",
          "acme_bzr_help",
          "checkout",
          "trust_safety",
        ]) {
          const r = await check(reserved);
          expect(r.valid, reserved).toBe(false);
          expect(r.message, reserved).toContain("This handle is reserved");
        }
        expect((await completeProfile(onboarding[0]!, "admin")).status).toBe(
          400,
        );
        expect((await createOrg("support")).status).toBe(400);
      });

      it("stores a handle lowercase and finds it in any case", async () => {
        expect((await createOrg("Mixed_Case")).status).toBe(200);
        expect(await checkHandle("mixed_case")).toBe(false);
        for (const h of ["mixed_case", "MIXED_CASE", "Mixed_Case"]) {
          const res = await request(httpServer).get(
            `${api}/profiles/handle/${h}`,
          );
          expect(res.status, h).toBe(200);
          expect(res.body.handle).toBe("mixed_case");
        }
      });

      it("frees an org's handle when creating the org fails", async () => {
        const orgs = ctx().stores.orgs;
        const insert = orgs.insert;
        orgs.insert = () => Promise.reject(new Error("DB is down"));
        try {
          expect((await createOrg("failedorg")).status).toBe(500);
        } finally {
          orgs.insert = insert;
        }
        expect(await checkHandle("failedorg")).toBe(true);
      });
    });

    function unwrap(res: request.Response): request.Response {
      expect(res.status).toBe(200);
      return res;
    }
  });
}

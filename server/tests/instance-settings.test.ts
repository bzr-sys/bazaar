/**
 * What a deployment's env sets: links and senders in emails. New users and
 * orgs are counted, nobody is emailed about them.
 */
import request from "supertest";
import type http from "http";

import { server } from "../server.ts";
import { loginToken } from "./helpers/login.ts";
import { emailSendMessage } from "../api/email.ts";
import { orgsCreatedTotal, usersCreatedTotal } from "../metrics.ts";
import { unwrap } from "../types/result.ts";
import { collectionNames } from "../db/names.ts";
import { fillClaims } from "../bazaar/fill.ts";
import { localStores } from "../bazaar/stores.ts";
import { getDbCases } from "./helpers/db-cases.ts";
import { useTestContext } from "./helpers/context.ts";
import { counted } from "./helpers/metrics.ts";
import {
  seedOrganization,
  seedOrgTeam,
  seedUserWithTeam,
} from "./helpers/seed.ts";
import { envType } from "../utils/names.ts";
import type { ServerConfig } from "../types/config.ts";
import type { SendEmailOptions } from "../email/types.ts";
import type { ApiCallback } from "../types/api.ts";

for (const { factory, name } of getDbCases()) {
  describe(`Instance settings - ${name}`, () => {
    const ctx = useTestContext({ factory });
    const ana = "ana-instance";
    const ben = "ben-instance";
    const orgId = "org-instance";
    let app: http.Server | undefined;
    let mails: { to: string; subject: string; text: string }[];
    let userMails: SendEmailOptions[];

    const as = async (userId: string) =>
      `Bearer ${await loginToken(ctx().serverConfig.stores, userId)}`;

    /** The server, with the email handler's sends recorded */
    const config = (settings: Partial<ServerConfig> = {}): ServerConfig => {
      const base = ctx().serverConfig as unknown as ServerConfig;
      return {
        ...base,
        ...settings,
        frontendDir: "./",
        email: {
          ...base.email,
          sendBzrEmail: async (to, subject, text) => {
            mails.push({ to, subject, text });
          },
          sendUserEmail: async (opts) => {
            userMails.push(opts);
          },
        },
      };
    };

    beforeEach(async () => {
      mails = [];
      userMails = [];
      const { db } = ctx();
      await seedUserWithTeam(db, ana, { handle: "anainstance" });
      await seedUserWithTeam(db, ben, { handle: "beninstance" });
      await seedOrganization(db, orgId, [ana]);
      await seedOrgTeam(db, orgId, orgId, { admins: [ana] });
      // Invites find users by their claimed handle
      unwrap(await fillClaims(localStores(ctx().stores)));
    });

    afterEach(() => {
      app?.close();
      app = undefined;
    });

    const invite = async () => {
      const res = await request(app)
        .put(`/api/v1/teams/${orgId}/inviteMember`)
        .set("Authorization", await as(ana))
        .send({ query: "beninstance" });
      expect(res.status, res.text).toBe(200);
      // Sent without waiting
      await vi.waitFor(() => expect(mails).toHaveLength(1));
      return mails[0]!;
    };

    it("links invites to DASHBOARD_URL", async () => {
      app = server(config({ dashboardUrl: "https://dash.example.test" }));
      expect(await invite()).toMatchObject({
        to: `${ben}@bazaar.test`,
        text: "You were invited to join Org org-instance (orginstance).\nGo to https://dash.example.test to accept.",
      });
    });

    it("names no link in invites without DASHBOARD_URL", async () => {
      app = server(config());
      const mail = await invite();
      expect(mail.text).toMatch(/\nOpen the dashboard to accept\.$/);
      expect(mail.text).not.toContain("http");
    });

    it("links join requests to DASHBOARD_URL", async () => {
      app = server(config({ dashboardUrl: "https://dash.example.test" }));
      const res = await request(app)
        .put(`/api/v1/teams/${orgId}/requestMembership`)
        .set("Authorization", await as(ben));
      expect(res.status, res.text).toBe(200);
      await vi.waitFor(() => expect(mails).toHaveLength(1));
      expect(mails[0]).toMatchObject({
        to: `${ana}@bazaar.test`,
        text: expect.stringMatching(
          /\nGo to https:\/\/dash\.example\.test to approve\.$/,
        ),
      });
    });

    it("sends users' emails from USER_EMAIL_FROM, Reply-To the user", async () => {
      const sc = config();
      sc.email.userFrom = "sent-for-you@example.test";
      unwrap(
        await ctx().db.insertOne(collectionNames.contacts, {
          userId: ana,
          contactUserId: ben,
          connected: true,
        }),
      );
      const reply = await new Promise<Parameters<ApiCallback>[0]>((resolve) => {
        void emailSendMessage(sc).call(
          { userId: ana, appId: "app-instance" },
          { toUserIds: [ben], subject: "Hi", text: "Hello" },
          resolve,
        );
      });
      expect(reply).toEqual({ message: "Email sent successfully." });
      expect(userMails).toHaveLength(1);
      expect(userMails[0]).toMatchObject({
        from: { email: "sent-for-you@example.test" },
        replyTo: { email: `${ana}@bazaar.test` },
      });
    });

    it("counts created orgs and emails no one", async () => {
      app = server(config());
      const before = await counted(orgsCreatedTotal);
      const res = await request(app)
        .post("/api/v1/organizations")
        .set("Authorization", await as(ana))
        .send({ name: "Counted", handle: "countedorg" });
      expect(res.status, res.text).toBe(200);
      expect(await counted(orgsCreatedTotal)).toBe(before! + 1);
      expect(mails).toEqual([]);
    });

    it("counts new users and emails no one", async () => {
      app = server(config({ env: envType.dev }));
      const before = await counted(usersCreatedTotal);
      const login = () =>
        request(app).post("/api/v1/auth/dev-login").send({
          email: "new-instance@example.com",
          handle: "newinstance",
          name: "New",
        });
      expect((await login()).status).toBe(200);
      expect(await counted(usersCreatedTotal)).toBe(before! + 1);
      // Logging in again isn't a new user
      expect((await login()).status).toBe(200);
      expect(await counted(usersCreatedTotal)).toBe(before! + 1);
      expect(mails).toEqual([]);
    });
  });
}

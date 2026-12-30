/** An org's owners see its storage, as `MyUser` shows yours: used and the limits on it and its app storage pool */
import { getDbCases } from "./helpers/db-cases.ts";
import { useTestContext } from "./helpers/context.ts";
import {
  seedOrganization,
  seedOrgTeam,
  seedUserWithTeam,
} from "./helpers/seed.ts";
import { mockReq, mockRes } from "./helpers/mocks.ts";
import { getMyOrgs, getOrg } from "../controllers/organizations.ts";
import { noLimits, setLimits } from "../limits/hooks.ts";

const ana = "ana-org-storage";
const ben = "ben-org-storage";
const orgId = "org-org-storage";

const storageKeys = [
  "dbStorageUsedBytes",
  "blobStorageUsedBytes",
  "dbStorageLimitBytes",
  "blobStorageLimitBytes",
  "appDbStorageUsedBytes",
  "appDbStorageLimitBytes",
  "appBlobStorageUsedBytes",
  "appBlobStorageLimitBytes",
];

for (const { factory, name } of getDbCases()) {
  describe(`Org storage - ${name}`, () => {
    const ctx = useTestContext({ factory });

    beforeEach(async () => {
      const { db } = ctx();
      await seedUserWithTeam(db, ana);
      await seedUserWithTeam(db, ben);
      await seedOrganization(db, orgId, [ana], {
        dbStorageUsedBytes: 300,
        appDbStorageUsedBytes: 40,
      });
      await seedOrgTeam(db, orgId, orgId, { admins: [ana], members: [ben] });
    });

    afterEach(() => setLimits(noLimits));

    async function asked(userId: string) {
      const { serverConfig } = ctx();
      const one = mockRes();
      await getOrg(serverConfig)(mockReq(userId, { orgId }), one);
      const all = mockRes();
      await getMyOrgs(serverConfig)(mockReq(userId), all);
      return [one.body, ...(all.body as unknown[])] as Record<
        string,
        unknown
      >[];
    }

    it("shows owners the org's storage used and its limits, in the org and in their list", async () => {
      setLimits({
        ...noLimits,
        storageLimit: (owner, kind, org) =>
          owner.id === orgId && org ? (kind === "db" ? 1000 : 2000) : 0,
        appStoragePool: async (_stores, owner) =>
          owner.id === orgId ? { db: 500, blob: 600 } : { db: 0, blob: 0 },
      });
      const answers = await asked(ana);
      expect(answers).toHaveLength(2);
      for (const org of answers) {
        expect(org).toMatchObject({
          id: orgId,
          dbStorageUsedBytes: 300,
          blobStorageUsedBytes: 0,
          dbStorageLimitBytes: 1000,
          blobStorageLimitBytes: 2000,
          appDbStorageUsedBytes: 40,
          appDbStorageLimitBytes: 500,
          appBlobStorageUsedBytes: 0,
          appBlobStorageLimitBytes: 600,
        });
      }
    });

    it("says null for no limit", async () => {
      for (const org of await asked(ana)) {
        expect(org).toMatchObject({
          dbStorageLimitBytes: null,
          blobStorageLimitBytes: null,
          appDbStorageLimitBytes: null,
          appBlobStorageLimitBytes: null,
        });
      }
    });

    it("shows members none of it", async () => {
      const answers = await asked(ben);
      expect(answers).toHaveLength(2);
      for (const org of answers) {
        expect(org.id).toBe(orgId);
        expect(Object.keys(org).filter((k) => storageKeys.includes(k))).toEqual(
          [],
        );
      }
    });
  });
}

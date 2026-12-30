/** A full storage says which storage and whose: an app can then tell the user who can make room */
import { getDbCases } from "./helpers/db-cases.ts";
import { useTestContext } from "./helpers/context.ts";
import {
  seedOrganization,
  seedOrgTeam,
  seedPrimaryTeam,
  seedUserWithTeam,
} from "./helpers/seed.ts";
import {
  checkBlobStorageQuota,
  checkStorageQuota,
} from "../db/lifecycle/quota.ts";
import { ErrorTypes } from "../errors/api.ts";
import { noLimits, neutralRefusals, setLimits } from "../limits/hooks.ts";

const ana = "ana-limit-details";
const ben = "ben-limit-details";
const anaSide = "ana-side-limit-details";
const orgId = "org-limit-details";
const appTeam = "app-limit-details";

const refused = (name: string, whose: string) => ({
  success: false,
  error: {
    type: ErrorTypes.NoSpace,
    message: neutralRefusals.storage,
    limit: { name, whose },
  },
});

for (const { factory, name } of getDbCases()) {
  describe(`Limit details - ${name}`, () => {
    const ctx = useTestContext({ factory });

    beforeEach(async () => {
      const { db } = ctx();
      await seedUserWithTeam(db, ana);
      await seedUserWithTeam(db, ben);
      await seedPrimaryTeam(db, ana, { id: anaSide, primary: false });
      await seedOrganization(db, orgId, [ana]);
      await seedOrgTeam(db, orgId, orgId, { members: [ana] });
      await seedPrimaryTeam(db, ana, {
        id: appTeam,
        primary: false,
        kind: "app",
      });
      setLimits({
        ...noLimits,
        storageLimit: () => 0,
        appStoragePool: async () => ({ db: 0, blob: 0 }),
      });
    });

    afterEach(() => setLimits(noLimits));

    it("names the user's own storage, also in their other teams", async () => {
      const { stores } = ctx();
      expect(await checkStorageQuota(stores, ana, ana)).toEqual(
        refused("storage", "yours"),
      );
      expect(await checkBlobStorageQuota(stores, ana, anaSide)).toEqual(
        refused("files", "yours"),
      );
    });

    it("names another user's or an org's storage as theirs", async () => {
      const { stores } = ctx();
      expect(await checkStorageQuota(stores, ana, ben)).toEqual(
        refused("storage", "other"),
      );
      expect(await checkBlobStorageQuota(stores, ana, orgId)).toEqual(
        refused("files", "other"),
      );
    });

    it("names an app's pool as the app's, also to its owner", async () => {
      const { stores } = ctx();
      expect(await checkStorageQuota(stores, ana, appTeam)).toEqual(
        refused("storage", "app"),
      );
      expect(await checkBlobStorageQuota(stores, ben, appTeam)).toEqual(
        refused("files", "app"),
      );
    });
  });
}

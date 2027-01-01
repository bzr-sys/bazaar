import { describe, it } from "vitest";
import {
  GranteeType,
  OrderByType,
  PermissionType,
  type BazaarApp,
} from "../../src/index";

describe("enum fields take their string values", () => {
  it("in permissions", () => {
    const check = (bzr: BazaarApp) => {
      void bzr.permissions.create({
        collectionName: "lists",
        granteeType: "user",
        granteeId: "u1",
        types: ["read", "update"],
      });
      void bzr.permissions.create({
        collectionName: "lists",
        granteeType: GranteeType.ANY,
        types: [PermissionType.READ, "insert"],
      });
      void bzr.permissions.list({ granteeType: "org", type: "read" });
      void bzr.permissions.links.list({ type: "read" });
      void bzr.permissions.granted.list({ type: "delete" });
      void bzr.permissions.links.create(
        { collectionName: "lists", types: ["read"] },
        { description: "Share", limit: 5 },
      );
      // The old form still types
      void bzr.permissions.links.create(
        { collectionName: "lists", types: ["read"] },
        "Share",
        5,
      );
      // @ts-expect-error not a grantee type
      void bzr.permissions.create({ collectionName: "l", granteeType: "usr", granteeId: "u1", types: ["read"] });
      // @ts-expect-error a user grant names its user
      void bzr.permissions.create({ collectionName: "l", granteeType: "user", types: ["read"] });
      // @ts-expect-error not a permission type
      void bzr.permissions.list({ type: "write" });
    };
    void check;
  });

  it("in orderBy", () => {
    const check = (bzr: BazaarApp) => {
      void bzr.collection("x").getAll({}, { orderBy: { createdAt: "desc" } });
      void bzr.collection("x").getAll({}, { orderBy: { a: OrderByType.ASC } });
      // @ts-expect-error not an order
      void bzr.collection("x").getAll({}, { orderBy: { a: "down" } });
    };
    void check;
  });
});

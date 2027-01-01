import { describe, it, expect, beforeAll, vi } from "vitest";
import {
  BazaarApp,
  GranteeType,
  PermissionType,
  type Rules,
} from "../../src/index";
import {
  createTestClient,
  uniqueCollectionName,
  type TestClient,
} from "./setup/test-client";
import { APP_ID, BAZAAR_URI, LOGIN_REDIRECT_URI } from "./setup/constants";

/** Another tab of a user: a BazaarApp of their login with these rules */
async function tab(client: TestClient, rules: Rules): Promise<BazaarApp> {
  localStorage.setItem("bazaar_token", client.auth.accessToken);
  localStorage.setItem("bazaar_api_uri", BAZAAR_URI);
  return new Promise((resolve, reject) => {
    const bzr: BazaarApp = new BazaarApp({
      appId: APP_ID,
      bazaarUri: BAZAAR_URI,
      loginRedirectUri: LOGIN_REDIRECT_URI,
      rules,
      onApiConnect: async () => resolve(bzr),
      onApiConnectError: async (_b, message) => reject(new Error(message)),
    });
  });
}

const anyRead = {
  granteeType: GranteeType.ANY as const,
  types: [PermissionType.READ],
};
const ownComments = {
  granteeType: GranteeType.ANY as const,
  types: [PermissionType.INSERT, PermissionType.DELETE],
  filter: { authorId: "$user" },
};

describe("Rules", () => {
  let posts: string;
  let comments: string;
  let rules: Rules;
  let owner: TestClient;
  let reader: TestClient;

  beforeAll(async () => {
    posts = uniqueCollectionName("posts");
    comments = uniqueCollectionName("comments");
    rules = {
      collections: { [posts]: [anyRead], [comments]: [anyRead, ownComments] },
    };
    owner = await createTestClient({ name: "Owner", rules });
    localStorage.clear();
    reader = await createTestClient({ name: "Reader", rules });
  }, 30000);

  it("are applied to the user's own DB before its first call", async () => {
    // The first call is a read: the collection is there, no create needed
    expect(await owner.bzr.collection(posts).getAll()).toEqual([]);
    expect(await owner.bzr.collections.list()).toEqual(
      expect.arrayContaining([posts, comments]),
    );
    const grants = await owner.bzr.permissions.list();
    const fromRules = grants.filter((g) => g.source === "rules");
    expect(fromRules.map((g) => g.collectionName).sort()).toEqual(
      [comments, comments, posts].sort(),
    );
  });

  it("let others use a DB its owner set up; they may not grant there, and nothing fails", async () => {
    await owner.bzr.collection(posts).insertOne({ id: "p1", title: "Hi" });
    const warn = vi.spyOn(console, "warn");
    const ctx = await reader.bzr.createContext({ ownerId: owner.userId });
    expect(await ctx.collection(posts).getAll()).toMatchObject([
      { id: "p1", title: "Hi" },
    ]);
    await ctx.collection(comments).insertOne({
      id: "c1",
      authorId: reader.userId,
    });
    expect(warn).not.toHaveBeenCalled();
    warn.mockRestore();

    // Asked directly, it says why
    await expect(ctx.permissions.apply(rules)).rejects.toThrow(
      "No (read) permissions set for this user and this collection (_permissions)",
    );
    await ctx.close();
  });

  it("changed, move every DB the next time its owner opens the app", async () => {
    const changed: Rules = {
      collections: {
        [posts]: [{ ...anyRead, types: [PermissionType.READ] }],
        [comments]: [anyRead],
      },
    };
    const share = await owner.bzr.permissions.create({
      collectionName: comments,
      granteeType: GranteeType.USER,
      granteeId: reader.userId,
      types: [PermissionType.UPDATE],
    });

    const next = await tab(owner, changed);
    await next.collection(comments).getAll();
    const grants = (await next.permissions.list({ collectionName: comments }))
      .map((g) => ({ id: g.id, types: g.types, source: g.source }));
    expect(grants).toHaveLength(2);
    expect(grants).toContainEqual({
      id: share.id,
      types: [PermissionType.UPDATE],
      source: undefined,
    });
    expect(grants).toContainEqual(
      expect.objectContaining({ types: [PermissionType.READ], source: "rules" }),
    );
  });

  it("are applied through a context too", async () => {
    const name = uniqueCollectionName("ctx");
    const other = uniqueCollectionName("ctx_other");
    const fresh = await createTestClient({
      name: "Context",
      rules: { collections: { [name]: [anyRead], [other]: [] } },
    });
    const ctx = await fresh.bzr.createContext({ ownerId: fresh.userId });
    expect(await ctx.collection(name).getAll()).toEqual([]);
    expect(await ctx.collections.list()).toEqual(
      expect.arrayContaining([name, other]),
    );
    await ctx.close();
  });

  it("an explicit apply waits for the context's own, so a dry run first sees them applied", async () => {
    const name = uniqueCollectionName("first");
    const ctxRules = { collections: { [name]: [anyRead] } };
    const fresh = await createTestClient({ name: "First", rules: ctxRules });
    const ctx = await fresh.bzr.createContext({ ownerId: fresh.userId });
    expect(await ctx.permissions.apply(ctxRules, { dryRun: true })).toEqual({
      upToDate: true,
      created: [],
      deleted: [],
      collections: [],
    });
    await ctx.close();
  });

  it("a context can have its own rules", async () => {
    const mine = uniqueCollectionName("mine");
    const theirs = uniqueCollectionName("theirs");
    const fresh = await createTestClient({
      name: "Own rules",
      rules: { collections: { [mine]: [] } },
    });
    const ctx = await fresh.bzr.createContext({
      ownerId: fresh.userId,
      rules: { collections: { [theirs]: [] } },
    });
    const made = await ctx.collections.list();
    expect(made).toContain(theirs);
    expect(made).not.toContain(mine);
    await ctx.close();
  });

  it("dry run reports what would change, and changes nothing", async () => {
    const fresh = await createTestClient({ name: "Fresh" });
    const name = uniqueCollectionName("dry");
    const report = await fresh.bzr.permissions.apply(
      { collections: { [name]: [anyRead] } },
      { dryRun: true },
    );
    expect(report).toMatchObject({
      upToDate: false,
      collections: [name],
      deleted: [],
    });
    expect(report.created).toMatchObject([
      { collectionName: name, ...anyRead, source: "rules" },
    ]);
    expect(await fresh.bzr.collections.list()).not.toContain(name);
    expect(await fresh.bzr.permissions.list({ collectionName: name })).toEqual(
      [],
    );
  });

  it("$owner names the DB's owner", async () => {
    const name = uniqueCollectionName("owner");
    const report = await reader.bzr.permissions.apply({
      collections: {
        [name]: [
          {
            granteeType: GranteeType.TEAM,
            granteeId: "$owner",
            types: [PermissionType.READ],
          },
        ],
      },
    });
    expect(report.created).toMatchObject([
      { granteeType: "team", granteeId: reader.userId },
    ]);
  });
});

---
title: Org, Team & App Databases
---

Every app gets one database per owner. By default, `bzr.collection()` uses the database of the logged-in user. A context gives you access to another owner's database:

- another user's database (with their [permission](/docs/features/permissions))
- an org's or a team's database, shared by its members
- the app's own database, managed by the app's developers

```js
const ctx = await bzr.createContext({ ownerId: "owner-id" });

const tasks = ctx.collection("tasks");
await tasks.getAll();
```

A context has the same `collection()`, `collections`, `permissions`, and `files` APIs as `bzr`, scoped to that owner's database.

`createContext` fails with `TeamDoesNotExist` if there's no such owner, and with `DatabaseDoesNotExist` if the owner has no database in this app yet and you can't create it (see below).

Contexts are cheap: they share one connection per server. When you're done with one that doesn't last as long as the page, e.g. after reading a profile the user visited, close it. This ends its subscriptions and lets the server close the owner's database:

```js
await ctx.close();
```

## Who Can Access What

- **User databases**: the user always has full access. Others need a permission.
- **Org, team, and app databases**: nobody has implicit access, not even admins. All access goes through permissions.

When an org, team, or app database is created, it gets default permissions. The owning team can list collections, read permissions, create [groups](/docs/features/permissions/#permission-groups), and use [files](/docs/features/files). Its admins (`GranteeType.ADMINS`) can also create and drop collections and manage permissions. There are no default permissions on your collections. Declare them as [rules](/docs/features/permissions/#app-rules), with `"$owner"` for the org or team, and give them to the org's context (or to `BazaarApp`, for every database):

```js
import { GranteeType, PermissionType } from "@bzr/bazaar";

const orgRules = {
  collections: {
    tasks: [
      {
        granteeType: GranteeType.ORG,
        granteeId: "$owner",
        types: [
          PermissionType.READ,
          PermissionType.INSERT,
          PermissionType.UPDATE,
          PermissionType.DELETE,
        ],
      },
    ],
  },
};

const org = await bzr.createContext({ ownerId: "example-org-id", rules: orgRules });
const tasks = org.collection("tasks"); // the rules are applied before its first call
```

:::caution
Members who aren't admins can't create collections or permissions: the rules are applied to an org's database when an admin opens your app. Until then, a member's call to a collection that doesn't exist yet is refused with `NoPermission`. `await org.permissions.apply(rules, { dryRun: true })` tells whether the database holds the rules (`upToDate`): if not, tell a member to ask an admin to open the app.
:::

If members lose access because default permissions were deleted, an org admin can restore them on the org's page in the [dashboard](https://cloud.bzr.dev/). For the app database, the app's owner can do so on the app's page.

## Org and Team Databases

Use the org's ID as `ownerId`. The org ID is shown on the org's page in the dashboard. Only members of the org (or team) can create its database. Once it exists, others can access it with a permission.

Permissions in any database can be granted to an org or a team with `GranteeType.ORG` or `GranteeType.TEAM`. See [grantees](/docs/features/permissions/#grantees).

## The App Database

Each app has a database owned by the app itself. Use it for data that belongs to the app rather than to a user, e.g. content every user of the app sees, or settings.

```js
const app = await bzr.appContext();
```

`appContext()` is a shortcut for `createContext({ ownerId: appId })`. The app's owner (the developer who created it, or the admins of the org that owns it) has the default permissions. Other users only get what the owner grants, for example read access for every user of the app:

```js
const app = await bzr.appContext();
await app.permissions.create({
  collectionName: "announcements",
  granteeType: GranteeType.ANY,
  types: [PermissionType.READ],
});
```

Only the app's owner can create the app database. Its storage comes from the owner's plan: Creator and Business plans include app storage. On other plans, the app database has no storage for data.

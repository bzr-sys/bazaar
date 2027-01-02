---
title: Organizations
---

Users belong to organizations (orgs) and their teams. Your app can list them, and use an org's or a team's ID as the owner of a [context](/docs/advanced/contexts) or as a [grantee](/docs/features/permissions/#grantees).

Orgs are created and managed on Bazaar, not by your app: open the management window when a user needs to.

## List Orgs

List the logged-in user's orgs:

```js
const orgs = await bzr.orgs.list();
```

An org looks as follows:

```ts
type Org = {
  id: string;
  name: string;
  handle: string;
  primaryTeam: Team; // every member of the org
  active: boolean; // has an active subscription
  admins: string[]; // user IDs
};
```

## Subscribe to Orgs

Hear when the user joins or leaves an org, or an org or their place in it changes, e.g. to switch screens when they're removed. The listener is a [subscribe listener](/docs/features/collections/#subscribe-listener) over what `list` answers: `onAdd` when they join, `onDelete` when they leave (or the org is deleted), `onChange` when it changes:

```js
const unsubscribe = await bzr.orgs.subscribe({
  onInitial: (org) => addOrg(org),
  onAdd: (org) => addOrg(org),
  onChange: (_old, org) => updateOrg(org),
  onDelete: (org) => removeOrg(org),
});
```

## Get an Org

Get an org by ID or handle (any case). It answers the org's `id`, `name` and `handle`, and to its admins also `admins`:

```js
await bzr.orgs.get({ orgId: "example-org-id" });
await bzr.orgs.get({ handle: "example-org" });
```

An org that doesn't exist is an error of type `ErrorTypes.OrgDoesNotExist`.

## List Teams

List the logged-in user's teams, optionally only those owned by orgs (`"org"`) or by users (`"user"`):

```js
const teams = await bzr.orgs.teams.list({ type: "org" });
```

A team looks as follows:

```ts
type Team = {
  id: string;
  name: string;
  ownerType: EntityType; // EntityType.USER or EntityType.ORG
  ownerId: string;
  primary: boolean;
  admins: string[]; // user IDs
  members: string[]; // user IDs
};
```

## Manage Orgs

Open org management in a popup. Options and the close callback are optional:

```js
bzr.orgs.openPopup(
  {
    orgId, // open this org's members instead of the list
    onSelect: (teamId) => {
      // The user picked a team
    },
  },
  () => {
    // The popup closed: load orgs again, they may have changed
  },
);
```

The positional form `openPopup(onSelect, onClose)` still works but is deprecated.

Call it from a click: browsers block popups opened otherwise. It returns `false` when the browser blocked the popup; `onClose` is not called then:

```js
if (!bzr.orgs.openPopup()) showRetryButton();
```

---
title: Social
---

Bazaar comes with built-in social features. Users find each other, add contacts and request connections on Bazaar, in a popup your app opens or on their dashboard. Your app can get users and list the logged-in user's contacts. Connecting is mutual: once a user accepts a connection request, both see each other's email address.

## Get a User

```js
// Get logged in user
bzr.social.getUser();

// Get user by ID
bzr.social.getUser({ userId: "example-user-id" });

// Get user by handle
bzr.social.getUser({ handle: "example-handle" });
```

You get a user's public information: `email` only for your own (logged in) user and connected users. A user that doesn't exist is an error of type `ErrorTypes.UserDoesNotExist`.

The logged in user is also [`bzr.auth.user`](/docs/features/auth#the-logged-in-user), without a call.

Users got by ID are kept for the session (until logout): each is fetched once, and two components asking at once share one call. A name changed meanwhile, or an email shown since connecting, shows after a reload.

## Get Many Users

Get users by ID in one call, e.g. the authors of a list of messages:

```js
const users = await bzr.social.getUsers(["user-id-1", "user-id-2"]);
```

You get them in the order asked, IDs of users that don't exist left out. Users already got this session aren't fetched again, the rest up to 100 per call.

A handle is 4 to 15 lowercase letters, digits and single underscores between them (handles from before these rules can be longer). Getting a user by handle ignores case.

```ts
type User = {
  id: string;
  name: string;
  handle: string;
  email: string | undefined; // private
};
```

## List Contacts

List the contacts of the logged in user:

```js
bzr.social.contacts.list();
```

A contact looks as follows:

```ts
type Contact = {
  id: string;
  /**
   * Flag to signal if contact is connected (you are trusted by this contact)
   */
  connected: boolean;
  user: User;
};
```

## Subscribe to Contacts

Subscribe to change events for contacts of the logged in user:

```js
bzr.social.contacts.subscribe(listener);
```

See more details about the [`listener`](/docs/features/collections/#subscribe-listener) object.

## Find Users and Manage Contacts

Finding a user or managing contacts opens a popup on the Bazaar origin:

```js
bzr.social.openPopup();
```

Pass `onSelect` to do something with the user ID selected in the popup, and a second argument to run when the popup closes:

```js
bzr.social.openPopup(
  {
    onSelect: (userId) => {
      // do something with userId, e.g., create a permission
    },
  },
  () => {
    // popup closed
  },
);
```

The positional form `openPopup(onSelect, onClose)` still works but is deprecated. `openModal` is a deprecated alias of `openPopup`.

Call it from a click: browsers block popups opened otherwise. It returns `false` when the browser blocked the popup; `onClose` is not called then.

:::note
Finding users and managing contacts can also be done from your [Bazaar Dashboard](https://cloud.bzr.dev/).
:::

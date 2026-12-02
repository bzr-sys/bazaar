---
title: Notifications
draft: true
---

:::caution[Alpha]
The notifications API may still change.
:::

Send short notifications to other users of your app, e.g. "Alex invited you to a list". Recipients also see them on their Bazaar dashboard.

## Send a Notification

```js
import { SendNotification } from "@bzr/bazaar";

await bzr.notifications.create({
  recipientId: "example-user-id",
  message: "Alex invited you to a list", // max 250 characters
  sendMessage: SendNotification.INVITE_ONLY,
});
```

`sendMessage` sets when the recipient also gets an email:

- `SendNotification.NEVER` (default)
- `SendNotification.ALWAYS`
- `SendNotification.INVITE_ONLY`: only if the recipient doesn't use your app yet

Emails only go to people related to the sender: their connected contacts, members of a team or org they belong to, and users of your app. Others still get the notification, without the email.

Emails have a rate limit per user and app: 100 recipients per hour and 300 per day. Past it, the notification is still created, without its email.

Sharing data can create a notification for you, see [notify target user](/docs/features/permissions/#notify-target-user).

## List Notifications

List the logged-in user's notifications in this app:

```js
const notifications = await bzr.notifications.list();
```

All options are optional:

```js
await bzr.notifications.list({
  includeHidden: true, // default false
  senderId: "example-user-id",
  startTs: new Date("2026-01-01"),
  endTs: new Date(),
});
```

A notification looks as follows:

```ts
type Notification = {
  id: string;
  senderId: string;
  message: string;
  ts: string; // ISO 8601
  hidden: boolean;
};
```

## Subscribe to Notifications

```js
const unsubscribe = await bzr.notifications.subscribe(
  {},
  {
    onInitial: (n) => {},
    onAdd: (n) => {},
    onChange: (oldN, newN) => {},
  },
);
```

The first argument takes the same options as `list`. See the [subscribe listener](/docs/features/collections/#subscribe-listener).

## Hide and Delete Notifications

```js
await bzr.notifications.hide(notification.id);
await bzr.notifications.delete(notification.id);
```

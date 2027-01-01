---
title: Handle Errors
---

SDK calls that fail throw a `BazaarError`. Its `type` says what happened, its `message` says it for a developer.

```js
import { BazaarError, ErrorTypes } from "@bzr/bazaar";

try {
  await bzr.files.upload(file);
} catch (err) {
  if (err instanceof BazaarError && err.type === ErrorTypes.NoSpace) {
    // Tell the user their storage is full
  }
}
```

| `ErrorTypes`             | Meaning                                                              |
| ------------------------ | -------------------------------------------------------------------- |
| `BadRequest`             | The call itself is wrong, e.g. an invalid filter or too large a file |
| `Unspecified`            | Something else failed, e.g. the server didn't answer                 |
| `NoPermission`           | The user may not do this                                             |
| `ReservedCollectionName` | Collection names starting with `_` are reserved                      |
| `CollectionDoesNotExist` | No such collection                                                   |
| `DatabaseDoesNotExist`   | The owner has no database in this app yet                            |
| `AlreadyExists`          | The ID or name is taken                                              |
| `UserDoesNotExist`       | No such user                                                         |
| `OrgDoesNotExist`        | No such org                                                          |
| `TeamDoesNotExist`       | No such team                                                         |
| `FileDoesNotExist`       | No such file                                                         |
| `NoSpace`                | The owner's storage is full                                          |
| `RequestLimit`           | Too many calls or subscriptions, e.g. over 1200 calls a minute       |
| `LimitReached`           | A limit of the plan is reached, e.g. the number of products          |
| `ProfileIncomplete`      | The user hasn't finished signing up                                  |
| `Offline`                | Bazaar can't be reached: no network, or the server is down           |

For the most common ones there are helpers:

```js
import {
  isNoPermissionError,
  isUserDoesNotExistError,
  isDatabaseDoesNotExistError, // the user hasn't used your app yet (formerly isNoAppUserError)
  isLimitError, // NoSpace, RequestLimit or LimitReached
  isOfflineError,
} from "@bzr/bazaar";
```

## Limits

A call refused over a limit (`NoSpace`, `RequestLimit`, `LimitReached`) has a `limit` that says which limit and whose it is, so you can tell the user who can do something about it:

| `limit` field       | Values                                                                                                                                                                        |
| ------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `name`              | `storage` (database), `files`, `rate` (too many calls in a short time), `apiCalls` (monthly), `downloads` (monthly), `subscriptions`, `products`                              |
| `whose`             | `yours`: the user's own, they can act on it in their account. `app`: your app's storage, you as its owner can. `other`: another user's or an org's whose data it is, they can |
| `retryAfterSeconds` | For `rate`, `apiCalls` and `downloads`: when calls go through again                                                                                                           |

```js
try {
  await bzr.files.upload(file);
} catch (err) {
  if (isLimitError(err) && err.limit?.whose === "app") {
    // Your app's storage is full: the user can't fix that
  }
}
```

To handle every limit in one place, use [`onLimitReached`](/docs/features/events#handle-a-limit).

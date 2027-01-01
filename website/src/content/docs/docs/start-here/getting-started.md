---
title: Getting Started
---

Getting started with Bazaar is quick and easy. To begin, you create a Bazaar account and register your app. Next, you install the JavaScript SDK, configure an instance of the SDK, then create and log in a user before interacting with data.

Rather start from a working app? [Create an app](/docs/start-here/create-an-app) with `npm create @bzr/app`.

## Create an Account

To begin, [create a free Bazaar account](https://cloud.bzr.dev/login).

## Register an App

On your Bazaar dashboard, go to [**Developers**](https://cloud.bzr.dev/developers).

Next, click **Create App**.

- Give your app a name.
- If you administer an organization, choose the owner: you or the org.
- Add your app's URL.
- Optionally, add one or more redirect URIs (defaults to your app URL). They use https, or http on `localhost`, `*.localhost`, `127.0.0.1` or `[::1]`.

Click **Create** to get an app ID.

## Install the library

Install the Bazaar library from NPM:

```bash
npm i @bzr/bazaar
```

Or, load it from a CDN:

```html
<script src="https://unpkg.com/@bzr/bazaar"></script>
```

The script defines a global `BazaarApp`.

## Initialize a Client

```js
import { BazaarApp } from "@bzr/bazaar";

const bzr = new BazaarApp({
  appId: "example-app-id",
  loginRedirectUri: "https://example.com",
});
```

## Create or Log in a User

```js
// Add as a button click handler
bzr.login();
```

Check if user is logged in:

```js
bzr.isLoggedIn();
```

Handle a successful log in:

```js
bzr.onLogin(async (bzr) => {
  // Handle user log in
});
```

## Create a Collection

```js
const tasksCollection = bzr.collection("tasks");
```

## Insert a Doc

```js
const task = { name: "Make dream apps with Bazaar" };
await tasksCollection.insertOne(task);
```

## Fetch all Docs

```js
const allTasks = await tasksCollection.getAll();
```

Learn about the full capabilities of [collections](/docs/features/collections), or follow a step-by-step guide for [JavaScript](/docs/guides/javascript), [React](/docs/guides/react), or [Vue](/docs/guides/vue).

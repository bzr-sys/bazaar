---
title: Self-Hosting
---

The Bazaar server is Fair Source: you can run it yourself, for your own apps, your company or your clients. One server holds accounts, data, files, teams, orgs, contacts, notifications, links, email and the dashboard. It has no account limits and no payments.

To try it on your machine first, the [mock](/docs/start-here/local-development) is quicker.

## What you need

- Docker, or Node 24+ and pnpm 10
- A source checkout of the [Bazaar repository](https://github.com/bzr-sys/bazaar)
- An email provider account (Resend or Brevo), so the server can send invites and notifications
- A WorkOS account for sign-in. It's the only login the server offers in production; without it, nobody can sign in.

## Build the image

```bash
git clone https://github.com/bzr-sys/bazaar.git
cd bazaar
docker build -t bazaar-server .
```

The image runs the server on port 3377 and serves the dashboard from the same address.

## Configure

The server reads `.env` from its working directory (`/app` in the image). Create one:

```bash
# Signs file URLs and download links: your own random secret, 32+ characters
FILE_URL_SECRET=...

# Login: any OpenID Connect provider
OIDC_ISSUER=https://id.example.com             # serves /.well-known/openid-configuration
OIDC_CLIENT_ID=...
OIDC_CLIENT_SECRET=...                        # none for a public client
OIDC_REDIRECT_URI=https://bazaar.example.com/auth/callback   # register it at the provider,
                                                          # and https://bazaar.example.com/ for after logout
# or WorkOS AuthKit instead (not both)
# WORKOS_API_KEY=...
# WORKOS_CLIENT_ID=...
# WORKOS_REDIRECT_URI=https://bazaar.example.com/auth/callback

# Email
EMAIL_PROVIDER=resend          # or brevo
RESEND_KEY=...                 # or BREVO_KEY
EMAIL_FROM=bazaar@example.com
USER_EMAIL_FROM=users@example.com

# Optional: let users of other Bazaar servers log in here, and yours there
PUBLIC_URL=https://bazaar.example.com
SERVER_PRIVATE_KEY=...                     # PKCS#8 PEM of an EC P-256 key; secret

# Optional
DASHBOARD_URL=https://bazaar.example.com   # linked in invite emails
SUPPORT_EMAIL=help@example.com             # named in limit errors

# Optional: push notifications (all three, the same on every server)
VAPID_PUBLIC_KEY=...
VAPID_PRIVATE_KEY=...
VAPID_SUBJECT=mailto:ops@example.com       # or an https: URL
```

Make the push key pair with Node:

```bash
node -e 'const e=require("crypto").createECDH("prime256v1");e.generateKeys();console.log("VAPID_PUBLIC_KEY="+e.getPublicKey("base64url")+"\nVAPID_PRIVATE_KEY="+e.getPrivateKey("base64url"))'
```

Keep the pair: with a new one, devices subscribe again before they get pushes.

Make the file URL secret with OpenSSL. Changing it ends the file URLs handed out so far:

```bash
openssl rand -hex 32
```

Make the private key with OpenSSL. Keep it secret, and keep it: peers trust this server by its public half.

```bash
openssl genpkey -algorithm EC -pkeyopt ec_paramgen_curve:P-256
```

Servers find each other through a registry. Set `PUBLIC_URL` and `SERVER_PRIVATE_KEY`, get a one-time code from the registry, then run in the server's container (it reads the same `.env` and database):

```bash
docker exec bazaar node server/register.ts https://registry.example <code>
```

This joins the registry and lists your users there: their handle as `name@your-server` and a hash of their email, never the email. Users who sign up later are listed as they do. From then on, users of the registry's other servers log in here with "Account on another server?" on the sign-in page, by their email, `name@their-server` or their server, and your users log in there the same way. A user's account stays on their own server, which tells the other only their handle and name. Servers talk to each other directly; the registry only says which servers are in it, and on which one each account is. Without a registry, a server federates with no one.

The server starts in production mode unless `NODE_ENV` is `development`. In production mode it refuses the example secrets and passwords published in the repo.

## Run

```bash
docker run -d --name bazaar -p 3377:3377 \
  -v "$PWD/.env:/app/.env:ro" \
  -v bazaar-data:/app/.db \
  bazaar-server
```

Check it:

```bash
curl http://localhost:3377/health
# {"status":"ok","version":"..."}
```

Put it behind a reverse proxy that terminates HTTPS and forwards to port 3377. Then open the dashboard at your address, sign in and register your apps. Apps point the SDK at your server:

```js
const bzr = new BazaarApp({
  appId,
  loginRedirectUri,
  bazaarUri: "https://bazaar.example.com",
});
```

## Where data lives

By default everything is in SQLite and files on disk, under `/app/.db`:

| Path                    | What                  | Setting                 |
| ----------------------- | --------------------- | ----------------------- |
| `/app/.db/sqlite/`      | Accounts and app data | `SQLITE_PATH`           |
| `/app/.db/blobs/`       | Uploaded files        | `BLOB_STORE_PATH`       |
| `/app/.db/audit-blobs/` | Archived audit logs   | `AUDIT_BLOB_STORE_PATH` |

Mount `/app/.db` as a volume (as above), or it goes with the container. To back up, copy the volume while the server is stopped.

### Postgres

For more than one machine's worth of data, use Postgres:

```bash
BAZAAR_DB_TYPE=postgres
APP_DB_TYPE=postgres
POSTGRES_HOST=db.internal
POSTGRES_PORT=5432
POSTGRES_DB=bazaar
POSTGRES_USER=bazaar
POSTGRES_PASSWORD=...
```

Back it up like any Postgres database. Files can go to any S3-compatible store with `S3_BUCKET`, `S3_ENDPOINT`, `S3_REGION`, `S3_ACCESS_KEY_ID` and `S3_SECRET_ACCESS_KEY`. Listing icons (`icons/`) and archived audit logs (`audit-logs/`) go to the same bucket, or to their own with `PUBLIC_S3_BUCKET` and `AUDIT_S3_BUCKET` (same endpoint and keys). Apps' static sites (`sites/`) go to the public bucket too; set `SITES_DOMAIN` to serve them at `{slug}.{SITES_DOMAIN}`, and point that domain's wildcard (`*.{SITES_DOMAIN}`) at the server. Use a domain of its own, not one your dashboard or API cookies live on. Deleted files, and a copy of each deleted database (SQLite only), go to `trash/` in the files store (on disk too), where you can copy them back by hand for 30 days. Once a day the server moves stored files nothing points to any more, older than a day, there too, and deletes what's been there 30 days; `FILE_SWEEP=dry-run` only logs what it would do.

## Licence

The server and dashboard are [FSL-1.1-ALv2](https://github.com/bzr-sys/bazaar/blob/main/LICENSING.md): any use except offering Bazaar itself as a competing service. Each release becomes Apache 2.0 two years after it ships. The SDK is Apache 2.0.

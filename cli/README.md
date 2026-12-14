# bzr: Bazaar from the terminal

Manage your apps on a real Bazaar server: log in once in the browser, then create an app and add the address you publish it at as a redirect URI.

```bash
npm install -g @bzr/bazaar-cli
bzr login --server https://your-bazaar.example   # opens the browser to connect
bzr whoami
bzr apps create --name "Retreat RSVP" --url https://rsvp.example
bzr apps update <id> --add-redirect-uri https://rsvp.example/
bzr apps list
bzr logout
bzr mock [options]                               # the mock server, for local tests (bzr mock -h)
bzr help                                         # every command
```

- `login` opens the dashboard's consent page; allow it, and the CLI gets its own access, limited to reading and managing your apps. It can't see your apps' data or change your account. End it under Account → Connected tools, or with `bzr logout`.
- The server comes from `--server`, else `BAZAAR_URL`, else the one you're logged in to. Tokens are kept per server in `~/.config/bazaar/credentials.json` (only you can read it) and refreshed on their own; after 90 days, log in again. When another server answers the login (its `iss`, e.g. where your account lives), the CLI swaps the code and calls there, still under the server you named.
- Output is JSON when it isn't a terminal, or with `--json`. Exit codes: 0 done, 1 failed, 2 wrong usage, 4 not logged in.
- `bzr mock` runs [`@bzr/bazaar-mock`](https://www.npmjs.com/package/@bzr/bazaar-mock) (FSL), the same as `npx bazaar-mock`.

## License

Apache 2.0, see `LICENSE`.

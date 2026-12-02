# Contributing

Thanks for helping. Bug reports, fixes and docs are welcome. For larger changes, open an issue first so we can agree on the approach before you build it.

## Before your first PR

You'll be asked to sign a Contributor License Agreement (CLA) on your first pull request. It lets Bazaar use your contribution in this repository and in the hosted service. You keep the copyright. See [`LICENSING.md`](LICENSING.md) for how the code is licensed.

Security issues: don't open an issue, see [`SECURITY.md`](SECURITY.md).

## Working on the code

- Setup, running and tests: [`DEVELOPMENT.md`](DEVELOPMENT.md). Domain terms: [`CONTEXT.md`](CONTEXT.md). How it fits together: [`ARCHITECTURE.md`](ARCHITECTURE.md). API behavior: [`API_INVARIANTS.md`](API_INVARIANTS.md).
- Before you open a PR, run from the repo root: `pnpm format:check`, `pnpm lint`, `pnpm typecheck`, `pnpm test`. Server changes: also `pnpm --filter @bzr/bazaar-server run test:full` (mock, SQLite and Postgres; needs Docker).
- Changed behavior: update the doc for that area in the same PR, and add a test that fails without your change.
- Dashboard changes: include screenshots at desktop width and at 390 px.
- PRs target `main`.

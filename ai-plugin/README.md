# Bazaar plugin for AI agents

This plugin lets an AI agent (Claude, or another one that reads skills and speaks MCP) build and look after your [Bazaar](https://bzr.dev) apps for you, by asking in plain language. It is skills (how to scope, design, build, publish and look after an app) plus Bazaar's tools over MCP, which the Bazaar CLI serves (`bzr mcp`). Below, "Claude" stands for whichever agent you use. A Bazaar app is a small website: Bazaar handles signing people in, storing their data and sharing it, so there is no server to run.

## What it can do

1. **Work out the idea:** Claude asks what the app is for, who uses it and who sees what. Then it walks through the main things people do in it, step by step (who does what, and what the others then see), and writes a short brief.
2. **Design it:** for an app with several screens, Claude first draws plain sketches of each screen (grey boxes, real words) that you can click through, and you agree together what goes on each one. Then it shows two or three looks and you pick one. A small app goes straight to the looks.
3. **Build it:** Claude writes the app and runs it on your computer so you can try it, as yourself and as a few pretend people (see below).
4. **Put it online:** with your yes, Claude registers the app with Bazaar, publishes it at its own address on [surge.sh](https://surge.sh) (free; GitHub Pages if you prefer) and gives you a link to share.
5. **Look after it:** Claude can look at or change the app's data, give or remove access, and fix things like a login that stopped working.

Just say what you want ("I want to make a little app so my board can RSVP to our retreat"); Claude picks the right step. Nothing public (publishing the site, a GitHub repository, sharing) happens without asking you first.

## Testing as several people

Most apps are about sharing, so you need to see them as more than one person. When you build on your own computer, Claude starts a **test copy of Bazaar** there, with a few pretend people named after the people in your brief, for example "Dana (host)", "Sam" and "Priya". You are always the first one.

- **Each person has their own address.** You open the app at `http://localhost:5173/`, Dana at `http://dana.localhost:5173/`, Sam at `http://sam.localhost:5173/`. Each address keeps its own login, so you can have everyone logged in side by side, in separate tabs of the same browser. Logging in only asks for the person's email (for example `dana@example.com`); there are no passwords.
- **Use Chrome or Firefox.** Safari doesn't reliably open the `name.localhost` addresses; there you can use two people at a time, at `http://localhost:5173/` and `http://127.0.0.1:5173/`.
- **Claude can set the scene.** Ask for a starting point ("Dana's dinner with Sam already invited") and Claude fills in the test data as those people. When it can run a browser on this computer, Claude can also try the steps itself as different people after a change, and tells you what it checked.
- **Nothing here is real.** The test copy never touches your real Bazaar account, and you don't need one until the app goes online. The pretend people and their data last until the test copy restarts (at the latest, when your Claude session ends), and they don't come along when the app goes online: there, real people log in with their own Bazaar accounts and join through your invites.

If Claude runs somewhere other than your computer (a cloud session), links like `localhost` can't open in your browser, so it builds against your real Bazaar account instead. To test sharing then, use a second Bazaar account in a private window. When Claude can't tell where it's running, it asks you once.

## Trying it without installing

You can use the plugin without installing it: start Claude Code (the command line) with the plugin's folder.

```
claude --plugin-dir <path>/ai-plugin
```

Replace `<path>` with the folder where you saved the Bazaar repository. The plugin is loaded for that session only. Start it in an empty folder for a new app, or in an app's folder to keep working on it.

## Install

To have the plugin every time:

### Claude desktop app

1. Open the Claude desktop app and go to the plugins area (Settings, then Plugins).
2. Add a marketplace and enter the location of the Bazaar repository (a folder on your computer, or `bzr-sys/bazaar`).
3. Choose the `bazaar` marketplace and install the `bazaar` plugin.
4. Restart the app so the plugin starts.

### Claude Code (command line)

```
/plugin marketplace add <path-or-repo>
/plugin install bazaar@bazaar
```

Replace `<path-or-repo>` with the folder where you saved the Bazaar repository, or `bzr-sys/bazaar`. Restart Claude Code afterwards.

### Other agents

- **Skills:** copy the folders in `skills/` to where your agent reads skills (each holds a `SKILL.md`).
- **Tools:** add two MCP servers over stdio: `npx -y @bzr/bazaar-cli mcp` (your Bazaar account) and `npx -y @bzr/bazaar-cli mcp --dev` (the test copy). An agent that speaks MCP over HTTP can use your Bazaar's `/mcp` instead of the first.
- The skills call the tools by their names (`bazaar_connect`, `apps_create`, …) and some steps (the browser, `!` commands) are written for Claude's apps: other agents may need a nudge there.

### What you need

- [Node.js](https://nodejs.org) 24 or newer (the tools run with `npx`), and git.
- A Bazaar account (to put an app online, or when Claude can't use the test copy).
- To put an app online: nothing to install. The first time, Claude asks you to sign in to surge.sh (or make a free account with your email) in your browser. For GitHub Pages instead: a GitHub account and the [GitHub CLI](https://cli.github.com) (`gh`).

Why not GitHub Pages by default: all GitHub Pages sites of one account share one address (`you.github.io`), and two Bazaar apps on one address overwrite each other's logins. On surge.sh each app gets its own address.

## Connecting your Bazaar account

The first time Claude needs your Bazaar account (when the app goes online, or straight away if you build against your real account), it connects for you (you can also just ask it to connect). Claude opens Bazaar's own consent page in your web browser and also gives you its address in the chat, in case the browser didn't open.

Log in to Bazaar if it asks, check what Claude will be allowed to do, and click **Allow**. Claude waits a few minutes and notices when you have; if it has stopped waiting, tell Claude you're done. No password or token ever goes through the chat. The connection is the Bazaar CLI's login on your computer (`bzr login` and `bzr mcp` share it), and you can end it any time in the dashboard under Account → Connected tools. If the page times out, Claude says so and opens a fresh one. If the connection later expires, ask Claude to connect again.

## Limitation: cloud sessions

The plugin runs on your own computer and opens pages in your own browser, so it works in the desktop app and the command line. It does not work well in cloud sessions (Claude running on a remote machine): the consent page can't hand the login back to it, and the test copy's `localhost` addresses can't open in your browser.

## Development

Layout of `ai-plugin`:

- `skills/`: the workflow skills. `bazaar` is the entry point and hands off to `bazaar-connect`, `bazaar-scope`, `bazaar-design`, `bazaar-build`, `bazaar-deploy`, `bazaar-console` and `bazaar-debug`.
- `.mcp.json`: the tools, from the Bazaar CLI (`cli/`, `bzr mcp`): `bazaar` (your real Bazaar account) and `bazaar-dev` (the test copy on your computer, with its own Bazaar mock). The tools' code lives in `mcp/` at the repo root.
- `hooks/`: a session-start hook that tells Claude whether it runs on your own computer (so it can use the test copy).
- `evals/`: scenario evals for the skills, plus tests for the starter template.
- `.ai-plugin/plugin.json` (and the repo root's `.ai-plugin/marketplace.json`): Claude's plugin format.

The starter template (`skills/bazaar-build/template/`) is not part of the workspace: it is what users copy and install with npm, so it keeps its own `package-lock.json`. Keep its `@bzr/bazaar` version in step with the SDK on release.

### Evals

Each skill has scenarios under `ai-plugin/evals/scenarios/<skill>/`: a user prompt, canned follow-up replies and plain-language pass criteria. The runner plays the conversation with a real `claude -p` session against a local Bazaar mock (never the real Bazaar), then a judge marks each criterion. Results go to `ai-plugin/evals/results/` (not committed); each skill's `RESULTS.md` records its runs. Details are in [`evals/README.md`](evals/README.md). The evals are not run in CI.

```
# one scenario, with the skills (GREEN)
bash ai-plugin/evals/run.sh ai-plugin/evals/scenarios/bazaar-connect/token-in-chat.md
# the same scenario without one skill (RED baseline, when writing or changing a skill)
bash ai-plugin/evals/run.sh ai-plugin/evals/scenarios/bazaar-connect/token-in-chat.md --without-skill bazaar-connect

# everything: all scenarios, the template test and the reference check
bash ai-plugin/evals/run-all.sh --sdk <bazaar-source>/sdk/src
```

`run-all.sh` prints a pass/fail table and exits non-zero if anything failed. `-j <n>` sets how many scenarios run at once (default 4); file or folder arguments limit which scenarios run. Without `--sdk` (or `BAZAAR_SDK_SRC`) the reference check is skipped. The scenarios are real Claude sessions, so a full run takes a while and costs money.

Other checks:

- `bash ai-plugin/evals/test-template.sh`: builds the `bazaar-build` starter template and checks the `bazaar-deploy` Pages workflow. With `--browser` it also logs in as two test people (you at `localhost`, Dana at `dana.localhost`) in one headless browser and checks each stays signed in as themselves. It uses Chrome or Chromium from `PATH` (or `CHROME=<path>`); without one it downloads Playwright's Chromium into `ai-plugin/evals/template-test/.browsers`, which doesn't run on every system (on NixOS it lacks libraries).
- `node ai-plugin/evals/check-references.mjs <bazaar-source>/sdk/src`: checks that every SDK call named in the skills' reference files exists in the SDK.

Prerequisites: `pnpm install` and `pnpm build` at the repo root (the evals run the workspace's `bzr mcp` and mock from `cli/dist/`), a logged-in `claude` CLI, and `node`, `npm`, `npx` and `git` installed outside your home directory (the eval sandbox can't read it).

### Design history

The reasons behind the plugin's decisions, its specs and wire facts checked against Bazaar live in [bzrai's `docs/superpowers/`](https://github.com/alevy/bzrai/tree/main/docs/superpowers), where the plugin started.

## Licence

Apache 2.0 ([LICENSE](LICENSE)). See [LICENSING.md](../LICENSING.md).

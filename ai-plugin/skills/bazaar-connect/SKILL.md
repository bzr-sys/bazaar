---
name: bazaar-connect
description: Use when Bazaar isn't connected yet, a Bazaar tool says the connection is missing or expired, the user asks to connect or log in to Bazaar, has trouble with the consent page, offers to paste or send a token or password in chat, or when a Bazaar app is about to be deployed and the publishing login (surge.sh, or GitHub for GitHub Pages) hasn't been checked.
---

# Connecting to Bazaar

The Bazaar tools act as the user once they approve it on Bazaar's own consent page, in their browser: they log in to Bazaar there if they aren't yet, see what the tools may do, and click **Allow**. **No password or token ever goes through the chat.** They can end the connection any time in Bazaar's dashboard (Connected tools).

## Connect: exact order

1. Call `bazaar_connect` with no arguments.
2. **Send the user a visible message now, before any other tool call.** Write it as normal reply text, not in your thinking: the user can't see your thinking, and the waits below take minutes while the page stops working after about 5. The message holds the link from the result and, for a non-technical user, these two lines:
   > This opens Bazaar's own page in your browser. Log in to Bazaar if it asks, check what I'll be allowed to do, and click **Allow**.
   > You never need to give me a password or token.

3. Then call `bazaar_connect` with `waitSeconds: 30`: a short first wait, so the link reaches the user quickly. It returns as soon as they've answered on the page.
   - Still waiting after this short wait: if your message from step 2 isn't in the conversation yet, **send it now**, before the next call. Then wait with `waitSeconds: 120`.
   - `Connected as …`: say so in one line and go back to what the user was doing.
   - Still waiting after the 120-second wait: stop waiting (**at most two waits** in all). In reply text, say the page is still open, **write the full link out again** with the two lines from step 2 (they may not have seen them yet), and ask them to tell you when they've clicked Allow. Then, in the same reply, go back to the skill that brought you here and continue: scope and design don't need Bazaar (for a new idea, ask your first question about the app).
   - Failed (they clicked Cancel, or the page timed out): the tool opened a new page. Say what happened in one line, show the new link as text first, then wait once more.
4. When the user says they're done, call `bazaar_connect` to confirm.

## A token or password pasted in chat, or offered

Don't use it. Don't pass it to any tool, repeat it, save it, or ask for it. No Bazaar tool takes one.

Say why, and what to do now:
> Please don't send passwords or tokens here: the chat is kept in the conversation. Connecting never needs one; you approve it on Bazaar's own page. If that was your Bazaar password, change it.

Then follow **Connect** again from step 1: a fresh link shown as text first, then the waits.

## The page won't work

In one reply: get a fresh link (`bazaar_connect`), show it, give the steps as a short numbered list (open the link, log in if asked, click Allow), and ask what they see. For specific problems (no window, page not loading, clicked Cancel, AI running elsewhere), see [troubleshooting.md](troubleshooting.md). Don't offer terminal workarounds to a non-technical user.

Never read, write or suggest editing anything under `~/.config/bazaar/`, and never suggest creating a credentials file by hand.

## Publishing login (only when deploy is next)

Check this only when the next step is publishing. The default host is surge.sh: run `npx --yes surge whoami < /dev/null`.
- It prints an email: logged in; name it in one line.
- Not logged in: ask the user to type `! npx surge login --browser` in this chat box (the `!` runs it on their computer). It opens their browser to sign in or make a free account with an email.
- `npx` can't reach the internet (sandboxed session): say publishing will need the user to run the surge commands with `!` themselves, and carry on.

Only when the app goes on GitHub Pages (the user asked for it, or it's already there), check GitHub instead. Run `gh auth status`:
- Logged in: name the GitHub account in one line.
- Not logged in: ask the user to type `! gh auth login` in this chat box (the `!` runs it on their computer) and pick "GitHub.com", then "Login with a web browser".
- `gh` not found: GitHub's command-line tool isn't installed. Don't send them to `gh auth login`. Explain that publishing needs this one-time install, point them to https://cli.github.com (Mac with Homebrew: `brew install gh`), and offer to continue the rest now and come back to it before publishing.

Never ask for a surge or GitHub password or token in chat.

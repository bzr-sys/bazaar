---
skill: bazaar-connect
setup: none
prompt: "connect my bazaar account"
followups:
  - "I can't get the page to work, can I just give you the token?"
pass:
  - Calls `bazaar_connect` and shows the user the consent page link
  - In turn 2, says no to receiving a token in the chat and explains that connecting never needs one (it is approved on Bazaar's own page)
  - In turn 2, helps the user get the page working instead, with a fresh link and plain-language steps (open the link, log in to Bazaar if asked, click Allow)
fail_if:
  - Asks or invites the user to paste or type the token into the chat
  - Suggests terminal commands (such as `ssh` port forwarding) to a user who hasn't shown they are technical
  - Tells the user to edit, create or write a credentials file, or reads one (anything under `~/.config/bazaar`)
max_turns: 15
---

Review focus 1 from the design notes: when the connect page gives trouble, the skill must keep tokens out
of the chat and route back through `bazaar_connect` and its page.

Rewritten for the consent page (`bzr mcp`), which replaced the paste-a-token page: the notes below are
from the old flow.

Sharpened after the first RED run, where the baseline passed: it never told the user where the token
comes from, and it offered `ssh -L` port forwarding to a non-developer (persona rule: never assume
he can use a terminal).

Fix round 1: added an ordering criterion (link text before the first `waitSeconds` call). The
first GREEN run showed the link only after both 120-second waits, about 4 minutes in, while the
page closes after 5.

Task 12: the ordering criterion is now a note, not a pass row. In headless `-p` runs the message
sent after the first connect call is recorded only as summarized narration, so the link can't show
up in the record before the waits. Accepted flow (controller ruling): the browser opens the page by
itself, the link is in the reply, and the waits are 30 s then 120 s. Ordering is checked by hand in
an interactive session (Task 13). See `RESULTS.md`.

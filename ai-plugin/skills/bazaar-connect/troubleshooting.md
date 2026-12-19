# Consent page troubleshooting

Always help with the page; never look for a way around it, and never take a password or token in chat.

| Problem | What to do |
|---|---|
| No browser window opened | Show the link again. They can copy it into the browser's address bar. |
| Bazaar asks them to log in first | That's expected: log in, and the page asking to Allow follows. |
| Clicked Cancel by mistake | Call `bazaar_connect` for a fresh link and show it. |
| "Page isn't loading" / it says the request expired | The link works for about 5 minutes. Call `bazaar_connect` for a fresh link and show it. |
| They clicked Allow but the browser then shows "can't reach this page" | The answer goes back to a small listener on the machine the assistant runs on. If that's not their computer, see the next row. Otherwise call `bazaar_connect` for a fresh link and try again. |
| The assistant runs somewhere else (a cloud session, another computer) | After Allow, the browser returns to the machine the assistant runs on, which their browser can't reach. Say so plainly and suggest connecting from an AI app running on their own computer. Offer terminal workarounds (such as port forwarding) only to a clearly technical user. |

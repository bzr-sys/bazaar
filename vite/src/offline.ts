const escape = (v: string) =>
  v
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;");

/** A plain page for a page that isn't cached, without a connection */
export function offlinePage(
  name: string,
  base: string,
  theme: string,
  background: string,
): string {
  return `<!doctype html>
<html lang="en">
  <head>
    <meta charset="utf-8" />
    <meta name="viewport" content="width=device-width, initial-scale=1" />
    <meta name="theme-color" content="${escape(theme)}" />
    <title>${escape(name)}: offline</title>
    <style>
      body { margin: 0; min-height: 100vh; display: grid; place-items: center;
        font-family: system-ui, sans-serif; background: ${escape(background)}; color: #222;
        padding: 24px; box-sizing: border-box; text-align: center; }
      @media (prefers-color-scheme: dark) { body { color: #eee; } }
      img { width: 72px; height: 72px; }
      button { font: inherit; padding: 8px 20px; border-radius: 8px; border: 1px solid currentColor;
        background: transparent; color: inherit; cursor: pointer; }
    </style>
  </head>
  <body>
    <main>
      <img src="${escape(base)}icon-192.png" alt="" />
      <h1>You're offline</h1>
      <p>${escape(name)} needs a connection to open this page.</p>
      <button onclick="location.reload()">Try again</button>
    </main>
  </body>
</html>
`;
}

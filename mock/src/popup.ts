/**
 * The mock's purchase and selling popups: one page each, no build step. The
 * dashboard on the same origin keeps the login token in localStorage.
 */
export function popupPage(kind: "purchase" | "market"): string {
  return `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>${kind === "purchase" ? "Purchase" : "Selling"} (mock)</title>
<style>
  body { font-family: system-ui, sans-serif; margin: 0; padding: 16px; color: #1f2328; background: #fff; }
  main { max-width: 480px; margin: 0 auto; }
  h1 { font-size: 1.25rem; margin: 0 0 4px; }
  .note { color: #59636e; margin: 0 0 16px; }
  .row { display: flex; align-items: center; justify-content: space-between; gap: 12px; padding: 12px 0; border-top: 1px solid #d1d9e0; }
  .row div { min-width: 0; overflow-wrap: anywhere; }
  .price { color: #59636e; font-size: 0.9rem; }
  button { font: inherit; padding: 8px 14px; border-radius: 6px; border: 1px solid #1f883d; background: #1f883d; color: #fff; cursor: pointer; white-space: nowrap; }
  button.secondary { background: #fff; color: #1f2328; border-color: #d1d9e0; }
  .error { color: #d1242f; margin: 12px 0; }
</style>
</head>
<body>
<main>
<h1>${kind === "purchase" ? "Purchase" : "Selling"}</h1>
<p class="note">Mock Bazaar: no payment is taken.</p>
<div id="content"></div>
<p class="error" id="error" role="alert"></p>
</main>
<script>
const kind = ${JSON.stringify(kind)};
const content = document.getElementById("content");
const errorBox = document.getElementById("error");
const token = localStorage.getItem("token");

function el(tag, text, attrs) {
  const node = document.createElement(tag);
  if (text != null) node.textContent = text;
  Object.assign(node, attrs || {});
  return node;
}

async function call(method, path, body) {
  const res = await fetch("/api/v1/mock" + path, {
    method,
    headers: { authorization: "Bearer " + token, "content-type": "application/json" },
    body: body ? JSON.stringify(body) : undefined,
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(data.message || res.statusText);
  return data;
}

function price(p) {
  const amount = (p.costInCents / 100).toFixed(2) + " " + p.currency.toUpperCase();
  return p.repeatInterval === "never" ? amount : amount + " / " + p.repeatInterval;
}

function row(product, label, action, secondary) {
  const r = el("div", null, { className: "row" });
  const text = el("div");
  text.append(el("strong", product.name), el("div", price(product), { className: "price" }));
  r.append(text);
  if (label) {
    const b = el("button", label, { className: secondary ? "secondary" : "" });
    b.onclick = async () => {
      errorBox.textContent = "";
      try { await action(); window.close(); }
      catch (e) { errorBox.textContent = e.message; }
    };
    r.append(b);
  }
  return r;
}

async function purchase() {
  const query = location.search;
  const { products, purchase } = await call("GET", "/popup" + query);
  if (purchase) {
    const current = products.find((p) => p.id === purchase.productId);
    content.append(el("p", purchase.canceled ? "Canceled: runs until the period ends." : "You have this."));
    if (current) {
      content.append(purchase.canceled
        ? row(current, "Resume", () => call("PUT", "/purchases/" + purchase.id, { canceled: false }))
        : row(current, "Cancel", () => call("PUT", "/purchases/" + purchase.id, { canceled: true }), true));
    }
    for (const p of products) {
      if (p.id === purchase.productId) continue;
      content.append(row(p, "Switch", () => call("PUT", "/purchases/" + purchase.id, { productId: p.id })));
    }
    return;
  }
  if (products.length === 0) content.append(el("p", "Nothing to buy here."));
  for (const p of products) {
    content.append(row(p, "Buy", () => call("POST", "/purchases", { productId: p.id })));
  }
}

function market() {
  content.append(el("p", "Selling is set up: anyone can create products, and buying them takes no payment."));
  const b = el("button", "Close");
  b.onclick = () => window.close();
  content.append(b);
}

if (token == null) {
  content.append(el("p", "Log in first, then open this again."));
  content.append(el("a", "Log in", { href: "/login" }));
} else if (kind === "purchase") {
  purchase().catch((e) => { errorBox.textContent = e.message; });
} else {
  market();
}
</script>
</body>
</html>`;
}

// Send the shopping list to Instacart, which answers with a link that opens Instacart with those
// items ready to add to a cart. Needs INSTACART_API_KEY (from dashboard.instacart.com). A development
// key works against Instacart's test server, so set INSTACART_ENV=development with one.
const clip = (s, n) => String(s || "").trim().slice(0, n);

function instacartKey(env = process.env) {
  return clip(env.INSTACART_API_KEY, 200).replace(/^["']|["']$/g, "") || null;
}

async function shoppingLink(items, { env = process.env, fetchImpl = globalThis.fetch } = {}) {
  const key = instacartKey(env);
  if (!key) throw Object.assign(new Error("INSTACART_API_KEY is not set"), { code: "no-key" });
  const names = [...new Set((items || []).map((n) => clip(n, 80).toLowerCase()).filter(Boolean))].slice(0, 60);
  if (!names.length) throw Object.assign(new Error("nothing to send"), { code: "empty", status: 400 });
  const host = /^dev/i.test(env.INSTACART_ENV || "") ? "https://connect.dev.instacart.tools" : "https://connect.instacart.com";
  const res = await fetchImpl(host + "/idp/v1/products/products_link", {
    method: "POST",
    headers: { Authorization: "Bearer " + key, "Content-Type": "application/json", Accept: "application/json" },
    body: JSON.stringify({ title: "Elf supplies", link_type: "shopping_list", expires_in: 30, line_items: names.map((name) => ({ name })) }),
    signal: AbortSignal.timeout(20000)
  });
  if (!res.ok) {
    let reason = "";
    try { const j = await res.json(); reason = clip(j.error && j.error.message || j.message || JSON.stringify(j.errors || j), 200); } catch (e) { /* no body */ }
    throw Object.assign(new Error("Instacart answered " + res.status + (reason ? ": " + reason : "")), { code: "error", reason: (res.status + " " + reason).trim() });
  }
  const data = await res.json();
  if (!/^https?:\/\//.test(String(data.products_link_url || ""))) throw Object.assign(new Error("Instacart sent no link"), { code: "error" });
  return data.products_link_url;
}

module.exports = { shoppingLink, instacartKey };

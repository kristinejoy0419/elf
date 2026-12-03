const test = require("node:test");
const assert = require("node:assert");
const { shoppingLink } = require("../server/instacart");

test("sends the list to Instacart and returns its link", async () => {
  let sent;
  const fetchImpl = async (url, opts) => { sent = { url, opts }; return new Response(JSON.stringify({ products_link_url: "https://www.instacart.com/store/shopping_lists/123" }), { status: 200 }); };
  const url = await shoppingLink(["Candy", "eggs", "candy"], { env: { INSTACART_API_KEY: "keys.abc" }, fetchImpl });
  assert.strictEqual(url, "https://www.instacart.com/store/shopping_lists/123");
  assert.strictEqual(sent.url, "https://connect.instacart.com/idp/v1/products/products_link");
  assert.strictEqual(sent.opts.headers.Authorization, "Bearer keys.abc");
  assert.deepStrictEqual(JSON.parse(sent.opts.body).line_items, [{ name: "candy" }, { name: "eggs" }]);
});

test("development keys use Instacart's test server; errors carry the reason", async () => {
  let host;
  const fetchImpl = async (url) => { host = url; return new Response(JSON.stringify({ error: { message: "Unauthorized" } }), { status: 401 }); };
  await assert.rejects(shoppingLink(["eggs"], { env: { INSTACART_API_KEY: "k", INSTACART_ENV: "development" }, fetchImpl }), (e) => e.reason === "401 Unauthorized");
  assert.match(host, /^https:\/\/connect\.dev\.instacart\.tools\//);
  await assert.rejects(shoppingLink(["eggs"], { env: {} }), (e) => e.code === "no-key");
});

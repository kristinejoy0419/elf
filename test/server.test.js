const test = require("node:test");
const assert = require("node:assert");
const server = require("../server");

test("serves the app files and nothing else", async (t) => {
  await new Promise((r) => server.listen(0, r));
  t.after(() => server.close());
  const base = "http://localhost:" + server.address().port;
  const home = await fetch(base + "/");
  assert.strictEqual(home.status, 200);
  assert.match(await home.text(), /Elf on the Shelf/);
  assert.strictEqual((await fetch(base + "/app.js")).status, 200);
  assert.strictEqual((await fetch(base + "/package.json")).status, 404);
  assert.strictEqual((await fetch(base + "/../server.js")).status, 404);
});

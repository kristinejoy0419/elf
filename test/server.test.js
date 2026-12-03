const test = require("node:test");
const assert = require("node:assert");
const server = require("../server");

test("serves the app files and nothing else", async (t) => {
  await new Promise((r) => server.listen(0, r));
  t.after(() => server.close());
  const base = "http://localhost:" + server.address().port;
  const home = await fetch(base + "/");
  assert.strictEqual(home.status, 200);
  assert.match(await home.text(), /Elf on my Shelf/);
  assert.strictEqual((await fetch(base + "/app.js")).status, 200);
  assert.strictEqual((await fetch(base + "/package.json")).status, 404);
  assert.strictEqual((await fetch(base + "/../server.js")).status, 404);
});

test("saved planners keep photos small and limited", () => {
  const { photoProblem, MAX_PHOTOS } = require("../server");
  const photo = (n) => "data:image/jpeg;base64," + "A".repeat(n);
  assert.strictEqual(photoProblem({ schedule: { "2026-12-01": [{ id: "a", photo: photo(50000) }] } }), null);
  assert.strictEqual(photoProblem({ schedule: { "2026-12-01": [{ id: "a", photo: photo(300 * 1024) }] } }), "photo-too-big");
  assert.strictEqual(photoProblem({ schedule: { "2026-12-01": [{ id: "a", photo: "data:image/svg+xml;base64,AAAA" }] } }), "photo-too-big");
  const many = {};
  for (let i = 0; i <= MAX_PHOTOS; i++) many["d" + i] = [{ id: "a", photo: photo(10) }];
  assert.strictEqual(photoProblem({ schedule: many }), "too-many-photos");
  assert.strictEqual(photoProblem({}), null);
});

test("only a real-looking Google client ID is passed to the browser", () => {
  const { googleClientId } = require("../server");
  const good = "123456789-abcdef123.apps.googleusercontent.com";
  assert.strictEqual(googleClientId({ GOOGLE_CLIENT_ID: good }), good);
  assert.strictEqual(googleClientId({ GOOGLE_CLIENT_ID: ' "' + good + '" ' }), good);
  assert.strictEqual(googleClientId({ GOOGLE_CLIENT_ID: "123456789-abcSUPABASE_SECRET_KEY=sb_secret_xyz.apps.googleusercontent.com" }), null);
  assert.strictEqual(googleClientId({ GOOGLE_CLIENT_ID: good + "\nSUPABASE_SECRET_KEY=sb_secret_xyz" }), null);
  assert.strictEqual(googleClientId({}), null);
});

const test = require("node:test");
const assert = require("node:assert");
const fs = require("fs");
const os = require("os");
const path = require("path");
process.env.ELF_DATA_DIR = fs.mkdtempSync(path.join(os.tmpdir(), "elf-pool-"));
const pool = require("../server/pool");
const { matches, haveAll } = require("../server/feed");

const env = {};
const alice = { sub: "alice" }, bob = { sub: "bob" };
const yes = async () => ({ ok: true, title: "Elf zip-lines across the kitchen", needs: ["string", "toy car"], steps: ["Tie string"], tags: ["silly"] });
const no = async () => ({ ok: false, title: "20 ideas", needs: ["string"], steps: [], tags: [] });

test("shared inspo shows to other people who have everything it needs, not to its owner", async () => {
  pool.clearCache();
  const r = await pool.share(alice, "aaaaaaaaaaaaaaaa", Buffer.from("x"), { env, describe: yes });
  assert.deepStrictEqual(r, { shared: true, title: "Elf zip-lines across the kitchen" });
  assert.strictEqual((await pool.matching(["string", "books"], bob, { env, matches, haveAll })).length, 0, "missing the toy car");
  const forBob = await pool.matching(["string", "toy cars", "books"], bob, { env, matches, haveAll });
  assert.strictEqual(forBob.length, 1);
  assert.strictEqual(forBob[0].source, "Another mom");
  assert.deepStrictEqual(forBob[0].uses, ["string", "toy cars"]);
  assert.ok(!JSON.stringify(forBob).includes("owner"));
  assert.strictEqual((await pool.matching(["string"], alice, { env, matches, haveAll })).length, 0);
  assert.strictEqual((await pool.matching(["books"], bob, { env, matches, haveAll })).length, 0);
  const pid = forBob[0].id.slice("shared-".length);
  assert.strictEqual((await pool.find(pid, { env })).id, "aaaaaaaaaaaaaaaa");
});

test("turning sharing off, or a screenshot that isn't one setup, keeps it out", async () => {
  await pool.unshare(alice, "aaaaaaaaaaaaaaaa", { env });
  assert.strictEqual((await pool.matching(["string"], bob, { env, matches, haveAll })).length, 0);
  const r = await pool.share(alice, "bbbbbbbbbbbbbbbb", Buffer.from("x"), { env, describe: no });
  assert.deepStrictEqual(r, { shared: false, reason: "not-a-setup" });
  const down = await pool.share(alice, "bbbbbbbbbbbbbbbb", Buffer.from("x"), { env, describe: async () => { throw new Error("503"); } });
  assert.strictEqual(down.reason, "ai-down");
  assert.strictEqual((await pool.matching(["string"], bob, { env, matches, haveAll })).length, 0);
});

test("isShared tells whether a screenshot is in the pool, so deleting it keeps it for others", async () => {
  pool.clearCache();
  await pool.share(bob, "cccccccccccccccc", Buffer.from("x"), { env, describe: yes });
  assert.strictEqual(await pool.isShared(bob, "cccccccccccccccc", { env }), true);
  assert.strictEqual(await pool.isShared(alice, "cccccccccccccccc", { env }), false);
  await pool.unshare(bob, "cccccccccccccccc", { env });
  assert.strictEqual(await pool.isShared(bob, "cccccccccccccccc", { env }), false);
});

test("the same idea saved by several moms shows once", async () => {
  pool.clearCache();
  const carol = { sub: "carol" }, dana = { sub: "dana" };
  const fish = (title) => async () => ({ ok: true, title, needs: ["goldfish crackers"], steps: [], tags: [] });
  await pool.share(alice, "1111111111111111", Buffer.from("x"), { env, describe: fish("Elf fishing for Goldfish") });
  await pool.share(carol, "2222222222222222", Buffer.from("x"), { env, describe: fish("Fishing for goldfish crackers") });
  await pool.share(carol, "3333333333333333", Buffer.from("x"), { env, describe: fish("Goldfish cracker snowman") });
  const got = await pool.matching(["goldfish crackers"], dana, { env, matches, haveAll, limit: 10 });
  assert.strictEqual(got.length, 2);
  assert.ok(pool.sameTitle("Elf fishing for Goldfish", "Fishing for goldfish crackers"));
  assert.ok(!pool.sameTitle("Elf fishing for Goldfish", "Goldfish cracker snowman"));
});

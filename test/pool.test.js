const test = require("node:test");
const assert = require("node:assert");
const fs = require("fs");
const os = require("os");
const path = require("path");
process.env.ELF_DATA_DIR = fs.mkdtempSync(path.join(os.tmpdir(), "elf-pool-"));
const pool = require("../server/pool");
const { matches } = require("../server/feed");

const env = {};
const alice = { sub: "alice" }, bob = { sub: "bob" };
const yes = async () => ({ ok: true, title: "Elf zip-lines across the kitchen", needs: ["string", "toy car"], steps: ["Tie string"], tags: ["silly"] });
const no = async () => ({ ok: false, title: "20 ideas", needs: ["string"], steps: [], tags: [] });

test("shared inspo shows to other people whose props match, not to its owner", async () => {
  pool.clearCache();
  const r = await pool.share(alice, "aaaaaaaaaaaaaaaa", Buffer.from("x"), { env, describe: yes });
  assert.deepStrictEqual(r, { shared: true, title: "Elf zip-lines across the kitchen" });
  const forBob = await pool.matching(["string", "books"], bob, { env, matches });
  assert.strictEqual(forBob.length, 1);
  assert.strictEqual(forBob[0].source, "Another mom");
  assert.deepStrictEqual(forBob[0].uses, ["string"]);
  assert.ok(!JSON.stringify(forBob).includes("owner"));
  assert.strictEqual((await pool.matching(["string"], alice, { env, matches })).length, 0);
  assert.strictEqual((await pool.matching(["books"], bob, { env, matches })).length, 0);
  const pid = forBob[0].id.slice("shared-".length);
  assert.strictEqual((await pool.find(pid, { env })).id, "aaaaaaaaaaaaaaaa");
});

test("turning sharing off, or a screenshot that isn't one setup, keeps it out", async () => {
  await pool.unshare(alice, "aaaaaaaaaaaaaaaa", { env });
  assert.strictEqual((await pool.matching(["string"], bob, { env, matches })).length, 0);
  const r = await pool.share(alice, "bbbbbbbbbbbbbbbb", Buffer.from("x"), { env, describe: no });
  assert.deepStrictEqual(r, { shared: false, reason: "not-a-setup" });
  const down = await pool.share(alice, "bbbbbbbbbbbbbbbb", Buffer.from("x"), { env, describe: async () => { throw new Error("503"); } });
  assert.strictEqual(down.reason, "ai-down");
  assert.strictEqual((await pool.matching(["string"], bob, { env, matches })).length, 0);
});

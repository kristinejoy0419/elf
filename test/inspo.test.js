const test = require("node:test");
const assert = require("node:assert");
const fs = require("fs");
const os = require("os");
const path = require("path");

test("saves, reads back and deletes a person's own inspo screenshots", async (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "elf-inspo-"));
  process.env.ELF_DATA_DIR = dir;
  t.after(() => { delete process.env.ELF_DATA_DIR; fs.rmSync(dir, { recursive: true, force: true }); });
  const { addInspo, getInspo, deleteInspo, MAX_PER_PERSON } = require("../server/inspo");
  const env = {}; // no Supabase: files on disk
  const me = { sub: "me" }, you = { sub: "you" };
  const jpeg = "data:image/jpeg;base64," + Buffer.from([0xff, 0xd8, 0xff, 0xe0, 1, 2, 3]).toString("base64");

  const id = await addInspo(me, jpeg, 0, { env });
  assert.match(id, /^[a-f0-9]{16}$/);
  assert.ok((await getInspo(me, id, { env })).length > 0);
  assert.strictEqual(await getInspo(you, id, { env }), null, "nobody else can see it");
  assert.strictEqual(await getInspo(me, "../../x", { env }), null);

  await assert.rejects(addInspo(me, "data:image/png;base64,iVBORw0KGgo=", 0, { env }), (e) => e.code === "bad-image");
  await assert.rejects(addInspo(me, "data:image/jpeg;base64," + Buffer.alloc(800 * 1024, 0xff).toString("base64"), 0, { env }), (e) => e.code === "inspo-too-big");
  await assert.rejects(addInspo(me, jpeg, MAX_PER_PERSON, { env }), (e) => e.code === "too-many-inspo");

  await deleteInspo(me, id, { env });
  assert.strictEqual(await getInspo(me, id, { env }), null);
});

test("checkStorage says why Supabase refused, without the key", async () => {
  const { checkStorage } = require("../server/inspo");
  const env = { SUPABASE_URL: "https://x.supabase.co", SUPABASE_SECRET_KEY: "sb_secret_abc123" };
  const calls = [];
  const fetchImpl = async (url, opts = {}) => {
    calls.push((opts.method || "GET") + " " + url.replace("https://x.supabase.co/storage/v1", ""));
    if (url.endsWith("/bucket")) return new Response(JSON.stringify({ error: "Unauthorized", message: "invalid key sb_secret_abc123" }), { status: 403 });
    return new Response(JSON.stringify({ statusCode: "404", error: "Bucket not found", message: "Bucket not found" }), { status: 400 });
  };
  const r = await checkStorage({ env, fetchImpl });
  assert.strictEqual(r.ok, false);
  assert.match(r.reason, /making the bucket: Unauthorized/);
  assert.ok(!r.reason.includes("abc123"));
  assert.deepStrictEqual(calls, ["POST /object/elf-inspo/_check/ping.jpg", "POST /bucket"]);
});

test("a brief Supabase 5xx is retried, and an HTML error page becomes a short reason", async () => {
  const { addInspo } = require("../server/inspo");
  const env = { SUPABASE_URL: "https://x.supabase.co", SUPABASE_SECRET_KEY: "k" };
  const jpeg = "data:image/jpeg;base64," + Buffer.from([0xff, 0xd8, 1, 2, 3]).toString("base64");
  const html = "<!DOCTYPE html><html><head><title>x.supabase.co | 520: Web server is returning an unknown error</title></head></html>";
  let n = 0;
  const flaky = async () => (++n === 1 ? { ok: false, status: 520, text: async () => html } : { ok: true, status: 200 });
  assert.match(await addInspo({ sub: "a" }, jpeg, 0, { env, fetchImpl: flaky }), /^[a-f0-9]{16}$/);
  const down = async () => ({ ok: false, status: 520, text: async () => html });
  await assert.rejects(addInspo({ sub: "a" }, jpeg, 0, { env, fetchImpl: down }), (e) => /520: Web server/.test(e.reason) && !/DOCTYPE/.test(e.reason));
});

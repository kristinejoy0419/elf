const test = require("node:test");
const assert = require("node:assert");
const pictures = require("../server/pictures");

const PNG = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 1, 2, 3]);
const env = { GEMINI_API_KEY: "g", SUPABASE_URL: "https://db.example.co", SUPABASE_SECRET_KEY: "s" };
const idea = { id: "blog-x", url: "https://blog.example.com/elf-zip-line", title: "Elf rides a zip line" };

// A pretend Gemini plus Supabase Storage.
function fakeWorld({ geminiStatus = 200 } = {}) {
  const store = new Map();
  const calls = [];
  const fetchImpl = async (url, init = {}) => {
    calls.push({ url, init });
    if (url.includes("generativelanguage")) {
      if (geminiStatus !== 200) return { ok: false, status: geminiStatus, json: async () => ({}) };
      return { ok: true, status: 200, json: async () => ({ candidates: [{ content: { parts: [{ inlineData: { mimeType: "image/png", data: PNG.toString("base64") } }] } }] }) };
    }
    const m = url.match(/\/storage\/v1\/object\/elf-pictures\/(\w+)$/);
    if (m && init.method === "POST") { store.set(m[1], init.body); return { ok: true, status: 200, text: async () => "" }; }
    if (m) {
      const buf = store.get(m[1]);
      return buf ? { ok: true, status: 200, arrayBuffer: async () => buf } : { ok: false, status: 400, arrayBuffer: async () => Buffer.alloc(0) };
    }
    return { ok: false, status: 404, text: async () => "" };
  };
  return { fetchImpl, calls, store };
}

test("draws a missing picture once, saves it, and serves the saved copy after", async () => {
  pictures.reset();
  const world = fakeWorld();
  const ideas = [{ ...idea }];
  pictures.remember(ideas, { text: { "blog-x": "string and a toy car" } });
  const key = ideas[0].pictureKey;
  assert.match(key, /^[a-f0-9]{24}$/);

  const pic = await pictures.pictureFor(key, { env, fetchImpl: world.fetchImpl });
  assert.strictEqual(pic.type, "image/png");
  const asked = world.calls.find((c) => c.url.includes("generativelanguage"));
  const prompt = JSON.parse(asked.init.body).contents[0].parts[0].text;
  assert.ok(prompt.includes("Elf rides a zip line") && prompt.includes("string and a toy car") && /realistic photograph/i.test(prompt));
  assert.ok(world.store.has(key));

  const again = await pictures.pictureFor(key, { env, fetchImpl: world.fetchImpl });
  assert.strictEqual(again.type, "image/png");
  assert.strictEqual(world.calls.filter((c) => c.url.includes("generativelanguage")).length, 1, "made only once");

  const later = [{ ...idea }];
  pictures.remember(later);
  assert.strictEqual(later[0].aiPicture, "/api/picture/" + key);
});

test("only ideas the feed found can get a picture", async () => {
  pictures.reset();
  const world = fakeWorld();
  await assert.rejects(pictures.pictureFor("a".repeat(24), { env, fetchImpl: world.fetchImpl }), (e) => e.code === "not-found");
  await assert.rejects(pictures.pictureFor("../etc/passwd", { env, fetchImpl: world.fetchImpl }), (e) => e.code === "not-found");
  assert.ok(!world.calls.some((c) => c.url.includes("generativelanguage")));
});

test("a refused key pauses pictures instead of asking again and again", async () => {
  pictures.reset();
  const world = fakeWorld({ geminiStatus: 429 });
  const ideas = [{ ...idea }, { ...idea, url: "https://b.example.com/elf-two", title: "Elf two" }];
  pictures.remember(ideas);
  await assert.rejects(pictures.pictureFor(ideas[0].pictureKey, { env, fetchImpl: world.fetchImpl }), (e) => e.code === "unavailable");
  await assert.rejects(pictures.pictureFor(ideas[1].pictureKey, { env, fetchImpl: world.fetchImpl }), (e) => e.code === "unavailable");
  assert.strictEqual(world.calls.filter((c) => c.url.includes("generativelanguage")).length, 1);
});

test("stops at the daily limit, and is off without a key or with AI_PICTURES=off", async () => {
  pictures.reset();
  const world = fakeWorld();
  const ideas = [{ ...idea }, { ...idea, url: "https://b.example.com/elf-two", title: "Elf two" }];
  pictures.remember(ideas);
  const capped = { ...env, AI_PICTURES_PER_DAY: "1" };
  await pictures.pictureFor(ideas[0].pictureKey, { env: capped, fetchImpl: world.fetchImpl });
  await assert.rejects(pictures.pictureFor(ideas[1].pictureKey, { env: capped, fetchImpl: world.fetchImpl }), (e) => e.code === "limit");
  assert.strictEqual(pictures.enabled({}), false);
  assert.strictEqual(pictures.enabled({ ...env, AI_PICTURES: "off" }), false);
  assert.strictEqual(pictures.enabled(env), true);
});

const test = require("node:test");
const assert = require("node:assert");
const { suggestIdeas, buildPrompt } = require("../server/ai");

const profile = {
  props: ["Mason jars", "Fairy lights"], shelf: "Mantel", interests: ["Dinosaurs"], note: "hates messy crafts",
  history: [{ title: "Jar-lantern ledge", done: true, comment: "Ran straight to see it!" }],
  custom: [{ title: "Elf zip line", needs: ["string"] }]
};

test("the prompt carries props, interests, notes, history and your own ideas", () => {
  const p = buildPrompt(profile);
  for (const s of ["Mason jars", "Dinosaurs", "hates messy crafts", "Ran straight to see it!", "Elf zip line", "Mantel"]) assert.ok(p.includes(s), s);
});

test("turns Gemini's answer into ideas", async () => {
  let sent;
  const fetchImpl = async (url, init) => {
    sent = { url, init };
    const ideas = [{ title: "Dino jar", needs: ["Mason jars"], steps: ["Put dino in jar", "Elf guards it"], minutes: 8, tags: ["Dinosaurs"], why: "He loves dinos" },
                   { title: "", needs: [], steps: [], minutes: 5 }];
    return { ok: true, json: async () => ({ candidates: [{ content: { parts: [{ text: JSON.stringify(ideas) }] } }] }) };
  };
  const ideas = await suggestIdeas(profile, { env: { GEMINI_API_KEY: "g" }, fetchImpl });
  assert.match(sent.url, /generativelanguage\.googleapis\.com\/v1beta\/models\/gemini-flash-latest:generateContent$/);
  assert.strictEqual(sent.init.headers["x-goog-api-key"], "g");
  assert.strictEqual(ideas.length, 1, "empty ideas are dropped");
  assert.strictEqual(ideas[0].title, "Dino jar");
  assert.strictEqual(ideas[0].source, "AI");
  assert.deepStrictEqual(ideas[0].tags, ["dinosaurs"]);
  assert.match(ideas[0].id, /^ai-/);
});

test("reports a missing key and a busy free tier", async () => {
  await assert.rejects(suggestIdeas(profile, { env: {} }), (e) => e.code === "no-key");
  const busy = async () => ({ ok: false, status: 429, json: async () => ({}) });
  await assert.rejects(suggestIdeas(profile, { env: { GEMINI_API_KEY: "g" }, fetchImpl: busy }), (e) => e.code === "busy");
});

test("finds the Gemini key under common names", () => {
  const { geminiKey } = require("../server/ai");
  assert.strictEqual(geminiKey({ GEMINI_API_KEY: "a" }), "a");
  assert.strictEqual(geminiKey({ GOOGLE_API_KEY: "b" }), "b");
  assert.strictEqual(geminiKey({ gemini_api_key: ' "c" ' }), "c");
  assert.strictEqual(geminiKey({ GEMINI_API_KEY: "", GEMINI_KEY: "d" }), "d");
  assert.strictEqual(geminiKey({}), "");
});

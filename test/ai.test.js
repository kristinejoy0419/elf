const test = require("node:test");
const assert = require("node:assert");
const { suggestIdeas, buildPrompt } = require("../server/ai");

const profile = {
  props: ["Mason jars", "Fairy lights"], interests: ["Dinosaurs"], note: "hates messy crafts",
  history: [{ title: "Jar-lantern ledge", done: true, comment: "Ran straight to see it!" }],
  custom: [{ title: "Elf zip line", needs: ["string"] }]
};

test("the prompt carries props, interests, notes, history and your own ideas", () => {
  const p = buildPrompt(profile);
  for (const s of ["Mason jars", "Dinosaurs", "hates messy crafts", "Ran straight to see it!", "Elf zip line"]) assert.ok(p.includes(s), s);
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

test("when the model name isn't available, uses a Flash model the key can use, and reports Google's reason", async () => {
  const { callGemini } = require("../server/ai");
  const seen = [];
  const fetchImpl = async (url) => {
    seen.push(url.split("?")[0]);
    if (url.includes("/models?")) return { ok: true, status: 200, json: async () => ({ models: [
      { name: "models/gemini-2.5-flash", supportedGenerationMethods: ["generateContent"] },
      { name: "models/gemini-3-flash", supportedGenerationMethods: ["generateContent"] },
      { name: "models/gemini-3-flash-image", supportedGenerationMethods: ["generateContent"] }] }) };
    if (url.includes("gemini-flash-latest")) return { ok: false, status: 404, json: async () => ({ error: { message: "models/gemini-flash-latest is not found" } }) };
    if (url.includes("gemini-3-flash:")) return { ok: true, status: 200, json: async () => ({ ok: 1 }) };
    return { ok: false, status: 500, json: async () => ({}) };
  };
  assert.deepStrictEqual(await callGemini({}, { env: { GEMINI_API_KEY: "g" }, fetchImpl }), { ok: 1 });
  assert.ok(seen.some((u) => u.includes("gemini-3-flash:generateContent")));

  const denied = async () => ({ ok: false, status: 403, json: async () => ({ error: { message: "API key not valid" } }) });
  await assert.rejects(callGemini({}, { env: { GEMINI_API_KEY: "g", GEMINI_MODEL: "x" }, fetchImpl: denied }), (e) => e.reason === "API key not valid" && e.code === "error");
});

test("asks for quick answers, and a timeout says so", async () => {
  const { callGemini } = require("../server/ai");
  const bodies = [];
  const fetchImpl = async (url, init) => {
    const b = JSON.parse(init.body); bodies.push(b.generationConfig.thinkingConfig || null);
    if (b.generationConfig.thinkingConfig && b.generationConfig.thinkingConfig.thinkingLevel) return { ok: false, status: 400, json: async () => ({}) };
    return { ok: true, status: 200, json: async () => ({ ok: 1 }) };
  };
  await callGemini({ generationConfig: {} }, { env: { GEMINI_API_KEY: "g", GEMINI_MODEL: "gemini-flash-latest" }, fetchImpl });
  assert.deepStrictEqual(bodies, [{ thinkingLevel: "low" }, { thinkingBudget: 0 }]);

  const slow = async () => { throw Object.assign(new Error("timed out"), { name: "TimeoutError" }); };
  await assert.rejects(callGemini({}, { env: { GEMINI_API_KEY: "g", GEMINI_MODEL: "m" }, fetchImpl: slow }), (e) => e.code === "timeout");
});

test("when Google says the model is overloaded, another Flash model answers", async () => {
  const { callGemini } = require("../server/ai");
  const fetchImpl = async (url) => {
    if (url.includes("/models?")) return { ok: true, status: 200, json: async () => ({ models: [
      { name: "models/gemini-flash-latest", supportedGenerationMethods: ["generateContent"] },
      { name: "models/gemini-flash-lite-latest", supportedGenerationMethods: ["generateContent"] }] }) };
    if (url.includes("gemini-flash-lite-latest:")) return { ok: true, status: 200, json: async () => ({ ok: 2 }) };
    return { ok: false, status: 503, json: async () => ({ error: { message: "high demand" } }) };
  };
  assert.deepStrictEqual(await callGemini({}, { env: { GEMINI_API_KEY: "g", GEMINI_MODEL: "gemini-flash-latest" }, fetchImpl }), { ok: 2 });
});

test("when a Gemini model hangs, another Flash model answers in the time left", async () => {
  const { callGemini } = require("../server/ai");
  const asked = [];
  const fetchImpl = (url, opts = {}) => {
    if (url.includes("/models?")) return Promise.resolve({ ok: true, json: async () => ({ models: [{ name: "models/gemini-9-flash-lite", supportedGenerationMethods: ["generateContent"] }] }) });
    asked.push(url);
    if (url.includes("flash-lite")) return Promise.resolve({ ok: true, status: 200, json: async () => ({ candidates: [{ content: { parts: [{ text: "hi" }] } }] }) });
    return new Promise((resolve, reject) => opts.signal.addEventListener("abort", () => reject(Object.assign(new Error("t"), { name: "TimeoutError" }))));
  };
  const data = await callGemini({ contents: [] }, { env: { GEMINI_API_KEY: "k" }, fetchImpl, timeoutMs: 200 });
  assert.strictEqual(data.candidates[0].content.parts[0].text, "hi");
  assert.ok(asked.some((u) => u.includes("flash-lite")));
});

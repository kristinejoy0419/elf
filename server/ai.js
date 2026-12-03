// Smart suggestions from Google's Gemini API (GEMINI_API_KEY; free tier is enough).
// We send what the family has (props, interests, notes) and what they did and how their
// kid reacted, and ask for new setups that only use what they have.

const MODEL_DEFAULT = "gemini-flash-latest"; // Google keeps this alias pointing at the current Flash model

function clip(s, n) {
  return String(s || "").slice(0, n);
}

function buildPrompt(profile) {
  const history = (profile.history || []).slice(-30).map((h) =>
    "- " + clip(h.title, 120) + (h.done ? " (done)" : " (planned)") + (h.comment ? ': kid said "' + clip(h.comment, 200) + '"' : "")
  ).join("\n") || "- none yet";
  const own = (profile.custom || []).slice(-20).map((c) =>
    "- " + clip(c.title, 120) + (c.needs && c.needs.length ? " (uses " + c.needs.map((n) => clip(n, 40)).join(", ") + ")" : "")
  ).join("\n") || "- none yet";
  return [
    "You suggest Elf on the Shelf setups for a family's shelf. Reply with JSON only.",
    "",
    "Props and materials they have: " + (profile.props || []).map((p) => clip(p, 60)).join(", "),
    "Their kid loves: " + ((profile.interests || []).map((t) => clip(t, 40)).join(", ") || "not said"),
    "Parent's notes: " + (clip(profile.note, 400) || "none"),
    "",
    "Setups they already did or planned, with the kid's reaction:",
    history,
    "",
    "Setups the parent came up with themselves (their taste):",
    own,
    "",
    "Ideas they've already been shown. Do NOT repeat these or anything close to them; come up with fresh ones:",
    ((profile.shown || []).slice(-60).map((t) => "- " + clip(t, 120)).join("\n") || "- none yet"),
    "",
    "Mix it up: each setup should center on a different one of their props, so no two lean on the same item.",
    "",
    "Suggest 4 NEW setups, different from the ones above. Lean toward what the kid reacted well to,",
    "and away from anything the notes say to avoid. Each must use ONLY the listed props, plus paper, a pen and",
    "scissors. Never use anything else, not even common household items they didn't list. Keep them safe for young kids.",
    "Each item: title (short), needs (every listed prop it uses, exact names), steps (2 to 4 short steps),",
    "minutes (number), tags (lowercase interests from the list above that it fits, may be empty), why (one short",
    "sentence on why it suits this kid)."
  ].join("\n");
}

const schema = {
  type: "ARRAY",
  items: {
    type: "OBJECT",
    properties: {
      title: { type: "STRING" },
      needs: { type: "ARRAY", items: { type: "STRING" } },
      steps: { type: "ARRAY", items: { type: "STRING" } },
      minutes: { type: "INTEGER" },
      tags: { type: "ARRAY", items: { type: "STRING" } },
      why: { type: "STRING" }
    },
    required: ["title", "needs", "steps", "minutes"]
  }
};

// The key is usually GEMINI_API_KEY, but accept the other names people (and Google's docs) use,
// in any letter case, and strip stray quotes or spaces.
function geminiKey(env = process.env) {
  const names = ["GEMINI_API_KEY", "GOOGLE_API_KEY", "GEMINI_KEY", "GOOGLE_GENAI_API_KEY", "GEMINI_APIKEY"];
  for (const want of names) {
    const found = Object.keys(env).find((k) => k.trim().toUpperCase() === want);
    const v = found && String(env[found]).trim().replace(/^["']|["']$/g, "").trim();
    if (v) return v;
  }
  return "";
}

// One Gemini call. If the model name isn't available to this key (Google renames models),
// ask Google which Flash models the key can use and try the newest one. Errors carry
// Google's own reason (never the key), so the app and the logs can say what went wrong.
let workingModel = null;
async function flashModels(key, fetchImpl) {
  const res = await fetchImpl("https://generativelanguage.googleapis.com/v1beta/models?pageSize=200", { headers: { "x-goog-api-key": key } });
  if (!res.ok) return [];
  const names = ((await res.json()).models || [])
    .filter((m) => (m.supportedGenerationMethods || []).includes("generateContent"))
    .map((m) => String(m.name).replace(/^models\//, ""))
    .filter((n) => /flash/.test(n) && !/image|tts|audio|live|embed|thinking|exp|preview/.test(n));
  // Lite models first (more free capacity), then newest.
  return names.sort((a, b) => (/lite/.test(b) - /lite/.test(a)) || b.localeCompare(a, undefined, { numeric: true }));
}
async function pickModel(key, fetchImpl) {
  const res = await fetchImpl("https://generativelanguage.googleapis.com/v1beta/models?pageSize=200", { headers: { "x-goog-api-key": key } });
  if (!res.ok) return null;
  const names = ((await res.json()).models || [])
    .filter((m) => (m.supportedGenerationMethods || []).includes("generateContent"))
    .map((m) => String(m.name).replace(/^models\//, ""))
    .filter((n) => /flash/.test(n) && !/image|tts|audio|live|embed|thinking|exp/.test(n));
  names.sort((a, b) => (b.match(/[\d.]+/) || ["0"])[0].localeCompare((a.match(/[\d.]+/) || ["0"])[0], undefined, { numeric: true }) || a.length - b.length);
  return names[0] || null;
}
async function callGemini(body, { env = process.env, fetchImpl = globalThis.fetch, timeoutMs = 55000 } = {}) {
  const key = geminiKey(env);
  if (!key) throw Object.assign(new Error("GEMINI_API_KEY is not set"), { code: "no-key" });
  // Newer Flash models "think" before answering, which can take longer than a web request should.
  // These jobs are simple, so ask for little or no thinking; drop that setting if a model refuses it.
  let limit = timeoutMs;
  const ask = async (model, thinking) => {
    const config = Object.assign({}, body.generationConfig || {}, thinking ? { thinkingConfig: thinking } : {});
    try {
      return await fetchImpl("https://generativelanguage.googleapis.com/v1beta/models/" + encodeURIComponent(model) + ":generateContent", {
        method: "POST",
        headers: { "Content-Type": "application/json", "x-goog-api-key": key },
        body: JSON.stringify(Object.assign({}, body, { generationConfig: config })),
        signal: AbortSignal.timeout(limit)
      });
    } catch (e) {
      if (e && (e.name === "TimeoutError" || e.name === "AbortError")) {
        throw Object.assign(new Error("Gemini (" + model + ") took longer than " + Math.round(limit / 1000) + " seconds"), { code: "timeout", reason: "Google took too long to answer" });
      }
      throw Object.assign(new Error("Couldn't reach Gemini: " + (e && e.message)), { code: "error" });
    }
  };
  // Gemini 3 takes thinkingLevel, Gemini 2.5 takes thinkingBudget; try each, then neither.
  const tryModel = async (model) => {
    const options = /gemini-2/.test(model) ? [{ thinkingBudget: 0 }, null] : [{ thinkingLevel: "low" }, { thinkingBudget: 0 }, null];
    let r;
    for (const thinking of options) {
      r = await ask(model, thinking);
      if (r.status !== 400) break; // 400: this model doesn't take that setting
    }
    return r;
  };
  let model = env.GEMINI_MODEL || workingModel || MODEL_DEFAULT;
  let res;
  if (env.GEMINI_MODEL) res = await tryModel(model);
  else {
    // If a model hangs, give it half the time, then try another Flash model (lite first) with the rest.
    limit = Math.round(timeoutMs / 2);
    try { res = await tryModel(model); } catch (e) {
      if (e.code !== "timeout") throw e;
      const other = (await flashModels(key, fetchImpl).catch(() => [])).find((n) => n !== model);
      if (!other) throw e;
      model = other; limit = timeoutMs - limit;
      res = await tryModel(model);
    }
  }
  if ((res.status === 404 || res.status === 400) && !env.GEMINI_MODEL) {
    const other = await pickModel(key, fetchImpl).catch(() => null);
    if (other && other !== model) { model = other; res = await tryModel(model); }
  }
  // Google sometimes says a model is overloaded (503) or out of free quota (429). Try other
  // Flash models before giving up, since each has its own capacity and free-tier limits.
  if ([429, 500, 503].includes(res.status)) {
    const others = (await flashModels(key, fetchImpl).catch(() => [])).filter((n) => n !== model).slice(0, 3);
    for (const other of others) {
      const r = await tryModel(other);
      if (r.ok) { model = other; res = r; break; }
    }
  }
  if (!res.ok) {
    let reason = "";
    try { reason = String(((await res.json()).error || {}).message || "").slice(0, 200); } catch (e) { /* no body */ }
    const e = new Error("Gemini (" + model + ") answered " + res.status + (reason ? ": " + reason : ""));
    e.code = res.status === 429 ? "busy" : "error";
    e.status = res.status;
    e.reason = reason;
    throw e;
  }
  workingModel = model;
  return res.json();
}

// Ask Gemini which web results show one specific elf setup a parent could copy, rather than a
// list of ideas, printables, a kids' craft or a shop. Returns the ids to keep.
async function pickSingleSetups(items, opts = {}) {
  if (!items.length) return new Set();
  const lines = items.map((it, i) => i + ". " + clip(it.title, 140) + " - " + clip(it.text, 300).replace(/\s+/g, " "));
  const data = await callGemini({
    contents: [{ role: "user", parts: [{ text: [
      "Here are web search results (videos, pins, blog posts) about Elf on the Shelf. For each, decide: does it show ONE specific scene",
      "of the elf doll set up somewhere (for example the elf zip-lining on string, or the elf wrapped in toilet paper)",
      "that a parent could look at and copy? Answer no for lists or roundups of many ideas, printables, templates,",
      "coloring pages, kids' crafts, props packs, shopping, news, book read-alouds, songs, stories,",
      "unboxings, or vague pins with no clear scene.",
      "Good examples (yes): \"Elf Hanging by a Tape-Measure: A Fun and Silly Elf Idea\" (the elf dangles from a",
      "pulled-out tape measure), and \"Elf on the Shelf Idea: Spiderman!\" (the elf dressed up and posed as Spiderman).",
      "Each names one scene, and the elf is actually set up in it.",
      "For each yes, also list every item a parent would need to copy the scene (needs: plain lowercase",
      "words like \"string\", \"toilet paper\", \"mini marshmallows\"; leave out the elf itself).",
      "Reply with JSON only: one entry per yes result, with its number (n) and needs.",
      "",
      ...lines
    ].join("\n") }] }],
    generationConfig: { responseMimeType: "application/json", temperature: 0, responseSchema: { type: "ARRAY", items: {
      type: "OBJECT", properties: { n: { type: "INTEGER" }, needs: { type: "ARRAY", items: { type: "STRING" } } }, required: ["n", "needs"] } } }
  }, Object.assign({ timeoutMs: 25000 }, opts));
  const text = ((((data.candidates || [])[0] || {}).content || {}).parts || []).map((p) => p.text || "").join("");
  const keep = JSON.parse(text);
  // Returns a Map of kept result id -> the items it needs (empty when Gemini didn't say).
  const out = new Map();
  for (const k of Array.isArray(keep) ? keep : []) {
    const n = Number(typeof k === "object" && k ? k.n : k);
    if (!items[n]) continue;
    out.set(items[n].id, (k && Array.isArray(k.needs) ? k.needs : []).map((x) => clip(x, 40).toLowerCase()).filter(Boolean).slice(0, 8));
  }
  return out;
}

async function suggestIdeas(profile, { env = process.env, fetchImpl = globalThis.fetch } = {}) {
  const key = geminiKey(env);
  if (!key) {
    const e = new Error("GEMINI_API_KEY is not set");
    e.code = "no-key";
    throw e;
  }
  const data = await callGemini({
    contents: [{ role: "user", parts: [{ text: buildPrompt(profile) }] }],
    generationConfig: { responseMimeType: "application/json", responseSchema: schema, temperature: 1.1 }
  }, { env, fetchImpl });
  const text = ((((data.candidates || [])[0] || {}).content || {}).parts || []).map((p) => p.text || "").join("");
  let items;
  try { items = JSON.parse(text); } catch (e) { throw Object.assign(new Error("Gemini sent something that isn't JSON"), { code: "error" }); }
  const stamp = Date.now().toString(36);
  return (Array.isArray(items) ? items : []).slice(0, 8).map((it, i) => ({
    id: "ai-" + stamp + "-" + i,
    source: "AI",
    title: clip(it.title, 120),
    needs: (it.needs || []).map((n) => clip(n, 60)).slice(0, 6),
    steps: (it.steps || []).map((s) => clip(s, 200)).slice(0, 5),
    minutes: Math.max(1, Math.min(120, Number(it.minutes) || 10)),
    tags: (it.tags || []).map((t) => clip(t, 40).toLowerCase()).slice(0, 5),
    why: clip(it.why, 200)
  })).filter((it) => it.title && it.steps.length);
}

module.exports = { suggestIdeas, buildPrompt, geminiKey, callGemini, pickSingleSetups };

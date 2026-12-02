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
    "Shelf: " + clip(profile.shelf, 60),
    "Difficulty wanted: " + ({ easy: "easy, 10 minutes or less", medium: "medium, 10 to 15 minutes", hard: "more involved, 15 to 30 minutes" }[profile.difficulty] || "any") ,
    "Their kid loves: " + ((profile.interests || []).map((t) => clip(t, 40)).join(", ") || "not said"),
    "Parent's notes: " + (clip(profile.note, 400) || "none"),
    "",
    "Setups they already did or planned, with the kid's reaction:",
    history,
    "",
    "Setups the parent came up with themselves (their taste):",
    own,
    "",
    "Suggest 5 NEW setups, different from the ones above. Lean toward what the kid reacted well to,",
    "and away from anything the notes say to avoid. Each must use only the listed props plus common",
    "household items (paper, tape, string, scissors). Keep them safe for young kids, and match the difficulty wanted.",
    "Each item: title (short), needs (which of their listed props it uses, exact names), steps (2 to 4 short steps),",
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

async function suggestIdeas(profile, { env = process.env, fetchImpl = globalThis.fetch } = {}) {
  const key = geminiKey(env);
  if (!key) {
    const e = new Error("GEMINI_API_KEY is not set");
    e.code = "no-key";
    throw e;
  }
  const model = env.GEMINI_MODEL || MODEL_DEFAULT;
  const res = await fetchImpl("https://generativelanguage.googleapis.com/v1beta/models/" + encodeURIComponent(model) + ":generateContent", {
    method: "POST",
    headers: { "Content-Type": "application/json", "x-goog-api-key": key },
    body: JSON.stringify({
      contents: [{ role: "user", parts: [{ text: buildPrompt(profile) }] }],
      generationConfig: { responseMimeType: "application/json", responseSchema: schema, temperature: 0.9 }
    }),
    signal: AbortSignal.timeout(30000)
  });
  if (!res.ok) {
    const e = new Error("Gemini answered " + res.status);
    e.code = res.status === 429 ? "busy" : "error";
    throw e;
  }
  const data = await res.json();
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

module.exports = { suggestIdeas, buildPrompt, geminiKey };

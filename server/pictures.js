// AI pictures for web ideas that come without one (or whose picture won't load).
//
// Gemini draws a realistic photo of the setup from the idea's title and description. Each
// picture is made once and saved (Supabase Storage on a host, data/ai-images on your own
// computer), so looking at it again costs nothing. Picture models need billing turned on
// for the Gemini key; without it Google refuses, and the cards keep their plain box.
//
// Only ideas this server just found can get a picture, so nobody can use the key to draw
// anything else, and at most AI_PICTURES_PER_DAY (default 30) new pictures are made a day.
const crypto = require("crypto");
const fs = require("fs");
const path = require("path");
const { geminiKey } = require("./ai");

const MODEL_DEFAULT = "gemini-3.1-flash-image";
const BUCKET = "elf-pictures";
const DIR = path.join(process.env.ELF_DATA_DIR || path.join(__dirname, "..", "data"), "ai-pictures");
const KEY_RE = /^[a-f0-9]{24}$/;

const known = new Map(); // key -> { title, text } for ideas the feed returned
const stored = new Set(); // keys whose picture is saved
const making = new Map(); // key -> promise, so two viewers don't make the same picture twice
let today = "";
let madeToday = 0;
let pausedUntil = 0; // after Google refuses (no billing, quota), stop asking for a while

function keyFor(idea) {
  return crypto.createHash("sha256").update("pic:" + idea.url + "|" + idea.title).digest("hex").slice(0, 24);
}
function pictureUrl(key) {
  return "/api/picture/" + key;
}

function enabled(env = process.env) {
  return Boolean(geminiKey(env)) && String(env.AI_PICTURES || "").toLowerCase() !== "off";
}

// Give each web idea a picture key, and point at its saved picture when there is one.
function remember(ideas, { text = {} } = {}) {
  for (const idea of ideas) {
    const key = keyFor(idea);
    idea.pictureKey = key;
    if (stored.has(key)) idea.aiPicture = pictureUrl(key);
    known.set(key, { title: idea.title, text: text[idea.id] || "" });
  }
  if (known.size > 5000) for (const k of [...known.keys()].slice(0, 1000)) known.delete(k);
}

function promptFor({ title, text }) {
  return [
    "A realistic photograph taken on a phone in a cozy family home at Christmas time.",
    "It shows a small toy elf doll (red felt suit, white felt collar, pointed red hat, rosy cheeks) set up in this scene:",
    '"' + String(title).slice(0, 200) + '".',
    text ? "More about the scene: " + String(text).slice(0, 500) : "",
    "Use only simple household items. Natural indoor light, slight depth of field, warm colors, looks like a real snapshot,",
    "not an illustration. No people, no hands, no text, no logos, no watermarks."
  ].filter(Boolean).join(" ");
}

function typeOf(buf) {
  if (buf[0] === 0x89 && buf[1] === 0x50) return "image/png";
  if (buf[0] === 0xff && buf[1] === 0xd8) return "image/jpeg";
  if (buf.slice(0, 4).toString() === "RIFF" && buf.slice(8, 12).toString() === "WEBP") return "image/webp";
  return null;
}

// ---------- where pictures are saved ----------
function storage(env) {
  const key = env.SUPABASE_SECRET_KEY || env.SUPABASE_SERVICE_KEY;
  if (!env.SUPABASE_URL || !key) return null;
  return { base: env.SUPABASE_URL.replace(/\/+$/, "") + "/storage/v1", headers: { apikey: key, Authorization: "Bearer " + key } };
}

async function load(key, { env, fetchImpl }) {
  const db = storage(env);
  let buf = null;
  if (!db) {
    try { buf = fs.readFileSync(path.join(DIR, key)); } catch (e) { return null; }
  } else {
    const res = await fetchImpl(db.base + "/object/" + BUCKET + "/" + key, { headers: db.headers });
    if (!res.ok) return null;
    buf = Buffer.from(await res.arrayBuffer());
  }
  const type = typeOf(buf);
  if (!type) return null;
  stored.add(key);
  return { buf, type };
}

async function save(key, buf, type, { env, fetchImpl }) {
  const db = storage(env);
  if (!db) {
    fs.mkdirSync(DIR, { recursive: true });
    fs.writeFileSync(path.join(DIR, key), buf);
    return;
  }
  const put = () => fetchImpl(db.base + "/object/" + BUCKET + "/" + key, {
    method: "POST",
    headers: Object.assign({ "Content-Type": type, "x-upsert": "true" }, db.headers),
    body: buf
  });
  let res = await put();
  if (!res.ok && /bucket/i.test(await res.text().catch(() => ""))) {
    // First picture ever: make the (private) bucket, then try again.
    await fetchImpl(db.base + "/bucket", {
      method: "POST",
      headers: Object.assign({ "Content-Type": "application/json" }, db.headers),
      body: JSON.stringify({ id: BUCKET, name: BUCKET, public: false })
    });
    res = await put();
  }
  if (!res.ok) throw new Error("Supabase Storage answered " + res.status + " when saving a picture");
}

// ---------- making one ----------
async function draw(idea, { env, fetchImpl }) {
  const model = env.GEMINI_IMAGE_MODEL || MODEL_DEFAULT;
  const res = await fetchImpl("https://generativelanguage.googleapis.com/v1beta/models/" + encodeURIComponent(model) + ":generateContent", {
    method: "POST",
    headers: { "Content-Type": "application/json", "x-goog-api-key": geminiKey(env) },
    body: JSON.stringify({
      contents: [{ parts: [{ text: promptFor(idea) }] }],
      generationConfig: { responseModalities: ["IMAGE"], imageConfig: { aspectRatio: "4:3" } }
    })
  });
  if (!res.ok) {
    const e = new Error("Gemini pictures answered " + res.status);
    e.status = res.status;
    throw e;
  }
  const data = await res.json();
  const parts = (((data.candidates || [])[0] || {}).content || {}).parts || [];
  const part = parts.find((p) => p.inlineData || p.inline_data);
  if (!part) throw new Error("Gemini sent no picture");
  const buf = Buffer.from((part.inlineData || part.inline_data).data, "base64");
  const type = typeOf(buf);
  if (!type) throw new Error("Gemini sent something that isn't a picture");
  return { buf, type };
}

// Returns { buf, type } for a saved or newly made picture, or throws with .code.
async function pictureFor(key, { env = process.env, fetchImpl = globalThis.fetch, now = Date.now, make = true } = {}) {
  if (!KEY_RE.test(String(key))) throw Object.assign(new Error("bad key"), { code: "not-found" });
  const saved = await load(key, { env, fetchImpl });
  if (saved) return saved;
  if (!make) throw Object.assign(new Error("not made yet"), { code: "not-found" });
  if (making.has(key)) return making.get(key);
  const idea = known.get(key);
  if (!idea) throw Object.assign(new Error("unknown idea"), { code: "not-found" });
  if (!enabled(env)) throw Object.assign(new Error("pictures are off"), { code: "off" });
  if (now() < pausedUntil) throw Object.assign(new Error("paused"), { code: "unavailable" });
  const day = new Date(now()).toISOString().slice(0, 10);
  if (day !== today) { today = day; madeToday = 0; }
  if (madeToday >= Number(env.AI_PICTURES_PER_DAY || 30)) throw Object.assign(new Error("daily limit"), { code: "limit" });
  madeToday++;

  const job = (async () => {
    try {
      const pic = await draw(idea, { env, fetchImpl });
      await save(key, pic.buf, pic.type, { env, fetchImpl });
      stored.add(key);
      return pic;
    } catch (e) {
      if (e.status === 429 || e.status === 403 || e.status === 400) {
        pausedUntil = now() + 30 * 60 * 1000; // usually no billing on the key; try again later
        console.warn("AI pictures paused for 30 minutes:", e.message, "(picture models need billing on the Gemini key)");
      }
      throw Object.assign(e, { code: "unavailable" });
    } finally {
      making.delete(key);
    }
  })();
  making.set(key, job);
  return job;
}

function reset() {
  known.clear(); stored.clear(); making.clear();
  today = ""; madeToday = 0; pausedUntil = 0;
}

module.exports = { keyFor, remember, pictureFor, pictureUrl, enabled, promptFor, reset };

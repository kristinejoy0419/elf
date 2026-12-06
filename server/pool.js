// Shared inspo: screenshots people saved, offered to other moms as ideas when they fit.
//
// The app is shared between friends, so every saved screenshot is shared unless its owner turns
// sharing off. Before one joins the pool, Gemini looks at it once: it must show one elf setup
// someone could copy. Gemini also gives it a short title and the props it uses, which is how it
// gets matched to other people's props. The pool is one small list kept next to the planners
// (a row in Supabase, or data/shared-inspo.json on your own computer). Owners are kept as their
// hashed account key and never sent to the browser.
const crypto = require("crypto");
const fs = require("fs");
const path = require("path");
const { userKey, supabaseOrigin } = require("./accounts");
const { callGemini } = require("./ai");

const ROW = "shared-inspo-pool"; // can't clash with a person's row, which is 32 hex characters
const MAX_ITEMS = 2000;
const PID_RE = /^[a-f0-9]{16}$/;
const file = () => path.join(process.env.ELF_DATA_DIR || path.join(__dirname, "..", "data"), "shared-inspo.json");

function db(env) {
  const key = env.SUPABASE_SECRET_KEY || env.SUPABASE_SERVICE_KEY;
  if (!env.SUPABASE_URL || !key) return null;
  return { base: supabaseOrigin(env.SUPABASE_URL) + "/rest/v1/elf_state", headers: { apikey: key, Authorization: "Bearer " + key, "Content-Type": "application/json" } };
}

let cache = null; // { at, items }
async function load({ env = process.env, fetchImpl = globalThis.fetch } = {}) {
  if (cache && Date.now() - cache.at < 60 * 1000) return cache.items;
  const d = db(env);
  let items = [];
  if (!d) {
    try { items = JSON.parse(fs.readFileSync(file(), "utf8")).items || []; } catch (e) { /* none yet */ }
  } else {
    const res = await fetchImpl(d.base + "?id=eq." + ROW + "&select=state", { headers: d.headers });
    if (!res.ok) throw new Error("Supabase answered " + res.status + " when loading shared inspo");
    const rows = await res.json();
    items = (rows[0] && rows[0].state && rows[0].state.items) || [];
  }
  cache = { at: Date.now(), items };
  return items;
}
async function store(items, { env = process.env, fetchImpl = globalThis.fetch } = {}) {
  items = items.slice(-MAX_ITEMS);
  cache = { at: Date.now(), items };
  const d = db(env);
  if (!d) {
    fs.mkdirSync(path.dirname(file()), { recursive: true });
    fs.writeFileSync(file() + ".tmp", JSON.stringify({ items }));
    fs.renameSync(file() + ".tmp", file());
    return;
  }
  const res = await fetchImpl(d.base + "?on_conflict=id", {
    method: "POST",
    headers: Object.assign({ Prefer: "resolution=merge-duplicates,return=minimal" }, d.headers),
    body: JSON.stringify({ id: ROW, state: { items }, updated_at: new Date().toISOString() })
  });
  if (!res.ok) throw new Error("Supabase answered " + res.status + " when saving shared inspo");
}

const clip = (s, n) => String(s || "").trim().slice(0, n);

// [ymin, xmin, ymax, xmax] out of 1000, or null when missing, too small or the whole picture.
function cleanBox(b) {
  if (!Array.isArray(b) || b.length !== 4 || !b.every((n) => Number.isFinite(n))) return null;
  const [y0, x0, y1, x1] = b.map((n) => Math.max(0, Math.min(1000, Math.round(n))));
  if (y1 - y0 < 100 || x1 - x0 < 100) return null;
  if (y1 - y0 > 950 && x1 - x0 > 950) return null;
  return [y0, x0, y1, x1];
}

// Ask Gemini whether the screenshot can be shared, and what it shows.
async function describe(buf, opts = {}) {
  const data = await callGemini({
    contents: [{ role: "user", parts: [
      { inlineData: { mimeType: "image/jpeg", data: buf.toString("base64") } },
      { text: [
        "This is a screenshot a parent saved as an Elf on the Shelf idea, to share with friends.",
        "Set ok to true only if it shows ONE specific scene of an elf doll set up somewhere that a parent could copy",
        "(for example the elf zip-lining on string, or wrapped in toilet paper).",
        "Set ok to false for lists or collages of many ideas, printables, products for sale, or text-only images.",
        "Also give a short title for the scene (under 60 characters, like \"Elf zip-lines across the kitchen\"),",
        "the household items it uses (needs, plain lowercase words like \"string\", \"toilet paper\"),",
        "up to 4 short steps to copy it, and up to 3 tags (like silly, sweet, messy, quick).",
        "Also give box: [ymin, xmin, ymax, xmax] from 0 to 1000 around the main elf scene, leaving out phone",
        "status bars, app buttons, captions and other posts. If it fills the whole picture, use [0, 0, 1000, 1000]."
      ].join("\n") }
    ] }],
    generationConfig: {
      responseMimeType: "application/json", temperature: 0,
      responseSchema: { type: "OBJECT", properties: {
        ok: { type: "BOOLEAN" }, title: { type: "STRING" },
        needs: { type: "ARRAY", items: { type: "STRING" } }, steps: { type: "ARRAY", items: { type: "STRING" } },
        tags: { type: "ARRAY", items: { type: "STRING" } },
        box: { type: "ARRAY", items: { type: "INTEGER" } }
      }, required: ["ok", "title", "needs"] }
    }
  }, Object.assign({ timeoutMs: 30000 }, opts));
  const text = ((((data.candidates || [])[0] || {}).content || {}).parts || []).map((p) => p.text || "").join("");
  const out = JSON.parse(text);
  return {
    ok: out.ok === true,
    title: clip(out.title, 80),
    needs: (out.needs || []).map((n) => clip(n, 40).toLowerCase()).filter(Boolean).slice(0, 6),
    steps: (out.steps || []).map((s) => clip(s, 200)).filter(Boolean).slice(0, 4),
    tags: (out.tags || []).map((t) => clip(t, 30).toLowerCase()).filter(Boolean).slice(0, 3),
    box: cleanBox(out.box)
  };
}

// Returns { shared: true } or { shared: false, reason: "not-a-setup" | "ai-down" }.
async function share(user, id, buf, opts = {}) {
  const owner = userKey(user);
  let info;
  try { info = await (opts.describe || describe)(buf, opts); } catch (e) { return { shared: false, reason: "ai-down" }; }
  if (!info.ok || !info.title || !info.needs.length) {
    await unshare(user, id, opts);
    return { shared: false, reason: "not-a-setup" };
  }
  const items = (await load(opts)).filter((x) => !(x.owner === owner && x.id === id));
  items.push({ pid: crypto.randomBytes(8).toString("hex"), owner, id, title: info.title, needs: info.needs, steps: info.steps, tags: info.tags, at: Date.now() });
  await store(items, opts);
  return { shared: true, title: info.title };
}

async function unshare(user, id, opts = {}) {
  const owner = userKey(user);
  const items = await load(opts);
  const left = items.filter((x) => !(x.owner === owner && x.id === id));
  if (left.length !== items.length) await store(left, opts);
}

// Whether this person's screenshot is in the pool right now.
async function isShared(user, id, opts = {}) {
  const owner = userKey(user);
  return (await load(opts)).some((x) => x.owner === owner && x.id === id);
}

// Where to find a shared picture, without saying whose it is.
async function find(pid, opts = {}) {
  if (!PID_RE.test(String(pid))) return null;
  return (await load(opts)).find((x) => x.pid === pid) || null;
}

// Same check the browser uses for repeats (app.js sameIdea): titles with the same words, or mostly
// the same words, are one idea. Small words and "elf" don't count; plurals count as singular.
const STOP = new Set("a an the and or of on in into to for with from at by up his her its your my our their elf elfs elves elfie buddy".split(" "));
function titleWords(t) {
  return new Set(String(t || "").toLowerCase().replace(/[-'\u2019]/g, "").replace(/[^a-z0-9 ]+/g, " ").split(/\s+/)
    .filter((w) => w && !STOP.has(w)).map((w) => w.replace(/(ies)$/, "y").replace(/s$/, "")));
}
function sameTitle(a, b) {
  const wa = titleWords(a), wb = titleWords(b);
  if (!wa.size || !wb.size) return false;
  const both = [...wa].filter((w) => wb.has(w)).length;
  if (both === wa.size && both === wb.size) return true;
  return Math.min(wa.size, wb.size) >= 2 && both / new Set([...wa, ...wb]).size >= 0.6;
}

// Shared inspo that uses at least one of these props, from other people, as feed ideas.
// Only ones you have everything for.
async function matching(props, user, { limit = 4, matches, haveAll, ...opts } = {}) {
  if (!props.length) return [];
  const me = user ? userKey(user) : null;
  const picked = (await load(opts)).filter((x) => x.owner !== me && haveAll(x.needs, props)).map((x) => {
    const text = x.needs.join(" ") + " " + x.title.toLowerCase();
    return { x, uses: props.filter((p) => matches(text, p)) };
  });
  for (let i = picked.length - 1; i > 0; i--) { const j = Math.floor(Math.random() * (i + 1)); [picked[i], picked[j]] = [picked[j], picked[i]]; }
  // Several moms often save the same idea: offer it once.
  const once = [];
  for (const p of picked) if (!once.some((k) => sameTitle(k.x.title, p.x.title))) once.push(p);
  return once.slice(0, limit).map(({ x, uses }) => ({
    id: "shared-" + x.pid, source: "Another mom", title: x.title, url: "/api/shared/" + x.pid,
    thumbnail: "/api/shared/" + x.pid, author: "From another mom", uses, needs: x.needs, tags: x.tags, steps: x.steps
  }));
}

function clearCache() { cache = null; }

module.exports = { share, unshare, isShared, find, matching, describe, cleanBox, sameTitle, clearCache };

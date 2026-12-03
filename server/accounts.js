// Sign in with Google, plus each person's saved planner data.
//
// The browser gets a Google ID token from Google's sign-in button and posts it here.
// We check it with Google, then hand back a signed session cookie. The cookie carries who
// you are and when it expires, signed with SESSION_SECRET, so sign-ins survive a restart
// (free hosts restart and sleep often). Nothing about the session is kept on the server.
//
// Each person's planner (props, calendar, photos) is saved:
//   - in Supabase when SUPABASE_URL and SUPABASE_SECRET_KEY are set (for hosting), or
//   - in data/<hash of their Google id>.json otherwise (for running on your own computer).
const crypto = require("crypto");
const fs = require("fs");
const path = require("path");

const DATA_DIR = process.env.ELF_DATA_DIR || path.join(__dirname, "..", "data");
const SESSION_MS = 30 * 24 * 60 * 60 * 1000;
const TABLE = "elf_state";
const ended = new Map(); // signed-out cookies, until they'd have expired anyway

// Without SESSION_SECRET, a random one is made at startup, so restarting signs everyone out.
let secret = null;
function sessionSecret() {
  if (!secret) secret = process.env.SESSION_SECRET || crypto.randomBytes(32).toString("hex");
  return secret;
}

function userKey(user) {
  return crypto.createHash("sha256").update("elf:" + user.sub).digest("hex").slice(0, 32);
}
function fileFor(user) {
  return path.join(DATA_DIR, userKey(user) + ".json");
}

async function verifyGoogleToken(credential, { clientId, fetchImpl = globalThis.fetch }) {
  if (!clientId) throw new Error("GOOGLE_CLIENT_ID is not set");
  if (typeof credential !== "string" || credential.length > 5000) throw new Error("bad credential");
  const res = await fetchImpl("https://oauth2.googleapis.com/tokeninfo?id_token=" + encodeURIComponent(credential));
  if (!res.ok) throw new Error("Google rejected the sign-in");
  const info = await res.json();
  const issuerOk = info.iss === "accounts.google.com" || info.iss === "https://accounts.google.com";
  if (info.aud !== clientId || !issuerOk) throw new Error("sign-in was for a different app");
  if (Number(info.exp) * 1000 < Date.now()) throw new Error("sign-in expired");
  if (info.email_verified !== "true" && info.email_verified !== true) throw new Error("email not verified");
  return { sub: info.sub, email: info.email, name: info.name || info.email, picture: info.picture || null };
}

function sign(payload) {
  return crypto.createHmac("sha256", sessionSecret()).update(payload).digest("base64url");
}

// Returns the cookie value for a new session.
function startSession(user) {
  const payload = Buffer.from(JSON.stringify({ u: user, until: Date.now() + SESSION_MS, n: crypto.randomBytes(8).toString("hex") })).toString("base64url");
  return payload + "." + sign(payload);
}

function cookieValue(req, name) {
  for (const part of (req.headers.cookie || "").split(";")) {
    const [k, ...v] = part.trim().split("=");
    if (k === name) return v.join("=");
  }
  return null;
}

function userFor(req) {
  const sid = cookieValue(req, "elf_sid");
  if (!sid || ended.has(sid)) return null;
  const [payload, mac] = sid.split(".");
  if (!payload || !mac) return null;
  const want = Buffer.from(sign(payload));
  const got = Buffer.from(mac);
  if (want.length !== got.length || !crypto.timingSafeEqual(want, got)) return null;
  try {
    const s = JSON.parse(Buffer.from(payload, "base64url").toString("utf8"));
    if (!s.u || !(s.until > Date.now())) return null;
    return s.u;
  } catch (e) {
    return null;
  }
}

function endSession(req) {
  const sid = cookieValue(req, "elf_sid");
  if (!sid) return;
  const now = Date.now();
  for (const [k, until] of ended) if (until < now) ended.delete(k);
  ended.set(sid, now + SESSION_MS);
}

// Secure is added when the app is served over https (as it is on a host).
function sessionCookie(sid, secure) {
  return "elf_sid=" + sid + "; HttpOnly; SameSite=Lax; Path=/; Max-Age=" + SESSION_MS / 1000 + (secure ? "; Secure" : "");
}
const clearCookie = "elf_sid=; HttpOnly; SameSite=Lax; Path=/; Max-Age=0";

// ---------- where planners are saved ----------
// The project's address, even if it was pasted with a path on the end (like .../rest/v1).
function supabaseOrigin(url) {
  try { return new URL(String(url).trim()).origin; } catch (e) { return String(url).replace(/\/+$/, ""); }
}

function supabase(env = process.env) {
  const key = env.SUPABASE_SECRET_KEY || env.SUPABASE_SERVICE_KEY; // either name works
  if (!env.SUPABASE_URL || !key) return null;
  const base = supabaseOrigin(env.SUPABASE_URL) + "/rest/v1/" + TABLE;
  const headers = { apikey: key, Authorization: "Bearer " + key, "Content-Type": "application/json" };
  return { base, headers };
}
function storageName(env = process.env) {
  return supabase(env) ? "supabase" : "files";
}

async function loadState(user, { env = process.env, fetchImpl = globalThis.fetch } = {}) {
  const db = supabase(env);
  if (!db) {
    try { return JSON.parse(fs.readFileSync(fileFor(user), "utf8")); } catch (e) { return null; }
  }
  const res = await fetchImpl(db.base + "?id=eq." + userKey(user) + "&select=state", { headers: db.headers });
  if (!res.ok) throw Object.assign(new Error("Supabase answered " + res.status + " when loading"), { reason: res.status + " " + (await Promise.resolve(res.text ? res.text() : "").catch(() => "")).replace(/sb_[a-z]+_[A-Za-z0-9_-]+|eyJ[A-Za-z0-9._-]+/g, "[key]").slice(0, 160) });
  const rows = await res.json();
  return rows.length ? rows[0].state : null;
}

// A quick check that planners can be read, with Supabase's reason when they can't (never the key).
async function checkPlanner({ env = process.env, fetchImpl = globalThis.fetch } = {}) {
  const db = supabase(env);
  if (!db) return { ok: true, where: "files" };
  try {
    const res = await fetchImpl(db.base + "?select=id&limit=1", { headers: db.headers });
    if (res.ok) return { ok: true };
    const text = await res.text().catch(() => "");
    return { ok: false, reason: (res.status + " " + text.replace(/sb_[a-z]+_[A-Za-z0-9_-]+|eyJ[A-Za-z0-9._-]+/g, "[key]")).slice(0, 200) };
  } catch (e) {
    return { ok: false, reason: String(e.message).slice(0, 200) };
  }
}

async function saveState(user, state, { env = process.env, fetchImpl = globalThis.fetch } = {}) {
  const db = supabase(env);
  if (!db) {
    fs.mkdirSync(DATA_DIR, { recursive: true });
    const file = fileFor(user);
    const tmp = file + ".tmp";
    fs.writeFileSync(tmp, JSON.stringify(state));
    fs.renameSync(tmp, file); // swap in whole, so a crash never leaves half a file
    return;
  }
  const res = await fetchImpl(db.base + "?on_conflict=id", {
    method: "POST",
    headers: Object.assign({ Prefer: "resolution=merge-duplicates,return=minimal" }, db.headers),
    body: JSON.stringify({ id: userKey(user), state, updated_at: new Date().toISOString() })
  });
  if (!res.ok) throw Object.assign(new Error("Supabase answered " + res.status + " when saving"), { reason: res.status + " " + (await Promise.resolve(res.text ? res.text() : "").catch(() => "")).replace(/sb_[a-z]+_[A-Za-z0-9_-]+|eyJ[A-Za-z0-9._-]+/g, "[key]").slice(0, 160) });
}

module.exports = { verifyGoogleToken, startSession, userFor, endSession, sessionCookie, clearCookie, loadState, saveState, storageName, userKey, supabaseOrigin, checkPlanner };

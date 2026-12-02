// Sign in with Google, plus each person's saved planner data.
//
// The browser gets a Google ID token from Google's sign-in button and posts it here.
// We check it with Google, start a session (a random id in an HttpOnly cookie), and
// keep each person's data in data/<hash of their Google id>.json.
const crypto = require("crypto");
const fs = require("fs");
const path = require("path");

const DATA_DIR = process.env.ELF_DATA_DIR || path.join(__dirname, "..", "data");
const SESSION_MS = 30 * 24 * 60 * 60 * 1000;
const sessions = new Map(); // session id -> { user, until }

function fileFor(user) {
  const id = crypto.createHash("sha256").update("elf:" + user.sub).digest("hex").slice(0, 32);
  return path.join(DATA_DIR, id + ".json");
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

function startSession(user) {
  const sid = crypto.randomBytes(32).toString("hex");
  sessions.set(sid, { user, until: Date.now() + SESSION_MS });
  return sid;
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
  const s = sid && sessions.get(sid);
  if (!s) return null;
  if (s.until < Date.now()) { sessions.delete(sid); return null; }
  return s.user;
}

function endSession(req) {
  const sid = cookieValue(req, "elf_sid");
  if (sid) sessions.delete(sid);
}

function sessionCookie(sid) {
  return "elf_sid=" + sid + "; HttpOnly; SameSite=Lax; Path=/; Max-Age=" + SESSION_MS / 1000;
}
const clearCookie = "elf_sid=; HttpOnly; SameSite=Lax; Path=/; Max-Age=0";

function loadState(user) {
  try { return JSON.parse(fs.readFileSync(fileFor(user), "utf8")); } catch (e) { return null; }
}

function saveState(user, state) {
  fs.mkdirSync(DATA_DIR, { recursive: true });
  const file = fileFor(user);
  const tmp = file + ".tmp";
  fs.writeFileSync(tmp, JSON.stringify(state));
  fs.renameSync(tmp, file); // swap in whole, so a crash never leaves half a file
}

module.exports = { verifyGoogleToken, startSession, userFor, endSession, sessionCookie, clearCookie, loadState, saveState, _sessions: sessions };

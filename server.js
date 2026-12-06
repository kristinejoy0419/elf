// Serves the planner and its idea feed: `npm start`, then open http://localhost:8000
const http = require("http");
const fs = require("fs");
const path = require("path");

// Load keys from a .env file next to this one, if there is one. Real environment variables win.
function loadEnv(file) {
  let text;
  try { text = fs.readFileSync(file, "utf8"); } catch (e) { return; }
  const fromFile = new Set();
  for (const line of text.replace(/^\uFEFF/, "").split(/\r?\n/)) {
    const m = line.match(/^\s*(?:export\s+)?([A-Za-z_][A-Za-z0-9_]*)\s*=\s*(.*?)\s*$/);
    if (!m) continue;
    const value = m[2].replace(/^(["'])(.*)\1$/, "$2");
    // Real environment variables win. Within .env, a filled-in line wins over an empty one,
    // so a leftover blank "KEY=" copied from .env.example doesn't hide the real key.
    const real = process.env[m[1]] !== undefined && !fromFile.has(m[1]);
    if (real || (fromFile.has(m[1]) && (!value || process.env[m[1]]))) continue;
    process.env[m[1]] = value;
    fromFile.add(m[1]);
  }
}
loadEnv(path.join(__dirname, ".env"));
// Render puts secret files in /etc/secrets. Read every one, whatever it's named.
try { for (const f of fs.readdirSync("/etc/secrets").sort()) loadEnv(path.join("/etc/secrets", f)); } catch (e) { /* not on Render */ }

const { findIdeas, matches, haveAll } = require("./server/feed");
const accounts = require("./server/accounts");
const inspo = require("./server/inspo");
const pool = require("./server/pool");
const { suggestIdeas, geminiKey, callGemini } = require("./server/ai");
let aiStatusCache = null;
let storageStatusCache = null;

const PORT = Number(process.env.PORT) || 8000;
const STATIC = {
  "/": ["index.html", "text/html; charset=utf-8"],
  "/index.html": ["index.html", "text/html; charset=utf-8"],
  "/styles.css": ["styles.css", "text/css; charset=utf-8"],
  "/app.js": ["app.js", "text/javascript; charset=utf-8"],
  "/ideas.js": ["ideas.js", "text/javascript; charset=utf-8"],
  "/favicon.ico": ["favicon.ico", "image/x-icon"],
  "/manifest.webmanifest": ["manifest.webmanifest", "application/manifest+json"],
  "/apple-touch-icon.png": ["icons/apple-touch-icon.png", "image/png"],
  "/icons/apple-touch-icon.png": ["icons/apple-touch-icon.png", "image/png"],
  "/icons/icon-16.png": ["icons/icon-16.png", "image/png"],
  "/icons/icon-32.png": ["icons/icon-32.png", "image/png"],
  "/icons/icon-192.png": ["icons/icon-192.png", "image/png"],
  "/icons/icon-512.png": ["icons/icon-512.png", "image/png"]
};

function list(param) {
  return (param || "").split("|").map((s) => s.trim()).filter(Boolean).slice(0, 20).map((s) => s.slice(0, 60));
}

function send(res, status, type, body, headers) {
  res.writeHead(status, Object.assign({ "Content-Type": type, "Cache-Control": "no-store" }, headers || {}));
  res.end(body);
}
const json = (res, status, obj, headers) => send(res, status, "application/json", JSON.stringify(obj), headers);

// Read a JSON request body, up to `limit` bytes. Requiring JSON also keeps other sites from posting forms here.
function readJSON(req, limit) {
  return new Promise((resolve, reject) => {
    if (!/^application\/json/.test(req.headers["content-type"] || "")) return reject(Object.assign(new Error("JSON only"), { status: 415 }));
    let size = 0;
    const chunks = [];
    req.on("data", (c) => {
      size += c.length;
      if (size <= limit) chunks.push(c); // past the limit, keep reading so the answer still reaches the browser
    });
    req.on("end", () => {
      if (size > limit) return reject(Object.assign(new Error("too-large"), { status: 413 }));
      try { resolve(JSON.parse(Buffer.concat(chunks).toString("utf8") || "null")); } catch (e) { reject(Object.assign(e, { status: 400 })); } });
    req.on("error", reject);
  });
}

// Keep each person's saved planner small: photos are shrunk in the browser to about 50 KB,
// and the server refuses oversized photos or more than MAX_PHOTOS of them.
const MAX_STATE_BYTES = 8 * 1024 * 1024;
const MAX_PHOTO_CHARS = 250 * 1024;
const MAX_PHOTOS = 120;
function photoProblem(state) {
  let count = 0;
  for (const items of Object.values(state.schedule || {})) {
    for (const it of Array.isArray(items) ? items : []) {
      if (!it || !it.photo) continue;
      if (typeof it.photo !== "string" || !it.photo.startsWith("data:image/jpeg;base64,") || it.photo.length > MAX_PHOTO_CHARS) return "photo-too-big";
      count++;
    }
  }
  return count > MAX_PHOTOS ? "too-many-photos" : null;
}

// The client ID is sent to every browser, so only pass along something shaped like one.
// A secret pasted into this setting by mistake is then never shown to anyone.
const CLIENT_ID_RE = /^\d+-[a-z0-9]+\.apps\.googleusercontent\.com$/;
function googleClientId(env = process.env) {
  const v = String(env.GOOGLE_CLIENT_ID || "").trim().replace(/^["']|["']$/g, "");
  return CLIENT_ID_RE.test(v) ? v : null;
}
const loginOn = () => Boolean(googleClientId());

const GUEST_AI_PER_HOUR = 5;
const guestAI = new Map(); // address -> times of recent AI requests
function guestAllowed(req) {
  // On a host the app sits behind a proxy, which passes the visitor's address along.
  const ip = String(req.headers["x-forwarded-for"] || "").split(",")[0].trim() || req.socket.remoteAddress || "?";
  const now = Date.now();
  const recent = (guestAI.get(ip) || []).filter((t) => now - t < 60 * 60 * 1000);
  if (recent.length >= GUEST_AI_PER_HOUR) { guestAI.set(ip, recent); return false; }
  recent.push(now);
  guestAI.set(ip, recent);
  if (guestAI.size > 5000) guestAI.clear();
  return true;
}

async function api(req, res, url) {
  const user = accounts.userFor(req);
  const route = req.method + " " + url.pathname;

  if (route === "GET /api/config") {
    return json(res, 200, {
      googleClientId: googleClientId(),
      ai: Boolean(geminiKey()),
      // Which features are switched on, so a quick look at /api/config shows what's missing. No key values.
      storage: accounts.storageName(),
      stayingSignedIn: Boolean(process.env.SESSION_SECRET),
      youtube: Boolean(process.env.YOUTUBE_API_KEY),
      pinterestAndBlogs: Boolean(process.env.BRAVE_API_KEY)
    });
  }
  if (route === "GET /api/me") return json(res, 200, { user: user && { name: user.name, email: user.email, picture: user.picture } });
  if (route === "POST /api/login") {
    const body = await readJSON(req, 10000);
    try {
      const who = await accounts.verifyGoogleToken(body && body.credential, { clientId: googleClientId() });
      const sid = accounts.startSession(who);
      return json(res, 200, { user: { name: who.name, email: who.email, picture: who.picture } }, { "Set-Cookie": accounts.sessionCookie(sid, req.headers["x-forwarded-proto"] === "https") });
    } catch (e) {
      return json(res, 401, { error: e.message });
    }
  }
  if (route === "POST /api/logout") {
    accounts.endSession(req);
    return json(res, 200, { ok: true }, { "Set-Cookie": accounts.clearCookie });
  }

  // Ideas work for visitors trying the app before they sign in. Web results are cached, and
  // AI requests from visitors are capped per address so the free Gemini quota lasts.
  if (route === "GET /api/ideas") {
    const props = list(url.searchParams.get("props"));
    const result = await findIdeas({ props, tags: list(url.searchParams.get("tags")) }, { round: url.searchParams.get("round") });
    // Add a few screenshots other moms saved that use these props.
    try {
      const shared = await pool.matching(props, user, { matches, haveAll });
      result.ideas = shared.concat(result.ideas || []);
    } catch (e) { console.warn("Shared inspo:", e.message); }
    return json(res, 200, result);
  }
  // A picture someone shared. Anyone who can see the idea can see its picture, but not whose it is.
  const sharedPic = url.pathname.match(/^\/api\/shared\/([a-f0-9]{16})$/);
  if (sharedPic && req.method === "GET") {
    const item = await pool.find(sharedPic[1]);
    const buf = item && await inspo.getByKey(item.owner, item.id);
    if (!buf) return json(res, 404, { error: "Not found" });
    return send(res, 200, "image/jpeg", buf, { "Cache-Control": "public, max-age=86400" });
  }
  // A quick check that screenshots can be stored, with Supabase's reason when they can't.
  if (route === "GET /api/storage-status") {
    if (!storageStatusCache || Date.now() - storageStatusCache.at > 2 * 60 * 1000) storageStatusCache = { at: Date.now(), result: Object.assign(await inspo.checkStorage(), { planner: await accounts.checkPlanner() }) };
    return json(res, 200, Object.assign({ checkedAt: new Date(storageStatusCache.at).toISOString() }, storageStatusCache.result));
  }
  // A quick check that Gemini answers, with Google's reason when it doesn't (never the key).
  // The answer is kept for 10 minutes so this can't be used to burn the quota.
  if (route === "GET /api/ai-status") {
    if (!aiStatusCache || Date.now() - aiStatusCache.at > 10 * 60 * 1000) {
      let result;
      try {
        await callGemini({ contents: [{ role: "user", parts: [{ text: "Reply with the word ok." }] }] });
        result = { ok: true };
      } catch (e) {
        result = { ok: false, code: typeof e.code === "string" ? e.code : "error", status: e.status || null, reason: e.reason || "", message: String(e.message).replace(/key=[^&\s]+/g, "").slice(0, 300) };
      }
      aiStatusCache = { at: Date.now(), result };
    }
    return json(res, 200, Object.assign({ checkedAt: new Date(aiStatusCache.at).toISOString() }, aiStatusCache.result));
  }
  if (route === "POST /api/suggest") {
    if (loginOn() && !user && !guestAllowed(req)) return json(res, 429, { error: "guest-limit" });
    const body = await readJSON(req, 200000);
    try {
      return json(res, 200, { ideas: await suggestIdeas(body || {}) });
    } catch (e) {
      console.warn("Gemini:", e.message);
      return json(res, e.code === "no-key" ? 503 : 502, { error: typeof e.code === "string" ? e.code : "error", reason: e.reason || "" });
    }
  }

  // Everything below (your saved planner) needs a signed-in person when login is turned on.
  if (loginOn() && !user) return json(res, 401, { error: "Please sign in" });

  // Inspo screenshots, kept per person outside the planner.
  const insp = url.pathname.match(/^\/api\/inspo\/([a-f0-9]{16})(\/share|\/focus)?$/);
  if (route === "POST /api/inspo" || insp) {
    if (!user) return json(res, 401, { error: "Please sign in" });
    if (route === "POST /api/inspo") {
      const body = await readJSON(req, 1024 * 1024);
      const saved = (await accounts.loadState(user)) || {};
      let id;
      try {
        id = await inspo.addInspo(user, body && body.image, (saved.inspo || []).length);
      } catch (e) {
        if (e.status) return json(res, e.status, { error: e.code });
        console.warn("Saving inspo:", e.message);
        return json(res, 502, { error: "storage", reason: e.reason || "" });
      }
      // Gemini looks once: where the elf scene is (to zoom the tile in), and whether it can be shared.
      let info = null;
      try { info = await pool.describe(await inspo.getInspo(user, id), { timeoutMs: 20000 }); } catch (e) { console.warn("Describing inspo:", e.message); }
      if (body.share !== false) pool.share(user, id, null, info ? { describe: async () => info } : {}).catch((e) => console.warn("Sharing inspo:", e.message));
      return json(res, 200, { id, box: info ? info.box : null });
    }
    if (insp[2] === "/focus") {
      if (req.method !== "POST") return json(res, 405, { error: "POST only" });
      const buf = await inspo.getInspo(user, insp[1]);
      if (!buf) return json(res, 404, { error: "Not found" });
      try { return json(res, 200, { box: (await pool.describe(buf, { timeoutMs: 20000 })).box }); }
      catch (e) { return json(res, 502, { error: "ai" }); }
    }
    if (insp[2]) {
      if (req.method !== "POST") return json(res, 405, { error: "POST only" });
      const body = (await readJSON(req, 1000)) || {};
      if (body.share === false) { await pool.unshare(user, insp[1]); return json(res, 200, { shared: false }); }
      const buf = await inspo.getInspo(user, insp[1]);
      if (!buf) return json(res, 404, { error: "Not found" });
      return json(res, 200, await pool.share(user, insp[1], buf));
    }
    if (req.method === "GET") {
      const buf = await inspo.getInspo(user, insp[1]);
      if (!buf) return json(res, 404, { error: "Not found" });
      return send(res, 200, "image/jpeg", buf, { "Cache-Control": "private, max-age=31536000, immutable" });
    }
    if (req.method === "DELETE") {
      // Deleting takes it off your own list. If it's shared, other moms keep it (picture and all);
      // turning sharing off first is how to take it back from them.
      if (await pool.isShared(user, insp[1]).catch(() => false)) return json(res, 200, { ok: true, keptForOthers: true });
      await inspo.deleteInspo(user, insp[1]);
      return json(res, 200, { ok: true });
    }
  }

  if (route === "GET /api/state") {
    if (!user) return json(res, 200, { state: null, mode: "browser" });
    return json(res, 200, { state: await accounts.loadState(user), mode: "account" });
  }
  if (route === "PUT /api/state") {
    if (!user) return json(res, 400, { error: "Not signed in" });
    const body = await readJSON(req, MAX_STATE_BYTES);
    if (!body || typeof body.state !== "object") return json(res, 400, { error: "No state" });
    const problem = photoProblem(body.state);
    if (problem) return json(res, 413, { error: problem });
    // Each save names the version it started from. If another device saved since, send back the
    // newer one so the browser can combine them instead of overwriting (photos were being lost).
    const current = await accounts.loadState(user);
    if (current && (current.rev || 0) !== (Number(body.state.rev) || 0)) return json(res, 409, { error: "newer", state: current });
    body.state.rev = (Number(body.state.rev) || 0) + 1;
    await accounts.saveState(user, body.state);
    return json(res, 200, { ok: true, rev: body.state.rev });
  }
  return json(res, 404, { error: "Not found" });
}

const server = http.createServer(async (req, res) => {
  const url = new URL(req.url, "http://localhost");
  if (url.pathname.startsWith("/api/")) {
    try {
      return await api(req, res, url);
    } catch (e) {
      console.error(e);
      return json(res, e.status || 500, { error: e.status ? e.message : "Something went wrong", reason: e.reason || "" });
    }
  }
  // Pictures for the built-in ideas.
  const pic = url.pathname.match(/^\/idea-pics\/([a-z0-9-]+\.jpg)$/);
  if (pic && req.method === "GET") {
    return fs.readFile(path.join(__dirname, "idea-pics", pic[1]), (err, data) => {
      if (err) return send(res, 404, "text/plain", "Not found");
      send(res, 200, "image/jpeg", data, { "Cache-Control": "public, max-age=604800" });
    });
  }
  const file = STATIC[url.pathname];
  if (req.method !== "GET" || !file) return send(res, 404, "text/plain", "Not found");
  fs.readFile(path.join(__dirname, file[0]), (err, data) => {
    if (err) return send(res, 500, "text/plain", "Error");
    send(res, 200, file[1], data);
  });
});

if (require.main === module) {
  server.listen(PORT, () => {
    console.log("Elf on the Shelf planner at http://localhost:" + PORT);
    if (loginOn() && !process.env.SESSION_SECRET) console.log("SESSION_SECRET is not set, so restarting the app signs everyone out.");
    if (loginOn()) console.log(accounts.storageName() === "supabase" ? "Planners are saved in Supabase." : "Planners are saved in the data folder on this computer.");
    if (process.env.GOOGLE_CLIENT_ID && !googleClientId()) console.warn("GOOGLE_CLIENT_ID doesn't look like a Google client ID (it should be just the ID, ending in .apps.googleusercontent.com), so sign-in is off. Its value is not shown.");
    console.log(loginOn() ? "Sign in with Google is on." : "GOOGLE_CLIENT_ID is not set, so there's no login and data stays in the browser.");
    if (!geminiKey()) console.log("GEMINI_API_KEY is not set, so AI suggestions are off.");
    if (!process.env.BRAVE_API_KEY) console.log("BRAVE_API_KEY is not set, so Pinterest and blog ideas are off.");
    if (!process.env.YOUTUBE_API_KEY) console.log("YOUTUBE_API_KEY is not set, so YouTube ideas are off.");
    if (!process.env.REDDIT_CLIENT_ID && process.env.REDDIT_PUBLIC !== "1") console.log("Reddit is off. Add Reddit app keys, or set REDDIT_PUBLIC=1 to try its public search.");
  });
}

module.exports = server;
module.exports.photoProblem = photoProblem;
module.exports.MAX_PHOTOS = MAX_PHOTOS;
module.exports.googleClientId = googleClientId;

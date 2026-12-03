// Inspo: screenshots people save as ideas for later.
//
// Pictures are kept apart from the planner (which is saved whole on every change), in
// Supabase Storage on a host or data/inspo/<person>/ on your own computer. Each person can
// only reach their own: the path always starts with their hashed account key.
const crypto = require("crypto");
const fs = require("fs");
const path = require("path");
const { userKey, supabaseOrigin } = require("./accounts");

const BUCKET = "elf-inspo";
const MAX_BYTES = 700 * 1024; // a phone screenshot shrunk in the browser is usually 150-300 KB
const MAX_PER_PERSON = 150;
const ID_RE = /^[a-f0-9]{16}$/;
const dir = () => path.join(process.env.ELF_DATA_DIR || path.join(__dirname, "..", "data"), "inspo");

function storage(env) {
  const key = env.SUPABASE_SECRET_KEY || env.SUPABASE_SERVICE_KEY;
  if (!env.SUPABASE_URL || !key) return null;
  return { base: supabaseOrigin(env.SUPABASE_URL) + "/storage/v1", headers: { apikey: key, Authorization: "Bearer " + key } };
}
const objectPath = (user, id) => keyPath(userKey(user), id);
const keyPath = (key, id) => key + "/" + id + ".jpg";

// Takes a data:image/jpeg URL from the browser. Returns the new picture's id.
async function addInspo(user, dataUrl, count, { env = process.env, fetchImpl = globalThis.fetch } = {}) {
  if (count >= MAX_PER_PERSON) throw Object.assign(new Error("too many"), { status: 413, code: "too-many-inspo" });
  const m = /^data:image\/jpeg;base64,([A-Za-z0-9+/=]+)$/.exec(String(dataUrl || ""));
  if (!m) throw Object.assign(new Error("JPEG only"), { status: 400, code: "bad-image" });
  const buf = Buffer.from(m[1], "base64");
  if (buf.length > MAX_BYTES) throw Object.assign(new Error("too big"), { status: 413, code: "inspo-too-big" });
  if (buf[0] !== 0xff || buf[1] !== 0xd8) throw Object.assign(new Error("not a JPEG"), { status: 400, code: "bad-image" });
  const id = crypto.randomBytes(8).toString("hex");
  const db = storage(env);
  if (!db) {
    const folder = path.join(dir(), userKey(user));
    fs.mkdirSync(folder, { recursive: true });
    fs.writeFileSync(path.join(folder, id + ".jpg"), buf);
    return id;
  }
  const put = () => fetchImpl(db.base + "/object/" + BUCKET + "/" + objectPath(user, id), {
    method: "POST", headers: Object.assign({ "Content-Type": "image/jpeg", "x-upsert": "true" }, db.headers), body: buf
  });
  await putObject(db, objectPath(user, id), buf, fetchImpl);
  return id;
}

// Supabase's own words about a failure, trimmed, so the app can say why (never the key).
async function reasonOf(res) {
  const text = await res.text().catch(() => "");
  let msg = text;
  try { const j = JSON.parse(text); msg = [j.error, j.message].filter(Boolean).join(": "); } catch (e) { /* plain text */ }
  if (/^\s*</.test(msg)) msg = (/<title>([^<]*)<\/title>/i.exec(msg) || [, "an error page"])[1].trim(); // Cloudflare's HTML page
  return String(msg || "").replace(/sb_[a-z]+_[A-Za-z0-9_-]+|eyJ[A-Za-z0-9._-]+/g, "[key]").slice(0, 200);
}
async function putObject(db, objPath, buf, fetchImpl) {
  const put = () => fetchImpl(db.base + "/object/" + BUCKET + "/" + objPath, {
    method: "POST", headers: Object.assign({ "Content-Type": "image/jpeg", "x-upsert": "true" }, db.headers), body: buf
  });
  let res = await put();
  // Supabase (behind Cloudflare) sometimes answers 5xx for a moment; wait and try twice more.
  for (let i = 0; i < 2 && res.status >= 500; i++) {
    await new Promise((r) => setTimeout(r, 800 * (i + 1)));
    res = await put();
  }
  let reason = res.ok ? "" : await reasonOf(res);
  if (!res.ok && /bucket/i.test(reason)) {
    // First screenshot ever: make the private bucket, then try again.
    const made = await fetchImpl(db.base + "/bucket", {
      method: "POST", headers: Object.assign({ "Content-Type": "application/json" }, db.headers),
      body: JSON.stringify({ id: BUCKET, name: BUCKET, public: false })
    });
    if (!made.ok) reason = "making the bucket: " + (await reasonOf(made));
    else { res = await put(); reason = res.ok ? "" : await reasonOf(res); }
  }
  if (!res.ok) throw Object.assign(new Error("Supabase Storage answered " + res.status + " when saving a screenshot: " + reason), { code: "storage", reason: (res.status + " " + reason).trim() });
}

// A quick check that pictures can be stored: save, read back and delete a tiny test picture.
const TEST_JPEG = Buffer.from("/9j/4AAQSkZJRgABAQAAAQABAAD/2wBDAAgGBgcGBQgHBwcJCQgKDBQNDAsLDBkSEw8UHRofHh0aHBwgJC4nICIsIxwcKDcpLDAxNDQ0Hyc5PTgyPC4zNDL/wAALCAABAAEBAREA/8QAFAABAAAAAAAAAAAAAAAAAAAACf/EABQQAQAAAAAAAAAAAAAAAAAAAAD/2gAIAQEAAD8AKp//2Q==", "base64");
async function checkStorage({ env = process.env, fetchImpl = globalThis.fetch } = {}) {
  const db = storage(env);
  if (!db) return { ok: true, where: "files" };
  try {
    await putObject(db, "_check/ping.jpg", TEST_JPEG, fetchImpl);
    // Also a screenshot-sized one, since small and large uploads can fail differently.
    try { await putObject(db, "_check/big.jpg", Buffer.concat([TEST_JPEG, crypto.randomBytes(400 * 1024)]), fetchImpl); }
    catch (e) { return { ok: false, step: "save-big", reason: e.reason || String(e.message).slice(0, 200) }; }
    await fetchImpl(db.base + "/object/" + BUCKET + "/_check/big.jpg", { method: "DELETE", headers: db.headers }).catch(() => {});
    const got = await fetchImpl(db.base + "/object/" + BUCKET + "/_check/ping.jpg", { headers: db.headers });
    if (!got.ok) return { ok: false, step: "read", reason: got.status + " " + (await reasonOf(got)) };
    await fetchImpl(db.base + "/object/" + BUCKET + "/_check/ping.jpg", { method: "DELETE", headers: db.headers });
    return { ok: true, where: "supabase" };
  } catch (e) {
    return { ok: false, step: "save", reason: e.reason || String(e.message).slice(0, 200) };
  }
}

async function getInspo(user, id, opts) {
  return getByKey(userKey(user), id, opts);
}
// By hashed account key, for pictures someone shared.
async function getByKey(key, id, { env = process.env, fetchImpl = globalThis.fetch } = {}) {
  if (!ID_RE.test(String(id)) || !/^[a-f0-9]{32}$/.test(String(key))) return null;
  const db = storage(env);
  if (!db) {
    try { return fs.readFileSync(path.join(dir(), key, id + ".jpg")); } catch (e) { return null; }
  }
  const res = await fetchImpl(db.base + "/object/" + BUCKET + "/" + keyPath(key, id), { headers: db.headers });
  return res.ok ? Buffer.from(await res.arrayBuffer()) : null;
}

async function deleteInspo(user, id, { env = process.env, fetchImpl = globalThis.fetch } = {}) {
  if (!ID_RE.test(String(id))) return;
  const db = storage(env);
  if (!db) {
    try { fs.unlinkSync(path.join(dir(), userKey(user), id + ".jpg")); } catch (e) { /* already gone */ }
    return;
  }
  await fetchImpl(db.base + "/object/" + BUCKET + "/" + objectPath(user, id), { method: "DELETE", headers: db.headers });
}

module.exports = { addInspo, getInspo, getByKey, deleteInspo, checkStorage, MAX_PER_PERSON };

// Inspo: screenshots people save as ideas for later.
//
// Pictures are kept apart from the planner (which is saved whole on every change), in
// Supabase Storage on a host or data/inspo/<person>/ on your own computer. Each person can
// only reach their own: the path always starts with their hashed account key.
const crypto = require("crypto");
const fs = require("fs");
const path = require("path");
const { userKey } = require("./accounts");

const BUCKET = "elf-inspo";
const MAX_BYTES = 700 * 1024; // a phone screenshot shrunk in the browser is usually 150-300 KB
const MAX_PER_PERSON = 150;
const ID_RE = /^[a-f0-9]{16}$/;
const dir = () => path.join(process.env.ELF_DATA_DIR || path.join(__dirname, "..", "data"), "inspo");

function storage(env) {
  const key = env.SUPABASE_SECRET_KEY || env.SUPABASE_SERVICE_KEY;
  if (!env.SUPABASE_URL || !key) return null;
  return { base: env.SUPABASE_URL.replace(/\/+$/, "") + "/storage/v1", headers: { apikey: key, Authorization: "Bearer " + key } };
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
  let res = await put();
  if (!res.ok && /bucket/i.test(await res.text().catch(() => ""))) {
    // First screenshot ever: make the private bucket, then try again.
    await fetchImpl(db.base + "/bucket", {
      method: "POST", headers: Object.assign({ "Content-Type": "application/json" }, db.headers),
      body: JSON.stringify({ id: BUCKET, name: BUCKET, public: false })
    });
    res = await put();
  }
  if (!res.ok) throw new Error("Supabase Storage answered " + res.status + " when saving a screenshot");
  return id;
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

module.exports = { addInspo, getInspo, getByKey, deleteInspo, MAX_PER_PERSON };

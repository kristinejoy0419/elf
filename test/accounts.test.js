const test = require("node:test");
const assert = require("node:assert");
const fs = require("fs");
const os = require("os");
const path = require("path");

const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), "elf-data-"));
process.env.ELF_DATA_DIR = dataDir;
const accounts = require("../server/accounts");

const goodInfo = (over) => Object.assign({
  iss: "https://accounts.google.com", aud: "123-client.apps.googleusercontent.com", sub: "u1", email: "kid@example.com",
  email_verified: "true", name: "Pat", exp: String(Math.floor(Date.now() / 1000) + 3600)
}, over);
const fakeGoogle = (info, ok = true) => async () => ({ ok, json: async () => info });

test("accepts a Google token for this app", async () => {
  const user = await accounts.verifyGoogleToken("tok", { clientId: "123-client.apps.googleusercontent.com", fetchImpl: fakeGoogle(goodInfo()) });
  assert.deepStrictEqual(user, { sub: "u1", email: "kid@example.com", name: "Pat", picture: null });
});

test("rejects tokens for other apps, expired or unverified ones", async () => {
  const check = (info, ok) => accounts.verifyGoogleToken("tok", { clientId: "123-client.apps.googleusercontent.com", fetchImpl: fakeGoogle(info, ok) });
  await assert.rejects(check(goodInfo({ aud: "someone-else" })));
  await assert.rejects(check(goodInfo({ iss: "evil.example.com" })));
  await assert.rejects(check(goodInfo({ exp: "1" })));
  await assert.rejects(check(goodInfo({ email_verified: "false" })));
  await assert.rejects(check(goodInfo(), false));
  await assert.rejects(accounts.verifyGoogleToken("tok", { clientId: "", fetchImpl: fakeGoogle(goodInfo()) }));
});

test("sign in, save and load your planner, sign out", async (t) => {
  process.env.GOOGLE_CLIENT_ID = "123-client.apps.googleusercontent.com";
  const realFetch = globalThis.fetch;
  globalThis.fetch = async (url, init) => String(url).startsWith("https://oauth2.googleapis.com/tokeninfo")
    ? { ok: true, json: async () => goodInfo() }
    : realFetch(url, init);
  delete require.cache[require.resolve("../server")];
  const server = require("../server");
  await new Promise((r) => server.listen(0, r));
  t.after(() => { server.close(); globalThis.fetch = realFetch; delete process.env.GOOGLE_CLIENT_ID; fs.rmSync(dataDir, { recursive: true, force: true }); });
  const base = "http://localhost:" + server.address().port;
  const jsonHeaders = { "Content-Type": "application/json" };

  assert.strictEqual((await realFetch(base + "/api/state")).status, 401, "signed out can't read data");
  assert.strictEqual((await realFetch(base + "/api/ideas?props=a")).status, 200, "visitors can try ideas before signing in");
  const guestAsk = () => realFetch(base + "/api/suggest", { method: "POST", headers: jsonHeaders, body: "{}" }).then((r) => r.status);
  for (let i = 0; i < 5; i++) assert.notStrictEqual(await guestAsk(), 429, "visitors get a few AI tries");
  assert.strictEqual(await guestAsk(), 429, "then visitors are asked to sign in");
  const cfg = await (await realFetch(base + "/api/config")).json();
  assert.strictEqual(cfg.googleClientId, "123-client.apps.googleusercontent.com");

  const login = await realFetch(base + "/api/login", { method: "POST", headers: jsonHeaders, body: JSON.stringify({ credential: "tok" }) });
  assert.strictEqual(login.status, 200);
  const cookie = login.headers.get("set-cookie").split(";")[0];
  assert.match(login.headers.get("set-cookie"), /HttpOnly/);
  const auth = { cookie };

  assert.deepStrictEqual((await (await realFetch(base + "/api/me", { headers: auth })).json()).user.name, "Pat");
  assert.strictEqual((await (await realFetch(base + "/api/state", { headers: auth })).json()).state, null);
  const put = await realFetch(base + "/api/state", { method: "PUT", headers: Object.assign({}, jsonHeaders, auth), body: JSON.stringify({ state: { props: ["Glitter"] } }) });
  assert.strictEqual(put.status, 200);
  assert.deepStrictEqual(await put.json(), { ok: true, rev: 1 });
  assert.deepStrictEqual((await (await realFetch(base + "/api/state", { headers: auth })).json()).state, { props: ["Glitter"], rev: 1 });

  // A save from an older copy (another device) is refused with the newer one, so nothing is overwritten.
  const stale = await realFetch(base + "/api/state", { method: "PUT", headers: Object.assign({}, jsonHeaders, auth), body: JSON.stringify({ state: { props: ["Old"] } }) });
  assert.strictEqual(stale.status, 409);
  assert.deepStrictEqual((await stale.json()).state, { props: ["Glitter"], rev: 1 });
  const next = await realFetch(base + "/api/state", { method: "PUT", headers: Object.assign({}, jsonHeaders, auth), body: JSON.stringify({ state: { props: ["Glitter", "Tape"], rev: 1 } }) });
  assert.deepStrictEqual(await next.json(), { ok: true, rev: 2 });

  const formPost = await realFetch(base + "/api/state", { method: "PUT", headers: Object.assign({ "Content-Type": "text/plain" }, auth), body: "{}" });
  assert.strictEqual(formPost.status, 415, "only JSON is accepted");

  await realFetch(base + "/api/logout", { method: "POST", headers: Object.assign({}, jsonHeaders, auth), body: "{}" });
  assert.strictEqual((await realFetch(base + "/api/state", { headers: auth })).status, 401, "old session is gone");
});

test("sessions are signed, survive a restart, and reject tampering", () => {
  process.env.SESSION_SECRET = "s3cret";
  const fresh = () => { delete require.cache[require.resolve("../server/accounts")]; return require("../server/accounts"); };
  const a = fresh();
  const sid = a.startSession({ sub: "u1", name: "Pat" });
  const req = (v) => ({ headers: { cookie: "x=1; elf_sid=" + v } });
  assert.strictEqual(a.userFor(req(sid)).name, "Pat");
  const b = fresh(); // like the host restarting the app
  assert.strictEqual(b.userFor(req(sid)).name, "Pat");
  const [payload, mac] = sid.split(".");
  const forged = Buffer.from(JSON.stringify({ u: { sub: "u2", name: "Eve" }, until: Date.now() + 1e9 })).toString("base64url");
  assert.strictEqual(b.userFor(req(forged + "." + mac)), null);
  assert.strictEqual(b.userFor(req(payload + "." + mac.slice(1) + "A")), null);
  process.env.SESSION_SECRET = "other";
  assert.strictEqual(fresh().userFor(req(sid)), null, "a new secret signs everyone out");
  b.endSession(req(sid));
  delete process.env.SESSION_SECRET;
  assert.match(a.sessionCookie("v", true), /; Secure$/);
  assert.doesNotMatch(a.sessionCookie("v", false), /Secure/);
});

test("planners save to and load from Supabase when it's set up", async () => {
  const env = { SUPABASE_URL: "https://abc.supabase.co/", SUPABASE_SECRET_KEY: "svc" };
  const calls = [];
  let row = null;
  const fetchImpl = async (url, init = {}) => {
    calls.push({ url, init });
    if (init.method === "POST") { row = JSON.parse(init.body); return { ok: true, json: async () => null }; }
    return { ok: true, json: async () => (row ? [{ state: row.state }] : []) };
  };
  const user = { sub: "u1" };
  assert.strictEqual(accounts.storageName(env), "supabase");
  assert.strictEqual(await accounts.loadState(user, { env, fetchImpl }), null);
  await accounts.saveState(user, { props: ["Glitter"] }, { env, fetchImpl });
  assert.deepStrictEqual(await accounts.loadState(user, { env, fetchImpl }), { props: ["Glitter"] });
  const save = calls.find((c) => c.init.method === "POST");
  assert.strictEqual(save.url, "https://abc.supabase.co/rest/v1/elf_state?on_conflict=id");
  assert.strictEqual(save.init.headers.Authorization, "Bearer svc");
  assert.match(save.init.headers.Prefer, /merge-duplicates/);
  assert.strictEqual(row.id, accounts.userKey(user));
  assert.ok(!JSON.stringify(row).includes("u1"), "the Google id itself isn't stored");
  await assert.rejects(accounts.saveState(user, {}, { env, fetchImpl: async () => ({ ok: false, status: 401 }) }), /401/);
  assert.strictEqual(accounts.storageName({}), "files");
});

test("Supabase address works even when pasted with a path on the end", () => {
  const { supabaseOrigin } = require("../server/accounts");
  assert.strictEqual(supabaseOrigin("https://abc.supabase.co"), "https://abc.supabase.co");
  assert.strictEqual(supabaseOrigin("https://abc.supabase.co/"), "https://abc.supabase.co");
  assert.strictEqual(supabaseOrigin("https://abc.supabase.co/rest/v1/"), "https://abc.supabase.co");
  assert.strictEqual(supabaseOrigin(" https://abc.supabase.co/storage/v1 "), "https://abc.supabase.co");
});

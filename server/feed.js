// Finds Elf on the Shelf ideas on YouTube and Reddit that use the props you have.
//
// YouTube needs YOUTUBE_API_KEY (YouTube Data API v3).
// Pinterest pins and blog posts come from Brave Search and need BRAVE_API_KEY.
// Reddit uses REDDIT_CLIENT_ID and REDDIT_CLIENT_SECRET (an app-only "script" app).
// Without them it is off, unless REDDIT_PUBLIC=1 asks for its public search, which Reddit often blocks.

const UA = "elf-on-the-shelf-planner/0.1";
const MAX_PROPS = 5;
const PER_QUERY = 10;
const QUERY_STYLES = ['"elf on the shelf" %', '"elf on the shelf" % idea', 'funny elf on the shelf with %', '"elf on the shelf" % setup', 'elf on the shelf % easy idea'];
const CACHE_MS = 6 * 60 * 60 * 1000;

const { geminiKey, pickSingleSetups } = require("./ai");
const cache = new Map(); // query url -> { at, items }

// "Old magazines" -> ["old magazin", "magazin"]: the whole phrase and its last word.
function norm(s) {
  return s.toLowerCase().trim().replace(/s$/, "").replace(/e$/, "");
}
function propKeys(prop) {
  const words = prop.toLowerCase().trim().split(/\s+/);
  const keys = [norm(prop)];
  const last = norm(words[words.length - 1] || "");
  if (last.length >= 3 && !keys.includes(last)) keys.push(last);
  return keys;
}
function matches(text, phrase) {
  return propKeys(phrase).some((k) => k && text.includes(k));
}

// Some pages send UTF-8 that was read as Latin-1, so "Shelf®" arrives as "ShelfÂ®".
// Turn those runs back into the characters they were meant to be.
function fixMojibake(s) {
  return s.replace(/[\u00c2-\u00f4][\u0080-\u00bf]+/g, (run) => {
    const fixed = Buffer.from(run, "latin1").toString("utf8");
    return fixed.includes("\ufffd") ? run : fixed;
  });
}
function decodeEntities(s) {
  return fixMojibake(String(s || "")
    .replace(/&#x([0-9a-f]+);/gi, (m, h) => String.fromCodePoint(parseInt(h, 16)))
    .replace(/&#(\d+);/g, (m, d) => String.fromCodePoint(Number(d)))
    .replace(/&quot;/g, '"').replace(/&#39;/g, "'").replace(/&nbsp;/g, " ")
    .replace(/&lt;/g, "<").replace(/&gt;/g, ">").replace(/&amp;/g, "&"));
}

// Lists of many ideas ("20 DIY Elf Ideas", "75+ Easy Ideas", "Elf Ideas 2026") aren't one
// setup you can copy, so they're left out. Only single setups are shown.
function isRoundup(title, url) {
  const t = String(title || "").toLowerCase().replace(/\b(day|night|week|no\.?|#)\s*\d+/g, " ");
  if (/(^|[\s(\[#])\d+\+?\s/.test(t)) return true;                  // "20 DIY…", "75+ Clever…"
  if (/\b(ideas|ways|things|setups|roundup|round-up|compilation|collection|list of)\b/.test(t)) return true;
  if (/\bbest\b.*\bidea/.test(t)) return true;
  // Printables, templates, coloring pages, kids' crafts and bare board pins aren't elf setups.
  if (/\b(printables?|templates?|coloring|colouring|props|crafts?|diys|activities|worksheets?|kit|bundle|patterns?|crochet|knit|knitting|sewing|clothes|outfits?)\b/.test(t)) return true;
  if (/\b(read aloud|read-aloud|story ?time|storybook|book review|unboxing|haul|song|lyrics|official trailer)\b/.test(t) || /\bby: /.test(t)) return true;
  if (/^pin on\b/.test(t) || /\(20\d\d\)|\b20\d\d\b/.test(t)) return true;
  try {
    const path = new URL(url).pathname.toLowerCase();
    if (/[/-]ideas([/-]|$)/.test(path) && !/\/pin\//.test(path)) return true;
  } catch (e) { /* no url */ }
  return false;
}
function httpsOnly(u) {
  try {
    const url = new URL(decodeEntities(u));
    return url.protocol === "https:" ? url.href : null;
  } catch (e) {
    return null;
  }
}

async function getJSON(fetchImpl, url, init) {
  const res = await fetchImpl(url, init);
  if (!res.ok) throw new Error(url.split("?")[0] + " answered " + res.status);
  return res.json();
}

async function cached(key, load, now) {
  const hit = cache.get(key);
  if (hit && now() - hit.at < CACHE_MS) return hit.items;
  const items = await load();
  cache.set(key, { at: now(), items });
  return items;
}

// ---------- YouTube ----------
async function searchYouTube(query, { fetchImpl, env, now }) {
  const url = "https://www.googleapis.com/youtube/v3/search?" + new URLSearchParams({
    part: "snippet", type: "video", maxResults: String(PER_QUERY), safeSearch: "strict",
    q: query, key: env.YOUTUBE_API_KEY
  });
  return cached("yt:" + query, async () => {
    const data = await getJSON(fetchImpl, url);
    return (data.items || []).filter((it) => it.id && it.id.videoId).map((it) => ({
      id: "yt-" + it.id.videoId,
      source: "YouTube",
      title: decodeEntities(it.snippet.title),
      text: decodeEntities(it.snippet.title + " " + it.snippet.description),
      url: "https://www.youtube.com/watch?v=" + encodeURIComponent(it.id.videoId),
      thumbnail: httpsOnly(((it.snippet.thumbnails || {}).medium || (it.snippet.thumbnails || {}).default || {}).url),
      author: decodeEntities(it.snippet.channelTitle)
    }));
  }, now);
}

// ---------- Reddit ----------
let redditToken = null; // { token, until }
async function redditAuth({ fetchImpl, env, now }) {
  if (!env.REDDIT_CLIENT_ID || !env.REDDIT_CLIENT_SECRET) return null;
  if (redditToken && redditToken.until > now()) return redditToken.token;
  const basic = Buffer.from(env.REDDIT_CLIENT_ID + ":" + env.REDDIT_CLIENT_SECRET).toString("base64");
  const data = await getJSON(fetchImpl, "https://www.reddit.com/api/v1/access_token", {
    method: "POST",
    headers: { Authorization: "Basic " + basic, "User-Agent": UA, "Content-Type": "application/x-www-form-urlencoded" },
    body: "grant_type=client_credentials"
  });
  redditToken = { token: data.access_token, until: now() + (data.expires_in - 60) * 1000 };
  return redditToken.token;
}

async function searchReddit(query, ctx) {
  const token = await redditAuth(ctx);
  const base = token ? "https://oauth.reddit.com/search" : "https://www.reddit.com/search.json";
  const url = base + "?" + new URLSearchParams({ q: query, limit: String(PER_QUERY), sort: "relevance", type: "link", raw_json: "1" });
  const headers = { "User-Agent": UA };
  if (token) headers.Authorization = "Bearer " + token;
  return cached("rd:" + query, async () => {
    const data = await getJSON(ctx.fetchImpl, url, { headers });
    return ((data.data || {}).children || []).map((c) => c.data).filter((p) => p && !p.over_18).map((p) => {
      const preview = p.preview && p.preview.images && p.preview.images[0];
      const thumb = (preview && (preview.resolutions || []).slice(-2)[0]) || (preview && preview.source);
      return {
        id: "rd-" + p.id,
        source: "Reddit",
        title: decodeEntities(p.title),
        text: decodeEntities(p.title + " " + (p.selftext || "")),
        url: "https://www.reddit.com" + p.permalink,
        thumbnail: httpsOnly(thumb ? thumb.url : p.thumbnail),
        author: "r/" + p.subreddit
      };
    });
  }, ctx.now);
}

// ---------- Brave Search: Pinterest and blogs ----------
function stripTags(s) {
  return decodeEntities(String(s || "").replace(/<[^>]*>/g, ""));
}
function hostOf(u) {
  try { return new URL(u).hostname.replace(/^www\./, ""); } catch (e) { return ""; }
}
const NOT_BLOGS = ["pinterest.", "youtube.com", "youtu.be", "reddit.com", "facebook.com", "instagram.com", "tiktok.com", "amazon.", "etsy.com", "walmart.com", "target.com"];

async function searchBrave(query, kind, ctx) {
  const q = kind === "pinterest"
    ? query + " site:pinterest.com"
    : query + " idea -site:pinterest.com -site:youtube.com -site:reddit.com";
  const url = "https://api.search.brave.com/res/v1/web/search?" + new URLSearchParams({
    q, count: String(PER_QUERY), safesearch: "strict", country: "us"
  });
  return cached("br:" + q, async () => {
    const data = await getJSON(ctx.fetchImpl, url, {
      headers: { Accept: "application/json", "X-Subscription-Token": ctx.env.BRAVE_API_KEY }
    });
    return ((data.web || {}).results || []).map((r) => {
      const link = httpsOnly(r.url);
      const host = hostOf(r.url);
      if (!link) return null;
      const isPin = /(^|\.)pinterest\./.test(host);
      if (kind === "pinterest" ? !isPin : NOT_BLOGS.some((h) => host.includes(h))) return null;
      if (isPin && !/\/pin\//.test(new URL(link).pathname)) return null; // single pins only, not idea boards
      return {
        id: (isPin ? "pin-" : "blog-") + link,
        source: isPin ? "Pinterest" : "Blog",
        title: stripTags(r.title),
        text: stripTags(r.title + " " + (r.description || "") + " " + (r.extra_snippets || []).join(" ")),
        url: link,
        thumbnail: httpsOnly((r.thumbnail || {}).src),
        author: isPin ? "Pinterest" : (r.profile && r.profile.name) || host
      };
    }).filter(Boolean);
  }, ctx.now);
}

// ---------- preview images ----------
// Many results come back without a thumbnail, so read the page's own preview
// image (og:image or twitter:image), the one shown when a link is shared.
const imageCache = new Map(); // page url -> image url or null
function metaImage(html, base) {
  const tags = html.match(/<meta\b[^>]*>/gi) || [];
  for (const want of ["og:image", "og:image:url", "og:image:secure_url", "twitter:image", "twitter:image:src"]) {
    for (const tag of tags) {
      const key = (tag.match(/\b(?:property|name)\s*=\s*["']([^"']+)["']/i) || [])[1];
      if (!key || key.toLowerCase() !== want) continue;
      const content = (tag.match(/\bcontent\s*=\s*["']([^"']+)["']/i) || [])[1];
      if (!content) continue;
      try { return httpsOnly(new URL(decodeEntities(content), base).href); } catch (e) { /* try next */ }
    }
  }
  return null;
}
async function previewImage(pageUrl, ctx) {
  if (imageCache.has(pageUrl)) return imageCache.get(pageUrl);
  let img = null;
  try {
    const res = await ctx.fetchImpl(pageUrl, {
      headers: { "User-Agent": "Mozilla/5.0 (compatible; " + UA + ")", Accept: "text/html" },
      redirect: "follow",
      signal: AbortSignal.timeout(10000)
    });
    if (res.ok) img = metaImage((await res.text()).slice(0, 3000000), pageUrl); // Pinterest pages are ~1.4 MB with og:image near the end
  } catch (e) { /* no picture, that's fine */ }
  imageCache.set(pageUrl, img);
  return img;
}

// ---------- one setup per result ----------
// With a Gemini key, AI reads each web result (YouTube, Pinterest, blogs, Reddit) and keeps only those showing one
// specific elf scene. Answers are remembered per result, so each is judged once.
const verdicts = new Map(); // idea id -> false (not a single setup), or the items it needs
// Paper, a pen and scissors are in every home, so ideas can use them without listing them.
const BASICS = ["paper", "pen", "pencil", "scissors", "note", "sign"];
// "Craft supplies" covers the usual craft-drawer things.
const CRAFT = ["googly eye", "pipe cleaner", "pom pom", "popsicle stick", "paint", "glitter", "glue", "felt", "ribbon", "construction paper", "craft stick", "sticker"];
function haveAll(needs, props) {
  const crafts = props.some((p) => /craft/i.test(p));
  return needs.every((n) => BASICS.some((b) => norm(n) === norm(b)) || (crafts && CRAFT.some((c) => n.includes(c))) ||
    props.some((p) => matches(n, p) || matches(p.toLowerCase(), n)));
}
async function keepSingleSetups(ideas, texts, ctx) {
  if (!geminiKey(ctx.env)) return;
  const web = ideas;
  const unknown = web.filter((i) => !verdicts.has(i.id)).slice(0, 60);
  if (unknown.length) {
    try {
      const keep = await pickSingleSetups(unknown.map((i) => ({ id: i.id, title: i.title, text: texts[i.id] || "" })), { env: ctx.env, fetchImpl: ctx.fetchImpl });
      for (const i of unknown) verdicts.set(i.id, keep.has(i.id) ? keep.get(i.id) : false);
      if (verdicts.size > 5000) verdicts.clear();
    } catch (e) {
      console.warn("Checking for single setups:", e.message); // keep what the title filter allowed
      return;
    }
  }
  // Only ideas you have everything for. When Gemini named what a scene needs, check all of it.
  for (let n = ideas.length - 1; n >= 0; n--) {
    const v = verdicts.get(ideas[n].id);
    if (v === false || (Array.isArray(v) && v.length && !haveAll(v, ctx.props || []))) ideas.splice(n, 1);
    else if (Array.isArray(v) && v.length) ideas[n].needs = v;
  }
}

// ---------- combine ----------
async function findIdeas({ props = [], tags = [] }, opts = {}) {
  const ctx = {
    fetchImpl: opts.fetchImpl || globalThis.fetch,
    env: opts.env || process.env,
    now: opts.now || Date.now,
    props
  };
  const sources = {};
  const jobs = [];
  // Each Generate asks a little differently (and, with many props, about a different few),
  // so pressing it again brings new results. Each wording is still cached on its own.
  const round = Math.max(0, Math.floor(Number(opts.round) || 0));
  const start = props.length > MAX_PROPS ? (round * MAX_PROPS) % props.length : 0;
  const chosen = props.concat(props).slice(start, start + Math.min(MAX_PROPS, props.length));
  const phrase = QUERY_STYLES[round % QUERY_STYLES.length];
  const queries = chosen.map((p) => phrase.replace("%", p));

  if (ctx.env.YOUTUBE_API_KEY) {
    sources.youtube = "ok";
    jobs.push(Promise.all(queries.map((q) => searchYouTube(q, ctx)))
      .catch((e) => { sources.youtube = "error"; console.warn("YouTube:", e.message); return []; }));
  } else {
    sources.youtube = "no-key";
  }
  if (ctx.env.BRAVE_API_KEY) {
    sources.pinterest = "ok";
    sources.blogs = "ok";
    jobs.push(Promise.all(queries.map((q) => searchBrave(q, "pinterest", ctx)))
      .catch((e) => { sources.pinterest = "error"; console.warn("Pinterest search:", e.message); return []; }));
    jobs.push(Promise.all(queries.map((q) => searchBrave(q, "blogs", ctx)))
      .catch((e) => { sources.blogs = "error"; console.warn("Blog search:", e.message); return []; }));
  } else {
    sources.pinterest = "no-key";
    sources.blogs = "no-key";
  }
  // Reddit runs with app credentials, or with its public search when REDDIT_PUBLIC=1.
  if ((ctx.env.REDDIT_CLIENT_ID && ctx.env.REDDIT_CLIENT_SECRET) || ctx.env.REDDIT_PUBLIC === "1") {
    sources.reddit = "ok";
    jobs.push(Promise.all(queries.map((q) => searchReddit(q, ctx)))
      .catch((e) => { sources.reddit = "error"; console.warn("Reddit:", e.message); return []; }));
  } else {
    sources.reddit = "off";
  }

  const seen = new Set();
  const ideas = [];
  const texts = {};
  for (const batch of await Promise.all(jobs)) {
    for (const item of batch.flat()) {
      if (seen.has(item.id)) continue;
      seen.add(item.id);
      if (isRoundup(item.title, item.url)) continue;
      const text = item.text.toLowerCase();
      if (!/\belf\b/.test(text)) continue;
      const uses = props.filter((p) => matches(text, p));
      if (!uses.length) continue;
      const matchedTags = tags.filter((t) => matches(text, t)).map((t) => t.toLowerCase());
      const { text: about, ...rest } = item;
      texts[item.id] = about;
      ideas.push({ ...rest, uses, tags: matchedTags });
    }
  }
  await keepSingleSetups(ideas, texts, ctx);
  ideas.sort((a, b) => (b.uses.length * 2 + b.tags.length * 3) - (a.uses.length * 2 + a.tags.length * 3));
  const top = ideas.slice(0, 24);
  await Promise.all(top.filter((i) => !i.thumbnail).map(async (i) => { i.thumbnail = await previewImage(i.url, ctx); }));
  return { ideas: top, sources };
}

function clearCache() {
  cache.clear();
  verdicts.clear();
  imageCache.clear();
  redditToken = null;
}

module.exports = { findIdeas, clearCache, propKeys, matches, haveAll, metaImage, isRoundup, decodeEntities };

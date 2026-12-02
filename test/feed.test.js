const test = require("node:test");
const assert = require("node:assert");
const { findIdeas, clearCache, propKeys, metaImage } = require("../server/feed");

function fakeFetch(routes) {
  const calls = [];
  const impl = async (url, init) => {
    calls.push({ url, init });
    for (const [prefix, body] of routes) {
      if (url.startsWith(prefix)) {
        if (body instanceof Error) return { ok: false, status: 503, json: async () => ({}) };
        const value = typeof body === "function" ? body(url) : body;
        return { ok: true, status: 200, json: async () => value, text: async () => String(value) };
      }
    }
    throw new Error("unexpected fetch " + url);
  };
  impl.calls = calls;
  return impl;
}

const youtube = {
  items: [
    { id: { videoId: "abc" }, snippet: { title: "Elf on the Shelf mason jar snow globe", description: "Glitter &amp; a jar",
      channelTitle: "Crafty Mom", thumbnails: { medium: { url: "https://i.ytimg.com/vi/abc/mqdefault.jpg" } } } },
    { id: { videoId: "zzz" }, snippet: { title: "Unrelated cooking video", description: "mason jar salad",
      channelTitle: "Chef", thumbnails: {} } }
  ]
};
const reddit = {
  data: { children: [
    { data: { id: "r1", title: "Our elf made a fairy lights runway", selftext: "used washi tape too", permalink: "/r/ElfOnTheShelf/comments/r1/x/",
      subreddit: "ElfOnTheShelf", over_18: false, thumbnail: "self",
      preview: { images: [{ source: { url: "https://preview.redd.it/a.jpg?w=1&amp;s=2" }, resolutions: [] }] } } },
    { data: { id: "r2", title: "elf nsfw", selftext: "fairy lights", permalink: "/r/x/comments/r2/", subreddit: "x", over_18: true } }
  ] }
};

test("prop keys match plural and adjective forms", () => {
  assert.deepStrictEqual(propKeys("Old magazines"), ["old magazin", "magazin"]);
  assert.deepStrictEqual(propKeys("Fairy lights"), ["fairy light", "light"]);
});

test("combines YouTube and Reddit, keeps only elf ideas that use your props", async () => {
  clearCache();
  const fetchImpl = fakeFetch([
    ["https://www.googleapis.com/youtube/v3/search", youtube],
    ["https://www.reddit.com/search.json", reddit]
  ]);
  const { ideas, sources } = await findIdeas(
    { props: ["Mason jars", "Fairy lights", "Washi tape"], tags: ["Glitter"] },
    { fetchImpl, env: { YOUTUBE_API_KEY: "k", REDDIT_PUBLIC: "1" }, now: () => 0 }
  );
  assert.strictEqual(sources.youtube, "ok");
  assert.strictEqual(sources.reddit, "ok");
  assert.deepStrictEqual(ideas.map((i) => i.id).sort(), ["rd-r1", "yt-abc"]);
  const yt = ideas.find((i) => i.id === "yt-abc");
  assert.deepStrictEqual(yt.uses, ["Mason jars"]);
  assert.deepStrictEqual(yt.tags, ["glitter"]);
  assert.strictEqual(yt.url, "https://www.youtube.com/watch?v=abc");
  const rd = ideas.find((i) => i.id === "rd-r1");
  assert.deepStrictEqual(rd.uses, ["Fairy lights", "Washi tape"]);
  assert.strictEqual(rd.thumbnail, "https://preview.redd.it/a.jpg?w=1&s=2");
  assert.strictEqual(rd.url, "https://www.reddit.com/r/ElfOnTheShelf/comments/r1/x/");
  assert.strictEqual(rd.text, undefined);
});

test("Reddit is off without credentials or REDDIT_PUBLIC", async () => {
  clearCache();
  const fetchImpl = fakeFetch([["https://www.googleapis.com/youtube/v3/search", youtube]]);
  const { sources } = await findIdeas({ props: ["Mason jars"] }, { fetchImpl, env: { YOUTUBE_API_KEY: "k" }, now: () => 0 });
  assert.strictEqual(sources.reddit, "off");
  assert.ok(fetchImpl.calls.every((c) => c.url.startsWith("https://www.googleapis.com/")));
});

test("without a YouTube key only Reddit is asked", async () => {
  clearCache();
  const fetchImpl = fakeFetch([["https://www.reddit.com/search.json", reddit]]);
  const { sources } = await findIdeas({ props: ["Fairy lights"] }, { fetchImpl, env: { REDDIT_PUBLIC: "1" }, now: () => 0 });
  assert.strictEqual(sources.youtube, "no-key");
  assert.ok(fetchImpl.calls.every((c) => c.url.startsWith("https://www.reddit.com/")));
});

test("a failing source is reported and the other still answers", async () => {
  clearCache();
  const fetchImpl = fakeFetch([
    ["https://www.googleapis.com/youtube/v3/search", youtube],
    ["https://www.reddit.com/search.json", new Error("down")]
  ]);
  const { ideas, sources } = await findIdeas({ props: ["Mason jars"] }, { fetchImpl, env: { YOUTUBE_API_KEY: "k", REDDIT_PUBLIC: "1" }, now: () => 0 });
  assert.strictEqual(sources.reddit, "error");
  assert.deepStrictEqual(ideas.map((i) => i.id), ["yt-abc"]);
});

test("uses Reddit app credentials when set", async () => {
  clearCache();
  const fetchImpl = fakeFetch([
    ["https://www.reddit.com/api/v1/access_token", { access_token: "tok", expires_in: 3600 }],
    ["https://oauth.reddit.com/search", reddit]
  ]);
  await findIdeas({ props: ["Fairy lights"] }, { fetchImpl, env: { REDDIT_CLIENT_ID: "id", REDDIT_CLIENT_SECRET: "s" }, now: () => 0 });
  const search = fetchImpl.calls.find((c) => c.url.startsWith("https://oauth.reddit.com/search"));
  assert.strictEqual(search.init.headers.Authorization, "Bearer tok");
});

test("results are cached per query", async () => {
  clearCache();
  const fetchImpl = fakeFetch([["https://www.reddit.com/search.json", reddit]]);
  const opts = { fetchImpl, env: { REDDIT_PUBLIC: "1" }, now: () => 0 };
  await findIdeas({ props: ["Fairy lights"] }, opts);
  await findIdeas({ props: ["Fairy lights"] }, opts);
  assert.strictEqual(fetchImpl.calls.length, 1);
});

const brave = (url) => {
  const q = new URL(url).searchParams.get("q");
  const results = q.includes("site:pinterest.com") && !q.includes("-site:pinterest.com")
    ? [{ title: "Elf on the Shelf <strong>mason jar</strong> lantern", url: "https://www.pinterest.com/pin/123/",
         description: "Easy elf idea", thumbnail: { src: "https://imgs.search.brave.com/a.jpg" } }]
    : [{ title: "25 Elf on the Shelf ideas with fairy lights", url: "https://craftymom.example.com/elf-ideas",
         description: "Our elf &amp; some <strong>fairy lights</strong>", profile: { name: "Crafty Mom" } },
       { title: "Elf mason jar on Etsy", url: "https://www.etsy.com/listing/1", description: "elf mason jar" }];
  return { web: { results } };
};

test("Brave Search adds Pinterest pins and blog posts", async () => {
  clearCache();
  const fetchImpl = fakeFetch([["https://api.search.brave.com/res/v1/web/search", brave]]);
  const { ideas, sources } = await findIdeas(
    { props: ["Mason jars", "Fairy lights"] },
    { fetchImpl, env: { BRAVE_API_KEY: "b" }, now: () => 0 }
  );
  assert.strictEqual(sources.pinterest, "ok");
  assert.strictEqual(sources.blogs, "ok");
  assert.strictEqual(fetchImpl.calls[0].init.headers["X-Subscription-Token"], "b");
  const pin = ideas.find((i) => i.source === "Pinterest");
  assert.strictEqual(pin.title, "Elf on the Shelf mason jar lantern");
  assert.strictEqual(pin.url, "https://www.pinterest.com/pin/123/");
  const blog = ideas.find((i) => i.source === "Blog");
  assert.strictEqual(blog.author, "Crafty Mom");
  assert.deepStrictEqual(blog.uses, ["Fairy lights"]);
  assert.ok(!ideas.some((i) => i.url.includes("etsy.com")), "shops are not blogs");
});

test("Pinterest and blogs are off without a Brave key", async () => {
  clearCache();
  const fetchImpl = fakeFetch([]);
  const { sources } = await findIdeas({ props: ["Mason jars"] }, { fetchImpl, env: {}, now: () => 0 });
  assert.strictEqual(sources.pinterest, "no-key");
  assert.strictEqual(fetchImpl.calls.length, 0);
});

test("reads a page's preview image", () => {
  assert.strictEqual(metaImage('<meta property="og:image" content="https://i.pinimg.com/a.jpg">', "https://x.com/"), "https://i.pinimg.com/a.jpg");
  assert.strictEqual(metaImage("<meta content='/img/b.png' name='twitter:image'>", "https://blog.example.com/p"), "https://blog.example.com/img/b.png");
  assert.strictEqual(metaImage('<meta property="og:image" content="http://insecure.com/a.jpg">', "https://x.com/"), null);
  assert.strictEqual(metaImage("<p>nothing</p>", "https://x.com/"), null);
});

test("ideas without a thumbnail get the page's preview image", async () => {
  clearCache();
  const fetchImpl = fakeFetch([
    ["https://api.search.brave.com/res/v1/web/search", brave],
    ["https://craftymom.example.com/elf-ideas", '<html><head><meta property="og:image" content="https://craftymom.example.com/elf.jpg"></head></html>'],
    ["https://www.pinterest.com/pin/123/", "<html></html>"]
  ]);
  const { ideas } = await findIdeas({ props: ["Fairy lights"] }, { fetchImpl, env: { BRAVE_API_KEY: "b" }, now: () => 0 });
  assert.strictEqual(ideas.find((i) => i.source === "Blog").thumbnail, "https://craftymom.example.com/elf.jpg");
});

test("finds the preview image near the end of a very large page", () => {
  const html = "<html>" + "x".repeat(1400000) + '<meta content="https://i.pinimg.com/736x/a.jpg" name="og:image" property="og:image"/></html>';
  assert.strictEqual(metaImage(html.slice(0, 3000000), "https://www.pinterest.com/pin/1/"), "https://i.pinimg.com/736x/a.jpg");
});

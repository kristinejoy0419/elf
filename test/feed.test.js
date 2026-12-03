const test = require("node:test");
const assert = require("node:assert");
const { findIdeas, clearCache, propKeys, metaImage, isRoundup, decodeEntities } = require("../server/feed");

function fakeFetch(routes) {
  const calls = [];
  const impl = async (url, init) => {
    calls.push({ url, init });
    for (const [prefix, body] of routes) {
      if (url.startsWith(prefix)) {
        if (body instanceof Error) return { ok: false, status: 503, json: async () => ({}) };
        const value = typeof body === "function" ? body(url, init) : body;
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
         description: "Easy elf idea", thumbnail: { src: "https://imgs.search.brave.com/a.jpg" } },
       { title: "Elf in a jar mason jar", url: "https://www.pinterest.com/ideas/elf-in-a-jar-idea/901005667177/", description: "elf mason jar" }]
    : [{ title: "Elf on the Shelf runs a fairy lights runway", url: "https://craftymom.example.com/elf-runway",
         description: "Our elf &amp; some <strong>fairy lights</strong>", profile: { name: "Crafty Mom" } },
       { title: "Elf mason jar on Etsy", url: "https://www.etsy.com/listing/1", description: "elf mason jar" },
       { title: "20 DIY Elf on the Shelf Ideas - Memphis Mom Collective", url: "https://mom.example.com/x", description: "elf fairy lights" }];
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
  assert.ok(!ideas.some((i) => i.url.includes("/ideas/")), "Pinterest idea boards are left out");
  assert.ok(!ideas.some((i) => i.title.startsWith("20 DIY")), "roundups are left out");
});

test("tells a single setup from a roundup of ideas", () => {
  const roundup = [
    ["20 DIY Elf on the Shelf Ideas - Memphis Mom Collective", "https://a.com/x"],
    ["75+ Clever, Easy Elf on The Shelf Ideas (Mom's Guide) 2025", "https://b.com/y"],
    ["7 Ideas for That Pesky Elf", "https://c.com/"],
    ["Easy Elf on the Shelf Ideas 2026", "https://d.com/"],
    ["Elf on the Shelf zip line", "https://e.com/blogs/home/the-elf-on-the-shelf-ideas"],
    ["Elf in a jar", "https://www.pinterest.com/ideas/elf-in-a-jar-idea/901005667177/"]
  ];
  for (const [t, u] of roundup) assert.ok(isRoundup(t, u), t);
  const single = [
    ["Elf on the Shelf mason jar snow globe", "https://www.youtube.com/watch?v=abc"],
    ["Elf Day 12: marshmallow bath", "https://f.com/elf-marshmallow-bath"],
    ["Elf in a jar", "https://www.pinterest.com/pin/123/"]
  ];
  for (const [t, u] of single) assert.ok(!isRoundup(t, u), t);
});

test("repairs garbled characters and entities in titles", () => {
  assert.strictEqual(decodeEntities("Elf on the Shelf\u00c2\u00ae \u00e2\u0080\u0093 Let&#8217;s &amp; go"), "Elf on the Shelf\u00ae \u2013 Let\u2019s & go");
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
    ["https://craftymom.example.com/elf-runway", '<html><head><meta property="og:image" content="https://craftymom.example.com/elf.jpg"></head></html>'],
    ["https://www.pinterest.com/pin/123/", "<html></html>"]
  ]);
  const { ideas } = await findIdeas({ props: ["Fairy lights"] }, { fetchImpl, env: { BRAVE_API_KEY: "b" }, now: () => 0 });
  assert.strictEqual(ideas.find((i) => i.source === "Blog").thumbnail, "https://craftymom.example.com/elf.jpg");
});

test("finds the preview image near the end of a very large page", () => {
  const html = "<html>" + "x".repeat(1400000) + '<meta content="https://i.pinimg.com/736x/a.jpg" name="og:image" property="og:image"/></html>';
  assert.strictEqual(metaImage(html.slice(0, 3000000), "https://www.pinterest.com/pin/1/"), "https://i.pinimg.com/736x/a.jpg");
});

test("with a Gemini key, AI keeps only results showing one elf setup", async () => {
  clearCache();
  let asked = null;
  const gemini = (url, init) => {
    asked = JSON.parse(init.body).contents[0].parts[0].text;
    const lines = asked.split("\n").filter((l) => /^\d+\. /.test(l));
    const keep = lines.filter((l) => /lantern/.test(l)).map((l) => Number(l.split(".")[0]));
    return { candidates: [{ content: { parts: [{ text: JSON.stringify(keep) }] } }] };
  };
  const fetchImpl = fakeFetch([["https://api.search.brave.com/res/v1/web/search", brave], ["https://generativelanguage.googleapis.com/", gemini]]);
  const { ideas } = await findIdeas({ props: ["Mason jars", "Fairy lights"] }, { fetchImpl, env: { BRAVE_API_KEY: "b", GEMINI_API_KEY: "g" }, now: () => 0 });
  assert.ok(asked && asked.includes("ONE specific scene"));
  assert.ok(ideas.some((i) => i.title.includes("lantern")));
  assert.ok(!ideas.some((i) => i.title.includes("runway")), "AI said no to this one");
});

test("if the AI check fails, results still show", async () => {
  clearCache();
  const fetchImpl = fakeFetch([["https://api.search.brave.com/res/v1/web/search", brave], ["https://generativelanguage.googleapis.com/", () => { throw new Error("down"); }]]);
  const { ideas } = await findIdeas({ props: ["Mason jars", "Fairy lights"] }, { fetchImpl, env: { BRAVE_API_KEY: "b", GEMINI_API_KEY: "g" }, now: () => 0 });
  assert.ok(ideas.some((i) => i.title.includes("runway")));
});

test("printables, templates, coloring pages and kids' crafts are left out", () => {
  for (const t of ["Free Printable Elf on the Shelf Props (2026) | Kids Crafts, DIYs, Parties", "Elf on the Shelf Coloring Book Idea | Kids Activities Blog",
    "Elf On The Shelf Photo Craft For Kids [Free Template]", "Pin on Elf on the shelf"]) assert.ok(isRoundup(t, "https://x.com/a"), t);
});

test("haveAll: an idea needs every item, apart from paper, pens and scissors", () => {
  const { haveAll } = require("../server/feed");
  assert.ok(haveAll(["string", "toy car", "paper"], ["String or yarn", "Toy cars"]));
  assert.ok(!haveAll(["string", "tortilla"], ["String or yarn", "Toy cars"]));
  assert.ok(!haveAll(["toilet paper"], ["Books"]), "toilet paper is a prop, not plain paper");
});

test("haveAll: craft supplies cover googly eyes and pipe cleaners; markers must be listed", () => {
  const { haveAll } = require("../server/feed");
  assert.ok(haveAll(["googly eyes", "pipe cleaners"], ["Craft supplies"]));
  assert.ok(!haveAll(["googly eyes"], ["Books"]));
  assert.ok(!haveAll(["marker"], ["Books"]));
  assert.ok(haveAll(["marker"], ["Markers"]));
});

// Serves the planner and its idea feed: `npm start`, then open http://localhost:8000
const http = require("http");
const fs = require("fs");
const path = require("path");

// Load keys from a .env file next to this one, if there is one. Real environment variables win.
function loadEnv(file) {
  let text;
  try { text = fs.readFileSync(file, "utf8"); } catch (e) { return; }
  for (const line of text.split(/\r?\n/)) {
    const m = line.match(/^\s*([A-Za-z_][A-Za-z0-9_]*)\s*=\s*(.*?)\s*$/);
    if (!m || process.env[m[1]] !== undefined) continue;
    process.env[m[1]] = m[2].replace(/^(["'])(.*)\1$/, "$2");
  }
}
loadEnv(path.join(__dirname, ".env"));

const { findIdeas } = require("./server/feed");

const PORT = Number(process.env.PORT) || 8000;
const STATIC = {
  "/": ["index.html", "text/html; charset=utf-8"],
  "/index.html": ["index.html", "text/html; charset=utf-8"],
  "/styles.css": ["styles.css", "text/css; charset=utf-8"],
  "/app.js": ["app.js", "text/javascript; charset=utf-8"],
  "/ideas.js": ["ideas.js", "text/javascript; charset=utf-8"]
};

function list(param) {
  return (param || "").split("|").map((s) => s.trim()).filter(Boolean).slice(0, 20).map((s) => s.slice(0, 60));
}

function send(res, status, type, body) {
  res.writeHead(status, { "Content-Type": type, "Cache-Control": "no-store" });
  res.end(body);
}

const server = http.createServer(async (req, res) => {
  const url = new URL(req.url, "http://localhost");
  if (req.method === "GET" && url.pathname === "/api/ideas") {
    try {
      const result = await findIdeas({ props: list(url.searchParams.get("props")), tags: list(url.searchParams.get("tags")) });
      return send(res, 200, "application/json", JSON.stringify(result));
    } catch (e) {
      console.error(e);
      return send(res, 500, "application/json", JSON.stringify({ error: "Could not load ideas" }));
    }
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
    if (!process.env.YOUTUBE_API_KEY) console.log("YOUTUBE_API_KEY is not set, so YouTube ideas are off.");
    if (!process.env.REDDIT_CLIENT_ID && process.env.REDDIT_PUBLIC !== "1") console.log("Reddit is off. Add Reddit app keys, or set REDDIT_PUBLIC=1 to try its public search.");
  });
}

module.exports = server;

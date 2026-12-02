# Elf on the Shelf

Turn what's already in your house into Elf on the Shelf setups, then plan your week.

Built from the "Elf on the Shelf" page mock. It's plain HTML, CSS and JavaScript with a small Node server for the web idea feed.

## What it does

1. **What do you have handy?** Add the props and materials you own, pick what your kid loves, and add free-text notes (for example "hates messy crafts", which hides messy ideas).
2. **Ideas for your shelf.** "Generate ideas" shows only setups you can build with your props, ranked by your kid's interests.
3. **Your week.** Schedule ideas onto days, move between weeks, mark a setup done, and add a photo and your kid's reaction. Ideas your kid reacted to boost similar ideas next time.

Everything is saved in your browser (localStorage), so it stays on the device you use.

## Run it

You need Node 18 or newer. There's nothing to install.

```sh
npm start        # then open http://localhost:8000
npm test
```

You can still open `index.html` straight from disk. You'll get the built-in ideas only, since web ideas come from the server.

## Ideas from YouTube and Reddit

"Generate ideas" asks the server for Elf on the Shelf posts that mention your props. It searches once per prop (up to 5), keeps only results that mention the elf and at least one of your props, and caches each search for 6 hours. Web ideas show first, with a thumbnail and a link to the source, and the built-in list follows in the same card.

Copy `.env.example` to `.env` and paste your keys into it. Git ignores `.env`, so your keys stay on your computer. You can also set the keys as environment variables.

| Variable | What it's for |
| --- | --- |
| `YOUTUBE_API_KEY` | A YouTube Data API v3 key from Google Cloud. Set its API restriction to YouTube Data API v3 and its application restriction to None. Without it, YouTube is skipped. Each search uses 100 of the default 10,000 daily quota units. |
| `REDDIT_CLIENT_ID`, `REDDIT_CLIENT_SECRET` | A Reddit "script" app from reddit.com/prefs/apps. Without these, Reddit is off. Reddit limits new apps, so you may need to apply for API access. |
| `REDDIT_PUBLIC` | Set to `1` to try Reddit's public search without keys. Reddit often blocks it. |

The page says which source is off or didn't answer.

## Files

- `index.html` is the page layout.
- `styles.css` holds the look from the mock.
- `ideas.js` is the built-in idea library. Add ideas there.
- `app.js` handles state, matching, and the calendar.
- `server.js` serves the page and `/api/ideas`.
- `server/feed.js` searches YouTube and Reddit and matches results to your props.
- `test/` has the tests.

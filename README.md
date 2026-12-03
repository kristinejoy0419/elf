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

## Sign in with Google

Set `GOOGLE_CLIENT_ID` and visitors can try the whole app before signing in, but nothing they do is saved, and uploading a photo asks them to sign in. When they sign in with Google, what they made while trying it out comes with them. Visitors get 5 AI requests an hour per address. After sign-in, each person's props, calendar, photos and ideas are saved on the app's server in `data/` (ignored by Git), so they follow you between browsers. Without `GOOGLE_CLIENT_ID` there's no login and everything stays in the browser.

To get a client ID: in Google Cloud Console, set up the **OAuth consent screen** (External, and add yourself under Test users), then **Credentials › Create credentials › OAuth client ID › Web application**, with `http://localhost:8000` under Authorized JavaScript origins.

## AI suggestions

"Generate ideas" also sends Google's Gemini your props, your kid's interests, your notes, the setups you've done with your kid's reactions, and your own ideas, and asks for new setups that only use what you have. Set `GEMINI_API_KEY` (free from aistudio.google.com/apikey). The free tier has daily limits, and Google may use free-tier requests to improve its products. `GEMINI_MODEL` picks a different model (default `gemini-flash-latest`).

## Your own ideas and the month recap

- **+ Add idea** on any day lets you type your own setup, the props it uses and the interests it fits. It's saved to your ideas, shows up in suggestions, and is sent to the AI so its ideas match your taste.
- **Upload completed day** saves a picture of your finished setup on any calendar day, with or without a planned idea, and marks the day done.
- **Difficulty** (Any, Easy, Medium, Hard) filters ideas by setup time and is passed to the AI. Web finds and your own ideas have no time, so they fit every level.
- **Fill my calendar** (after Generate ideas) puts one idea on each empty day from today to Christmas Eve, or the next 7 days outside December, best matches first and no repeats. **Undo** takes them back off.
- **Month recap** shows every elf day of a month with its photo and your kid's comment. **Download picture** saves it as one image; **Print or save PDF** prints it.

## Ideas from the web

"Generate ideas" asks the server for Elf on the Shelf videos, pins and blog posts that mention your props. It searches once per prop (up to 5), keeps only results that mention the elf and at least one of your props, and caches each search for 6 hours. Web ideas show first, with a thumbnail and a link to the source, and the built-in list follows in the same card.

Copy `.env.example` to `.env` and paste your keys into it. Git ignores `.env`, so your keys stay on your computer. You can also set the keys as environment variables.

| Variable | What it's for |
| --- | --- |
| `YOUTUBE_API_KEY` | A YouTube Data API v3 key from Google Cloud. Set its API restriction to YouTube Data API v3 and its application restriction to None. Without it, YouTube is skipped. Each search uses 100 of the default 10,000 daily quota units. |
| `BRAVE_API_KEY` | A Brave Search API key from api-dashboard.search.brave.com. It finds Pinterest pins and blog posts. Brave bills per search and gives a monthly free credit, which covers normal use here: each "Generate ideas" makes up to 10 searches, cached for 6 hours. Without it, Pinterest and blogs are skipped. |
| `REDDIT_CLIENT_ID`, `REDDIT_CLIENT_SECRET` | A Reddit "script" app from reddit.com/prefs/apps. Without these, Reddit is off. Reddit stopped taking new API requests in October 2026, so this is only for existing Reddit apps. |
| `REDDIT_PUBLIC` | Set to `1` to try Reddit's public search without keys. Reddit often blocks it. |

The page says which source is off or didn't answer.

## Put it online (Render + Supabase, free plans)

Render runs the app, and Supabase stores accounts, calendars and photos. Render's free plan wipes its disk whenever the app restarts or sleeps, which is why saved data goes to Supabase. On the free plan the app sleeps after 15 minutes without visitors, and the next visitor waits about a minute while it wakes up.

1. **Supabase.** Create a free project at supabase.com. Open **SQL Editor**, paste in [`deploy/supabase.sql`](deploy/supabase.sql), and click **Run**. Then go to **Project Settings**:
   - copy the **Project URL** (it looks like `https://abcd.supabase.co`), and
   - under **API Keys**, copy the **secret** key (older projects call it `service_role`). Keep this one private. It goes only into Render, never in the code or chat.
2. **Render.** Sign in to render.com with GitHub. Click **New › Blueprint**, pick this repo, and Render reads [`render.yaml`](render.yaml). It asks for each key: paste `GOOGLE_CLIENT_ID`, `SUPABASE_URL`, `SUPABASE_SECRET_KEY`, `GEMINI_API_KEY`, `YOUTUBE_API_KEY` and `BRAVE_API_KEY`. `SESSION_SECRET` is made for you. Click **Apply**. (Missed a key? Open the service's **Environment** page and add it, or add a **Secret File** named `.env` with the contents of your `.env`. Then save and redeploy.)
3. **Google sign-in.** When Render shows your address (like `https://elf-on-the-shelf.onrender.com`), open your OAuth client in Google Cloud, add that address under **Authorized JavaScript origins**, and save. If the client's Audience is still "Testing", only the people listed as test users can sign in; publish the app there to let anyone sign in.
4. Open the address. The Render log should say "Planners are saved in Supabase." You can also open `/api/config` on your address to see which features are on (it never shows key values).

Photos are shrunk to about 50 KB each, and each person can keep up to 120 photos (about 6 MB), so the free Supabase database (500 MB) holds many families.

Every push to `main` redeploys the app.

## Files

- `index.html` is the page layout.
- `styles.css` holds the look from the mock.
- `ideas.js` is the built-in idea library. Add ideas there.
- `app.js` handles state, matching, and the calendar.
- `server.js` serves the page and `/api/ideas`.
- `server/feed.js` searches YouTube and Reddit and matches results to your props.
- `test/` has the tests.

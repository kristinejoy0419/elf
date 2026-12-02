# Elf on the Shelf

Turn what's already in your house into Elf on the Shelf setups, then plan your week.

Built from the "Alpha on the Shelf" page mock. It's a static site with no build step and no backend.

## What it does

1. **What do you have handy?** Add the props and materials you own, pick what your kid loves, and add free-text notes (for example "hates messy crafts", which hides messy ideas).
2. **Ideas for your shelf.** "Generate ideas" shows only setups you can build with your props, ranked by your kid's interests.
3. **Your week.** Schedule ideas onto days, move between weeks, mark a setup done, and add a photo and your kid's reaction. Ideas your kid reacted to boost similar ideas next time.

Everything is saved in your browser (localStorage), so it stays on the device you use.

## Run it

Open `index.html` in a browser, or serve the folder:

```sh
python3 -m http.server 8000
```

## Files

- `index.html` is the page layout.
- `styles.css` holds the look from the mock.
- `ideas.js` is the built-in idea library. Add ideas there.
- `app.js` handles state, matching, and the calendar.

## Not built yet

The mock shows ideas pulled "from across the web" (YouTube and Reddit) with source screenshots. This version uses a built-in idea library instead, since pulling from the web needs a small backend.

(function () {
  "use strict";

  const IDEAS = window.ELF_IDEAS;
  const byId = Object.fromEntries(IDEAS.map((i) => [i.id, i]));
  // Built-in ideas taken out as repeats of another one: days already planned with them show the one kept.
  for (const [gone, kept] of Object.entries({ "ice-fishing": "goldfish-fishing" })) if (!byId[gone] && byId[kept]) byId[gone] = byId[kept];
  const KEY = "elf-on-the-shelf-v1";
  const DAY_NAMES = ["Mon", "Tue", "Wed", "Thu", "Fri", "Sat", "Sun"];

  const defaults = {
    props: ["Toilet paper", "Tape", "String or yarn", "Paper & crayons", "Books", "Stuffed animals"],
    tags: ["Silly", "Baking", "LEGO", "Cars", "Drawing", "Superheroes", "Animals", "Hiding"],
    picked: [],
    note: "",
    generated: false,
    weekOffset: 0,
    schedule: {}, // "YYYY-MM-DD" -> [{ id, done, comment, photo }]
    saved: {}, // web ideas that were scheduled, by id, so the calendar can show them later
    custom: [], // setups you came up with yourself (+ Add idea › Your own idea)
    ai: [], // the latest AI suggestions, kept so you can schedule them later
    seen: [], // ideas already shown at the top of the list, so the next Generate puts new ones first
    shownAI: [], // titles of AI ideas already suggested, so AI comes up with different ones
    round: 0, // how many times Generate was pressed; varies the web searches
    inspo: [], // saved screenshots: { id, note, at }; the pictures live on the server
    hidden: [], // ideas you deleted with the X, so they never come back
    removed: [], // "day|idea" pairs you took off the calendar, so combining with another device's copy doesn't bring them back
    hiddenTitles: [], // their titles too, so the same idea from another place or a new AI answer stays gone
  };

  // Where your data lives: this browser, or your account on the app's server once you sign in.
  let mode = "browser";
  let account = null;
  let state = load();
  state.weekOffset = 0;
  // Web ideas from the server's YouTube/Reddit feed. Not saved; reloaded on "Generate ideas".
  let feed = { status: "idle", ideas: [], sources: null };
  // A day can hold just a photo, with no idea picked first.
  const PHOTO_ONLY = { id: "elf-day", title: "Elf day", needs: [], tags: [], steps: [] };
  // The elf can take a day off: the day shows a vacation card instead of a setup.
  const VACATION = { id: "elf-vacation", title: "Elf's on vacation", needs: [], tags: [], steps: [] };
  const isVacation = (it) => it && it.id === VACATION.id;
  const getIdea = (id) => (id === PHOTO_ONLY.id ? PHOTO_ONLY : null) || (id === VACATION.id ? VACATION : null) || byId[id] || state.saved[id] || state.custom.find((i) => i.id === id) ||
    state.ai.find((i) => i.id === id) || feed.ideas.find((i) => i.id === id);

  function withDefaults(s) {
    return Object.assign(JSON.parse(JSON.stringify(defaults)), s || {});
  }
  function load() {
    try {
      const raw = localStorage.getItem(KEY);
      if (raw) return withDefaults(JSON.parse(raw));
    } catch (e) { /* storage unavailable */ }
    return withDefaults();
  }
  let saveTimer = null;
  let dirty = false; // changes here that the server doesn't have yet
  let edits = 0;
  function save() {
    if (mode === "preview") return; // trying it out before signing in: nothing is kept
    if (mode === "account") {
      dirty = true; edits++;
      // Save to your account a moment after the last change, so typing doesn't send a request per key.
      clearTimeout(saveTimer);
      saveTimer = setTimeout(saveToAccount, 600);
      return;
    }
    try { localStorage.setItem(KEY, JSON.stringify(state)); }
    catch (e) { console.warn("Could not save (storage full or blocked).", e); }
  }
  // Two devices (or an old tab) can both have the planner open. Each save says which version it
  // started from; if the server has a newer one, the two are combined so nothing is lost
  // (a photo or comment added on either device is kept), then saved again.
  function unionBy(a, b, key) {
    const out = (b || []).slice();
    for (const x of a || []) { const i = out.findIndex((y) => key(y) === key(x)); if (i < 0) out.push(x); else out[i] = x; }
    return out;
  }
  function mergeStates(local, server) {
    const out = Object.assign({}, server, local, { rev: server.rev });
    // Something taken off a day on one side stays off, unless that side still has it planned.
    const goneHere = new Set(local.removed || []), goneThere = new Set(server.removed || []);
    const schedule = JSON.parse(JSON.stringify(server.schedule || {}));
    for (const day of Object.keys(schedule)) {
      schedule[day] = schedule[day].filter((x) => !goneHere.has(day + "|" + x.id) || ((local.schedule || {})[day] || []).some((y) => y.id === x.id));
      if (!schedule[day].length) delete schedule[day];
    }
    for (const [day, items] of Object.entries(local.schedule || {})) {
      const list = schedule[day] = schedule[day] || [];
      for (const it of items) {
        const same = list.find((x) => x.id === it.id);
        if (!same && goneThere.has(day + "|" + it.id) && !goneHere.has(day + "|" + it.id)) continue; // removed on the other device
        if (!same) { list.push(it); continue; }
        same.photo = it.photo || same.photo || null;
        same.comment = it.comment || same.comment || "";
        same.done = !!(it.done || same.done);
      }
    }
    for (const day of Object.keys(schedule)) if (!schedule[day].length) delete schedule[day];
    out.schedule = schedule;
    out.custom = unionBy(local.custom, server.custom, (x) => x.id);
    out.inspo = unionBy(local.inspo, server.inspo, (x) => x.id);
    for (const k of ["hidden", "hiddenTitles", "seen", "shownAI", "removed"]) out[k] = [...new Set([...(server[k] || []), ...(local[k] || [])])];
    out.saved = Object.assign({}, server.saved, local.saved);
    return withDefaults(out);
  }
  // Take the server's newer copy: as is when nothing here is unsaved, combined otherwise.
  function adoptServer(serverState) {
    state = dirty ? mergeStates(state, serverState) : withDefaults(serverState);
    state.weekOffset = 0;
    renderAll();
  }
  let saving = false;
  async function saveToAccount() {
    if (saving) { clearTimeout(saveTimer); saveTimer = setTimeout(saveToAccount, 400); return; }
    saving = true;
    try {
      const sentEdits = edits;
      const res = await fetch("/api/state", { method: "PUT", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ state }) });
      if (res.status === 409) {
        const data = await res.json().catch(() => ({}));
        if (data.state) { adoptServer(data.state); dirty = true; clearTimeout(saveTimer); saveTimer = setTimeout(saveToAccount, 50); }
        return;
      }
      if (res.status === 401) return showSignIn("You were signed out. Sign in again to keep saving.");
      if (res.status === 413) {
        const why = ((await res.json().catch(() => ({}))).error) || "";
        return setSaveNote(why === "too-many-photos"
          ? "Not saved: you've reached the photo limit. Remove a few old photos to save new ones."
          : "Not saved: that photo is too large. Try a different one.");
      }
      if (!res.ok) throw new Error(((await res.json().catch(() => ({}))).reason) || "status " + res.status);
      const data = await res.json().catch(() => ({}));
      if (data.rev) state.rev = data.rev;
      if (edits === sentEdits) dirty = false;
      setSaveNote("");
    } catch (e) {
      setSaveNote("Couldn't save just now (" + e.message + "). We'll try again on your next change.");
    } finally {
      saving = false;
    }
  }
  // Coming back to this tab: pick up anything saved on another device in the meantime.
  document.addEventListener("visibilitychange", async () => {
    if (document.visibilityState !== "visible" || mode !== "account") return;
    try {
      const data = await (await fetch("/api/state")).json();
      if (data.state && (data.state.rev || 0) > (state.rev || 0)) adoptServer(data.state);
    } catch (e) { /* offline: keep what's here */ }
  });
  function setSaveNote(text) {
    const n = document.getElementById("save-note");
    if (n) n.textContent = text;
  }

  // ---------- helpers ----------
  const $ = (sel) => document.querySelector(sel);
  function el(tag, attrs, ...kids) {
    const n = document.createElement(tag);
    for (const [k, v] of Object.entries(attrs || {})) {
      if (k === "class") n.className = v;
      else if (k.startsWith("on")) n.addEventListener(k.slice(2), v);
      else if (v !== false && v != null) n.setAttribute(k, v === true ? "" : v);
    }
    for (const k of kids.flat()) if (k != null) n.append(k);
    return n;
  }
  const norm = (s) => s.toLowerCase().trim().replace(/s$/, "").replace(/e$/, "");
  // Paper, a pen and scissors are in every home, so ideas can use them without you listing them.
  const BASICS = ["paper", "pen", "pencil", "scissors", "note", "sign"];
  // "Craft supplies" covers the usual craft-drawer things.
  const CRAFT = ["googly eye", "pipe cleaner", "pom pom", "popsicle stick", "paint", "glitter", "glue", "felt", "ribbon", "construction paper", "craft stick", "stickers"];
  function hasProp(need) {
    const n = norm(need);
    if (BASICS.some((b) => norm(b) === n)) return true; // exact, so "toilet paper" still counts as a prop
    if (state.props.some((p) => /craft/i.test(p)) && CRAFT.some((c) => n.includes(norm(c)))) return true;
    return state.props.some((p) => {
      const q = norm(p);
      return q.includes(n) || n.includes(q);
    });
  }
  function iso(d) {
    return d.getFullYear() + "-" + String(d.getMonth() + 1).padStart(2, "0") + "-" + String(d.getDate()).padStart(2, "0");
  }
  function weekStart() {
    const d = new Date();
    d.setHours(0, 0, 0, 0);
    d.setDate(d.getDate() - ((d.getDay() + 6) % 7) + state.weekOffset * 7);
    return d;
  }
  // The calendar is the 25 days of December up to Christmas.
  function adventDays() {
    const year = new Date().getFullYear();
    return Array.from({ length: 25 }, (_, i) => {
      const d = new Date(year, 11, i + 1);
      return { name: DAY_NAMES[(d.getDay() + 6) % 7], date: d, key: iso(d) };
    });
  }
  function weekDays() {
    const s = weekStart();
    return DAY_NAMES.map((name, i) => {
      const d = new Date(s);
      d.setDate(s.getDate() + i);
      return { name, date: d, key: iso(d) };
    });
  }

  // ---------- scoring ----------
  function interestWords() {
    const words = state.picked.map((t) => t.toLowerCase());
    const note = state.note.toLowerCase();
    for (const idea of IDEAS) for (const t of idea.tags) if (note.includes(t)) words.push(t);
    return words;
  }
  function dislikes() {
    const note = state.note.toLowerCase();
    const out = [];
    if (/(hate|no|not|avoid)\w*\s+(\w+\s+)?mess/.test(note)) out.push("messy");
    return out;
  }
  // Ideas your kid enjoyed (done with a comment) boost ideas sharing their tags.
  function likedTags() {
    const counts = {};
    for (const items of Object.values(state.schedule)) {
      for (const it of items) {
        const idea = getIdea(it.id);
        if (it.done && it.comment && idea) for (const t of idea.tags || []) counts[t] = (counts[t] || 0) + 1;
      }
    }
    return counts;
  }
  function rankedIdeas() {
    const interests = interestWords();
    const avoid = dislikes();
    const liked = likedTags();
    return IDEAS.concat(state.custom).map((idea) => {
      const have = idea.needs.filter(hasProp);
      const missing = idea.needs.filter((n) => !hasProp(n));
      let score = have.length * 2 - missing.length * 3; // with any materials on, ones you can make tonight still come first
      if (idea.mine) score += 2 + (idea.rating || 0); // your own setups, more so the ones your kid loved
      for (const t of idea.tags) {
        if (interests.some((w) => w.includes(t) || t.includes(w))) score += 3;
        if (avoid.includes(t)) score -= 10;
        score += liked[t] || 0;
      }
      return { idea, have, missing, score };
    })
      // A screenshot you saved already has its own tile at the front, so it isn't listed twice.
      .filter((r) => !r.idea.inspo && !isHidden(r.idea) && (r.missing.length === 0 || r.idea.mine || state.anyMaterials) && !r.idea.tags.some((t) => avoid.includes(t)))
      .sort((a, b) => b.score - a.score);
  }

  // ---------- render ----------
  function renderLights() {
    const colors = ["#f5c04e", "#e0524f", "#8fd3ad", "#d98ea0", "#d9b98a"];
    const svg = $("#lights");
    const ns = "http://www.w3.org/2000/svg";
    const path = document.createElementNS(ns, "path");
    path.setAttribute("d", "M0 14 Q150 46 300 14 Q450 46 600 14 Q750 46 900 14 Q1050 46 1200 14");
    path.setAttribute("fill", "none");
    path.setAttribute("stroke", "#3d6e59");
    path.setAttribute("stroke-width", "1.5");
    svg.append(path);
    const ys = [19.8, 27.5, 30, 27.5, 19.8];
    for (let i = 0; i < 20; i++) {
      for (const [r, op] of [[12, 0.25], [6, 1]]) {
        const c = document.createElementNS(ns, "circle");
        c.setAttribute("cx", 30 + i * 60);
        c.setAttribute("cy", ys[i % 5]);
        c.setAttribute("r", r);
        c.setAttribute("fill", colors[(i * 3 + Math.floor(i / 5)) % 5]);
        c.setAttribute("opacity", op);
        svg.append(c);
      }
    }
  }

  // Common household materials are tap-to-toggle chips. Anything else you add shows after them with an ×.
  const COMMON = window.ELF_COMMON_PROPS || [];
  const isCommon = (p) => COMMON.some((c) => c.toLowerCase() === p.toLowerCase());
  function renderProps() {
    const any = $("#any-materials");
    if (any) any.checked = !!state.anyMaterials;
    const box = $("#props");
    const has = (c) => state.props.some((p) => p.toLowerCase() === c.toLowerCase());
    box.replaceChildren(
      ...COMMON.map((c) => el("button", { class: "chip", type: "button", "aria-pressed": has(c) ? "true" : "false",
        onclick: () => {
          state.props = has(c) ? state.props.filter((p) => p.toLowerCase() !== c.toLowerCase()) : state.props.concat(c);
          save(); renderAll();
        } }, c)),
      ...state.props.map((p, i) => isCommon(p) ? null : el("button", { class: "chip", type: "button", "aria-pressed": "true", "aria-label": "Remove " + p,
        onclick: () => { state.props.splice(i, 1); save(); renderAll(); } },
        p, el("span", { class: "x", "aria-hidden": "true" }, "×"))).filter(Boolean));
  }

  function renderTags() {
    $("#tags").replaceChildren(...state.tags.map((t) => {
      const on = state.picked.includes(t);
      return el("button", { class: "chip", type: "button", "aria-pressed": on ? "true" : "false",
        onclick: () => {
          state.picked = on ? state.picked.filter((x) => x !== t) : state.picked.concat(t);
          save(); renderTags(); if (state.generated) renderIdeas();
        } }, t);
    }));
  }

  async function loadFeed() {
    feed = { status: "loading", ideas: [], sources: null };
    renderIdeas();
    const q = new URLSearchParams({ props: state.props.join("|"), tags: state.picked.join("|"), round: String(state.round || 0) });
    try {
      const res = await fetch("/api/ideas?" + q);
      if (!res.ok) throw new Error("status " + res.status);
      const data = await res.json();
      feed = { status: "ok", ideas: data.ideas || [], sources: data.sources || {} };
    } catch (e) {
      feed = { status: "offline", ideas: [], sources: null };
    }
    renderIdeas();
  }

  // ---------- Fill my calendar ----------
  // Puts one idea on each empty day from today to Christmas Eve (or the next 7 days outside December),
  // best matches first, without repeating anything already on the calendar.
  let lastFill = null;
  function fillCalendar() {
    const today = new Date(); today.setHours(0, 0, 0, 0);
    const end = today.getMonth() === 11 && today.getDate() <= 24
      ? new Date(today.getFullYear(), 11, 24)
      : new Date(today.getFullYear(), today.getMonth(), today.getDate() + 6);
    const used = new Set(Object.values(state.schedule).flat().map((it) => it.id));
    const pool = rankedAI().concat(rankedIdeas(), rankedWeb())
      .map((r) => r.idea).filter((i) => !used.has(i.id));
    const filled = [];
    for (let d = new Date(today); d <= end && pool.length; d.setDate(d.getDate() + 1)) {
      const key = iso(d);
      if ((state.schedule[key] || []).length) continue;
      const idea = pool.shift();
      if (idea.url) state.saved[idea.id] = idea;
      state.schedule[key] = [{ id: idea.id, done: false, comment: "", photo: null }];
      filled.push(key);
    }
    lastFill = filled;
    let emptyLeft = 0;
    for (let d = new Date(today); d <= end; d.setDate(d.getDate() + 1)) if (!(state.schedule[iso(d)] || []).length) emptyLeft++;
    save(); renderWeek(); renderIdeas();
    const msg = filled.length
      ? "Filled " + filled.length + " day" + (filled.length === 1 ? "" : "s") + " up to " + end.toLocaleDateString(undefined, { month: "short", day: "numeric" }) + "." +
        (emptyLeft ? " Ran out of ideas with " + emptyLeft + " day" + (emptyLeft === 1 ? "" : "s") + " still open. Press Generate ideas for more, then fill again." : "")
      : "Every day is already planned, or there are no more ideas that fit. Press Generate ideas again for more.";
    $("#fill-note").replaceChildren(msg, filled.length ? el("button", { class: "linkish light", type: "button", onclick: undoFill }, "Undo") : "");
    if (filled.length) $("#calendar").scrollIntoView({ behavior: "smooth" });
  }
  function undoFill() {
    for (const key of lastFill || []) delete state.schedule[key];
    lastFill = null;
    $("#fill-note").textContent = "Undone.";
    save(); renderWeek(); renderIdeas();
  }

  // ---------- AI suggestions (Gemini, through the app's server) ----------
  let aiReason = ""; // Google's reason when AI fails, shown so the problem can be fixed
  let aiStatus = "idle"; // idle | loading | error | no-key | busy | offline
  function profileForAI() {
    const history = [];
    for (const [day, items] of Object.entries(state.schedule).sort()) {
      for (const it of items) {
        const idea = getIdea(it.id);
        if (idea) history.push({ day, title: idea.title, done: it.done, comment: it.comment || "" });
      }
    }
    return {
      props: state.props, interests: state.picked, note: state.note, history,
      custom: state.custom.map((c) => ({ title: c.title, needs: c.needs })),
      shown: (state.shownAI || []).concat(state.ai.map((i) => i.title), state.hiddenTitles || [])
    };
  }
  async function askAI() {
    aiStatus = "loading";
    state.generated = true;
    renderIdeas();
    try {
      const res = await fetch("/api/suggest", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(profileForAI()) });
      if (res.status === 401) return showSignIn("Sign in to get AI ideas.");
      const data = await res.json().catch(() => ({}));
      if (!res.ok) throw Object.assign(new Error(), { code: data.error || "error", reason: data.reason || "" });
      // Keep ideas already on the calendar, swap in the fresh batch.
      const used = new Set(Object.values(state.schedule).flat().map((it) => it.id));
      state.ai = state.ai.filter((i) => used.has(i.id)).concat(data.ideas || []);
      state.shownAI = (state.shownAI || []).concat((data.ideas || []).map((i) => i.title)).slice(-60);
      aiStatus = "idle";
      save();
    } catch (e) {
      aiStatus = e.code || (location.protocol === "file:" ? "offline" : "error");
      aiReason = e.reason || "";
    }
    renderIdeas();
    document.body.classList.remove("calendar-only");
    $("#ideas").scrollIntoView({ behavior: "smooth" });
  }
  function aiNote() {
    return {
      loading: "Asking AI for ideas…",
      "no-key": "AI ideas are off until a Gemini key is set",
      busy: "AI is busy (free-tier limit). Try again in a minute",
      timeout: "AI took too long to answer. Try again",
      "guest-limit": "Sign in to get more AI ideas",
      error: "AI didn't answer" + (aiReason ? " (Google said: " + aiReason + ")" : ". Try again"),
      offline: "AI ideas need the app's server (npm start)"
    }[aiStatus] || "";
  }
  function rankedAI() {
    const avoid = dislikes();
    const used = new Set(Object.values(state.schedule).flat().map((it) => it.id));
    return state.ai.filter((i) => !used.has(i.id) && !isHidden(i) && !i.tags.some((t) => avoid.includes(t)) && (state.anyMaterials || i.needs.every(hasProp))).map((idea) => ({ idea }));
  }
  function renderAIIdea(idea) {
    return el("article", { class: "idea ai", "data-id": idea.id }, hideIdea(idea),
      el("h3", {}, idea.title),
      el("div", { class: "chips" },
        el("span", { class: "tag ai-tag" }, "AI idea"),
        idea.needs.length ? el("span", { class: "tag" }, "Uses: " + idea.needs.join(", ")) : null,
        ...idea.tags.map((t) => el("span", { class: "tag" }, t))),
      idea.why ? el("p", { class: "why" }, idea.why) : null,
      el("ol", { class: "steps" }, ...idea.steps.map((s) => el("li", {}, s))),
      el("div", { class: "muted" }, "About " + idea.minutes + " minutes"),
      el("div", { class: "actions" },
        el("button", { class: "btn sm", type: "button", onclick: () => pickDay(idea) }, "Schedule")));
  }

  function rankedWeb() {
    const avoid = dislikes();
    const liked = likedTags();
    const interests = interestWords();
    return feed.ideas
      .filter((i) => !isHidden(i) && !avoid.some((a) => i.title.toLowerCase().includes(a)) && (state.anyMaterials || (i.needs || []).every(hasProp)))
      .map((idea) => {
        let score = idea.uses.length * 2;
        for (const t of idea.tags) { if (interests.includes(t)) score += 3; score += liked[t] || 0; }
        return { idea, score };
      })
      .sort((a, b) => b.score - a.score);
  }

  function feedNote() {
    if (feed.status === "loading") return "Looking on YouTube, Pinterest and blogs…";
    if (feed.status === "offline") return "Web ideas need the app's server (npm start). Showing the built-in list.";
    if (feed.status !== "ok") return "";
    const off = [];
    if (feed.sources.youtube === "no-key") off.push("YouTube is off until a YouTube API key is set");
    if (feed.sources.youtube === "error") off.push("YouTube didn't answer");
    if (feed.sources.pinterest === "no-key") off.push("Pinterest and blogs are off until a Brave Search key is set");
    if (feed.sources.pinterest === "error") off.push("Pinterest search didn't answer");
    if (feed.sources.blogs === "error") off.push("Blog search didn't answer");
    if (feed.sources.reddit === "error") off.push("Reddit didn't answer");
    return off.join(" · ");
  }

  // The X in an idea card's upper right. Deleted ideas stay gone for you; Undo brings back the last one.
  let lastHidden = null;
  function deleteX(onclick, label) {
    return el("button", { class: "card-x", type: "button", "aria-label": label || "Delete this idea", title: label || "Delete this idea", onclick }, "×");
  }
  function hideIdea(idea) {
    return deleteX(() => {
      if (!state.hidden.includes(idea.id)) state.hidden.push(idea.id);
      const t = idea.title.trim().toLowerCase();
      if (t && !state.hiddenTitles.includes(t)) state.hiddenTitles.push(t);
      lastHidden = idea;
      save(); renderIdeas();
    });
  }
  function undoHide() {
    state.hidden = state.hidden.filter((id) => id !== lastHidden.id);
    state.hiddenTitles = state.hiddenTitles.filter((t) => t !== lastHidden.title.trim().toLowerCase());
    lastHidden = null;
    save(); renderIdeas();
  }
  const isHidden = (idea) => (state.hidden || []).includes(idea.id) || (state.hiddenTitles || []).includes(String(idea.title || "").trim().toLowerCase());

  function renderWebIdea(idea) {
    return el("article", { class: "idea", "data-id": idea.id }, hideIdea(idea),
      idea.thumbnail
        ? el("img", { class: "shot", src: idea.thumbnail, alt: "", loading: "lazy", referrerpolicy: "no-referrer",
            onerror: (e) => e.target.replaceWith(el("div", { class: "shot" }, idea.source + " post")) })
        : el("div", { class: "shot" }, idea.source + " post"),
      el("h3", {}, idea.title),
      el("div", { class: "chips" },
        el("span", { class: "tag" }, idea.source),
        el("span", { class: "tag" }, "Uses: " + idea.uses.join(", ")),
        ...idea.tags.map((t) => el("span", { class: "tag" }, t))),
      idea.steps && idea.steps.length ? el("ol", { class: "steps" }, ...idea.steps.map((s) => el("li", {}, s))) : null,
      el("div", { class: "muted" }, "Uses " + idea.uses.length + " of your items · " + idea.author),
      el("div", { class: "actions" },
        el("button", { class: "btn sm", type: "button", onclick: () => pickDay(idea) }, "Schedule"),
        el("a", Object.assign({ class: "ghost", href: idea.url, target: "_blank", rel: "noopener noreferrer" }, inApp(idea)), idea.source === "Another mom" ? "Photo" : "Source")));
  }

  function renderIdeas() {
    const list = $("#idea-list");
    if (!state.generated) {
      $("#ideas-meta").textContent = "";
      list.replaceChildren(...inspoTiles(), el("div", { class: "empty" }, "Press “Generate ideas” to see setups you can build with your props."));
      return;
    }
    const ranked = rankedIdeas();
    // Web results are filler: with 8 or more built-in ideas you can make, only shared inspo comes from the feed.
    const web = rankedWeb().filter((r) => ranked.length < 8 || r.idea.source === "Another mom");
    const ai = rankedAI();
    const n = state.props.length;
    const counts = [];
    if (ai.length) counts.push(ai.length + " from AI");
    if (web.length) counts.push(web.length + " from the web");
    if (ranked.length) counts.push(ranked.length + " from the built-in list");
    $("#ideas-meta").textContent = [
      (counts.join(" + ") || "No ideas") + " matched to your " + n + " item" + (n === 1 ? "" : "s"),
      feedNote(), aiNote()
    ].filter(Boolean).join(" · ");
    if (lastHidden) $("#ideas-meta").append(" · Idea deleted. ", el("button", { class: "linkish", type: "button", onclick: undoHide }, "Undo"));
    if (!ranked.length && !web.length && !ai.length) {
      list.replaceChildren(...inspoTiles(), el("div", { class: "empty" }, feed.status === "loading" ? "Looking on YouTube, Pinterest and blogs…" :
        "Nothing buildable yet. Try adding common props like books, string, or stuffed animals."));
      return;
    }
    // Inspo other moms shared comes first, then ideas with a picture, then ideas without one, then Pinterest.
    // Each group is mixed on its own so neighbors still vary.
    const all = [
      ...ai.map((r, i) => ({ kind: "ai", r, main: mainProp(r.idea.needs), source: "AI", score: 30 - i })),
      ...web.map((r, i) => ({ kind: "web", r, main: mainProp(r.idea.uses), source: r.idea.source, score: 20 + r.score - i * 0.5 })),
      ...ranked.map((r, i) => ({ kind: "built", r, main: mainProp(r.have), source: "Built-in", score: 15 + r.score - i * 0.5 }))
    ];
    // Pinterest results are often off, so they go last.
    const group = (x) => x.r.idea.source === "Another mom" ? 0 : x.r.idea.source === "Pinterest" ? 3 : (x.r.idea.image || x.r.idea.thumbnail) ? 1 : 2;
    const order = withoutRepeats([0, 1, 2, 3].flatMap((g) => mixIdeas(all.filter((x) => group(x) === g))));
    lastShown = order.slice(0, 12).map((x) => x.r.idea.id);
    const more = el("article", { class: "idea more-tile" },
      el("h3", {}, "Want more?"),
      el("p", { class: "muted" }, "Get a fresh batch of ideas for your props."),
      el("button", { class: "btn sm", type: "button", onclick: () => { $("#generate").click(); $(".ideas-card").scrollTo({ left: 0, behavior: "smooth" }); } }, "Generate more"));
    list.replaceChildren(...inspoTiles(), ...order.map((x) => x.kind === "ai" ? renderAIIdea(x.r.idea) : x.kind === "web" ? renderWebIdea(x.r.idea) : renderBuiltIn(x.r)), more);
  }

  // ---------- duplicates ----------
  // Two ideas are the same setup when they share a picture, or most of the words in their titles
  // (leaving out little words and "elf").
  const STOP = new Set("a an the and or of on in into to for with from at by up his her its your my our their elf elfs elves elfie buddy".split(" "));
  function titleWords(t) {
    return new Set(String(t || "").toLowerCase().replace(/[-'’]/g, "").replace(/[^a-z0-9 ]+/g, " ").split(/\s+/)
      .filter((w) => w && !STOP.has(w)).map((w) => w.replace(/(ies)$/, "y").replace(/s$/, "")));
  }
  function sameIdea(a, b) {
    const pa = a.image || a.thumbnail, pb = b.image || b.thumbnail;
    if (pa && pa === pb) return true;
    const wa = titleWords(a.title), wb = titleWords(b.title);
    if (!wa.size || !wb.size) return false;
    const both = [...wa].filter((w) => wb.has(w)).length;
    if (both === wa.size && both === wb.size) return true;
    return Math.min(wa.size, wb.size) >= 2 && both / new Set([...wa, ...wb]).size >= 0.6;
  }
  // The same idea planned on more than one day: keep the first, take the later ones off.
  // A day with a photo, a comment or marked done always stays.
  function removeDuplicates() {
    const note = $("#dedupe-note");
    const before = { schedule: JSON.parse(JSON.stringify(state.schedule)), removed: (state.removed || []).slice() };
    const kept = [];
    let n = 0;
    for (const key of Object.keys(state.schedule).sort()) {
      const list = state.schedule[key];
      for (let i = 0; i < list.length; i++) {
        const it = list[i], idea = getIdea(it.id);
        const dup = idea && !isVacation(it) && kept.some((k) => k.id === idea.id || sameIdea(k, idea));
        if (dup && !it.photo && !it.done && !it.comment) {
          list.splice(i--, 1); n++;
          if (!list.some((x) => x.id === it.id)) state.removed = [...new Set([...(state.removed || []), key + "|" + it.id])].slice(-500);
        } else if (idea) kept.push(idea);
      }
      if (!list.length) delete state.schedule[key];
    }
    if (!n) { note.textContent = "No duplicates on your calendar."; return; }
    save(); renderWeek(); if (state.generated) renderIdeas();
    note.replaceChildren("Removed " + n + " duplicate" + (n === 1 ? "" : "s") + ". ",
      el("button", { class: "linkish", type: "button", onclick: () => {
        state.schedule = before.schedule; state.removed = before.removed;
        note.textContent = ""; save(); renderWeek(); if (state.generated) renderIdeas();
      } }, "Undo"));
  }
  // Ideas in the row never repeat: a look-alike of one already shown is left out.
  function withoutRepeats(list) {
    const kept = [];
    return list.filter((x) => { const dup = kept.some((k) => sameIdea(k, x.r.idea)); if (!dup) kept.push(x.r.idea); return !dup; });
  }

  // Mix the list so neighbors use different props and come from different places, put ideas
  // you were already shown behind new ones, and shuffle a little so each Generate looks fresh.
  let lastShown = [];
  function mainProp(items) { return ((items || [])[0] || "").toLowerCase(); }
  function seeded(n) { const x = Math.sin(n * 9301 + 49297) * 233280; return x - Math.floor(x); }
  function mixIdeas(items) {
    const seen = new Set(state.seen || []);
    const round = state.round || 0;
    const pool = items.map((x, i) => Object.assign(x, {
      rank: x.score + seeded(round * 1000 + i) * 12 - (seen.has(x.r.idea.id) ? 100 : 0)
    })).sort((a, b) => b.rank - a.rank);
    const out = [];
    while (pool.length) {
      const recent = out.slice(-2);
      const differs = (x) => !recent.some((y) => (x.main && y.main === x.main)) && (!recent.length || recent[recent.length - 1].source !== x.source);
      const loose = (x) => !recent.some((y) => (x.main && y.main === x.main));
      let i = pool.findIndex(differs);
      if (i < 0) i = pool.findIndex(loose);
      if (i < 0) i = 0;
      out.push(pool.splice(i, 1)[0]);
    }
    return out;
  }

  function renderBuiltIn({ idea, have, missing }) {
    return el("article", { class: "idea", "data-id": idea.id }, hideIdea(idea),
        idea.image ? el("img", { class: "shot whole", src: idea.image, alt: "", loading: "lazy" }) : null,
        el("h3", {}, idea.title),
        el("div", { class: "chips" },
          el("span", { class: "tag" + (idea.mine ? " mine-tag" : "") }, idea.mine ? "Your idea" : "Elf planner"),
          have.length ? el("span", { class: "tag" }, "Uses: " + have.join(", ")) : null,
          missing && missing.length ? el("span", { class: "tag need-tag" }, "Pick up: " + missing.join(", ")) : null,
          ...idea.tags.map((t) => el("span", { class: "tag" }, t))),
        idea.steps.length ? el("ol", { class: "steps" }, ...idea.steps.map((s) => el("li", {}, s))) : null,
        el("div", { class: "muted" }, idea.minutes ? "About " + idea.minutes + " minutes" : ""),
        el("div", { class: "actions" },
          el("button", { class: "btn sm", type: "button", onclick: () => pickDay(idea) }, "Schedule")));
  }

  function renderWeek() {
    const days = adventDays();
    const now = new Date(); now.setHours(0, 0, 0, 0);
    const left = Math.round((days[24].date - now) / 86400000);
    $("#cal-title").textContent = left === 0 ? "3. Merry Christmas!" : "3. Your " + (left > 0 && left < 25 ? left : 25) + (left === 1 ? " day" : " days") + " till Christmas";
    const today = iso(now);
    // Open the reel at today on phones, so you don't have to swipe from Dec 1.
    requestAnimationFrame(() => {
      const card = $(".week-card"), on = $("#week .day.today");
      if (card && on && card.scrollWidth > card.clientWidth) card.scrollLeft = on.offsetLeft - 12;
    });
    $("#week").replaceChildren(...days.map((day) => {
      const items = state.schedule[day.key] || [];
      return el("div", { class: "day" + (day.key === today ? " today" : "") },
        el("div", { class: "day-head" }, el("span", {}, "Dec " + day.date.getDate()),
          el("span", { class: "muted" }, day.date.getDate() === 25 ? "Christmas" : day.name)),
        ...items.map((it, idx) => isVacation(it) ? renderVacation(day.key, idx) : renderScheduled(day.key, it, idx)),
        items.some(isVacation) ? null : el("button", { class: "ghost day-btn", type: "button",
          onclick: () => pickIdea(day) }, "+ Add idea"),
        items.length ? null : el("div", { class: "photo-btn" },
          el("input", { id: "photo-day-" + day.key, class: "sr-only", type: "file", accept: "image/*",
            onchange: (e) => e.target.files[0] && shrink(e.target.files[0]).then((photo) => {
              (state.schedule[day.key] = state.schedule[day.key] || []).push({ id: PHOTO_ONLY.id, done: true, comment: "", photo });
              save(); renderWeek();
            }) }),
          el("label", { class: "ghost upload day-btn", for: "photo-day-" + day.key, onclick: needAccountForPhotos }, cameraIcon(), "Upload completed day"),
          el("button", { class: "linkish vacay-btn", type: "button", onclick: () => setVacation(day.key) }, vacationIcon(18), "Elf's on vacation")));
    }));
  }

  // Mark a day as the elf's day off (only on an empty day), or take it back with the ×.
  function setVacation(key) {
    state.schedule[key] = [{ id: VACATION.id, done: false, comment: "", photo: null }];
    state.removed = (state.removed || []).filter((r) => r !== key + "|" + VACATION.id);
    save(); renderWeek(); if (state.generated) renderIdeas();
  }
  function renderVacation(key, idx) {
    return el("div", { class: "vacay" },
      el("button", { class: "card-x", type: "button", "aria-label": "Elf is back: take vacation off this day", title: "Elf is back",
        onclick: () => unschedule(key, idx) }, "×"),
      vacationIcon(56),
      el("strong", {}, "Elf's on vacation!"),
      el("span", { class: "muted" }, "Be back soon!"));
  }

  // Change a finished day's photo or what your kid said, with Save and Cancel.
  function editDay(key, idx) {
    const it = (state.schedule[key] || [])[idx];
    const idea = it && getIdea(it.id);
    if (!idea) return;
    const draft = { photo: it.photo || null, comment: it.comment || "" };
    const preview = el("div", { class: "edit-photo" });
    const showPhoto = () => preview.replaceChildren(draft.photo
      ? el("img", { src: draft.photo, alt: "Photo of " + idea.title })
      : el("div", { class: "shot" }, "No photo yet"));
    showPhoto();
    const fileId = "edit-photo-" + key + "-" + idx;
    const day = new Date(key + "T00:00:00");
    openPicker(idea.title + " · " + day.toLocaleDateString(undefined, { month: "short", day: "numeric" }), [
      preview,
      el("div", { class: "inline" },
        el("input", { id: fileId, class: "sr-only", type: "file", accept: "image/*",
          onchange: (e) => e.target.files[0] && shrink(e.target.files[0]).then((photo) => { if (photo) { draft.photo = photo; showPhoto(); } }) }),
        el("label", { class: "ghost upload", for: fileId, onclick: needAccountForPhotos }, cameraIcon(), "Choose photo"),
        el("button", { class: "linkish", type: "button", onclick: () => { draft.photo = null; showPhoto(); } }, "Remove photo")),
      el("label", { class: "muted", for: "edit-comment" }, "What did your kid say?"),
      el("input", { id: "edit-comment", class: "field", value: draft.comment, placeholder: "e.g. He's hiding in the cereal!",
        oninput: (e) => { draft.comment = e.target.value; } }),
      el("div", { class: "inline" },
        el("button", { class: "btn sm", type: "button", onclick: () => {
          Object.assign(state.schedule[key][idx], { photo: draft.photo, comment: draft.comment.trim().slice(0, 300), done: true });
          save(); renderWeek(); if ($("#recap").open) renderRecap(); if (state.generated) renderIdeas();
          $("#picker").close();
        } }, "Save"),
        el("button", { class: "linkish", type: "button", onclick: () => {
          state.schedule[key][idx].done = false; save(); renderWeek(); if ($("#recap").open) renderRecap(); $("#picker").close();
        } }, "Not done yet"))
    ]);
  }

  // Take an idea off a day. Remembered, so another device's older copy can't put it back.
  function unschedule(key, idx) {
    const it = state.schedule[key][idx];
    state.schedule[key].splice(idx, 1);
    if (!state.schedule[key].length) delete state.schedule[key];
    if (!(state.schedule[key] || []).some((x) => x.id === it.id)) state.removed = [...new Set([...(state.removed || []), key + "|" + it.id])].slice(-500);
    save(); renderWeek(); if (state.generated) renderIdeas();
  }
  function renderScheduled(key, it, idx) {
    const idea = getIdea(it.id);
    if (!idea) return null;
    const update = (patch) => { Object.assign(state.schedule[key][idx], patch); save(); renderWeek(); if (state.generated) renderIdeas(); };
    const fileId = "photo-" + key + "-" + idx;
    return el("div", { class: "sched" },
      el("button", { class: "card-x", type: "button", "aria-label": "Take " + idea.title + " off this day", title: "Take off this day",
        onclick: () => { if (!it.photo || confirm("Take this idea and its photo off the calendar?")) unschedule(key, idx); } }, "×"),
      el("button", { class: "idea-link", type: "button", onclick: () => showIdea(idea) }, idea.title),
      it.photo ? el("img", { src: it.photo, alt: "Photo of " + idea.title }) : null,
      it.done && it.comment ? el("div", { class: "quote" }, "“" + it.comment + "”") : null,
      el("div", { class: "chips" },
        it.done ? el("span", { class: "tag done" }, "Done") : el("span", { class: "tag" }, idea.minutes ? "Planned · " + idea.minutes + " min" : "Planned")),
      idea.url ? el("a", Object.assign({ class: "linkish", href: idea.url, target: "_blank", rel: "noopener noreferrer" }, inApp(idea)), idea.source === "Another mom" ? "Open photo" : "Open on " + (idea.source === "Blog" ? idea.author : idea.source)) : null,
      it.done
        ? el("button", { class: "ghost", type: "button", onclick: () => editDay(key, idx) }, "Edit photo or reaction")
        : el("div", { class: "photo-btn" },
            el("input", { id: fileId, class: "sr-only", type: "file", accept: "image/*",
              onchange: (e) => e.target.files[0] && shrink(e.target.files[0]).then((photo) => { if (photo) { update({ photo, done: true }); editDay(key, idx); } }) }),
            el("label", { class: "btn sm upload", for: fileId, onclick: needAccountForPhotos }, cameraIcon(), "Upload completed day")),
      it.done ? null : el("button", { class: "ghost", type: "button", onclick: () => { update({ done: true }); editDay(key, idx); } }, "Mark done"),
      );
  }

  // From the calendar back to the idea's card, or its details when it isn't in the list right now.
  function showIdea(idea) {
    document.body.classList.remove("calendar-only");
    const card = [...document.querySelectorAll("#idea-list .idea")].find((c) => c.dataset.id === idea.id);
    if (card) {
      $("#ideas").scrollIntoView({ behavior: "smooth" });
      const box = $(".ideas-card");
      box.scrollTo({ left: card.getBoundingClientRect().left - box.getBoundingClientRect().left + box.scrollLeft - 8, behavior: "smooth" });
      card.classList.remove("flash"); void card.offsetWidth; card.classList.add("flash");
      return;
    }
    openPicker(idea.title, [
      idea.image || idea.thumbnail || idea.inspo ? el("img", { class: "shot whole", src: idea.image || idea.thumbnail || "/api/inspo/" + idea.inspo, alt: "" }) : null,
      (idea.steps || []).length ? el("ol", { class: "steps" }, ...idea.steps.map((t) => el("li", {}, t))) : null,
      (idea.needs || []).length ? el("div", { class: "muted" }, "Uses: " + idea.needs.join(", ")) : null,
      idea.url ? el("a", { class: "linkish", href: idea.url, target: "_blank", rel: "noopener noreferrer" }, "Open the original") : null
    ].filter(Boolean));
  }

  // Everything the planned (not yet done) ideas from today on need, to text or email to yourself.
  function shoppingItems(from, to) {
    const items = new Map(); // name -> days
    for (const [key, list] of Object.entries(state.schedule).sort()) {
      if (key < from || key > to) continue;
      for (const it of list) {
        const idea = getIdea(it.id);
        if (!idea || it.done) continue;
        const needs = idea.needs && idea.needs.length ? idea.needs : idea.uses || [];
        for (const n of needs) {
          const name = String(n).trim().toLowerCase();
          if (!name || BASICS.some((b) => norm(b) === norm(name))) continue;
          const day = "Dec " + Number(key.slice(8));
          const k = [...items.keys()].find((x) => norm(x) === norm(name)) || name;
          items.set(k, [...new Set([...(items.get(k) || []), day])]);
        }
      }
    }
    return [...items.entries()].sort((a, b) => a[0].localeCompare(b[0]));
  }
  // Shows the next 7 days by default, so you can get a week's supplies in one trip; the dates can be changed.
  let shopRange = null;
  function openShoppingList() {
    const days = adventDays();
    const today = iso(new Date());
    if (!shopRange) {
      const start = days.find((d) => d.key >= today) || days[0];
      const i = days.indexOf(start);
      shopRange = { from: start.key, to: days[Math.min(i + 6, days.length - 1)].key };
    }
    const pickDate = (which) => el("select", { class: "field", "aria-label": which === "from" ? "From" : "To",
      onchange: (e) => { shopRange[which] = e.target.value; if (shopRange.from > shopRange.to) shopRange[which === "from" ? "to" : "from"] = e.target.value; openShoppingList(); } },
      ...days.map((d) => el("option", { value: d.key, selected: shopRange[which] === d.key }, d.name.slice(0, 3) + " Dec " + d.date.getDate())));
    const range = el("div", { class: "shop-range" }, el("span", { class: "muted" }, "From"), pickDate("from"), el("span", { class: "muted" }, "to"), pickDate("to"));
    const items = shoppingItems(shopRange.from, shopRange.to);
    if (!items.length) return openPicker("Shopping list", [range, el("p", { class: "muted" }, "No planned ideas need anything on these days. Plan some ideas or pick other dates.")]);
    const skip = new Set();
    const text = () => "Elf supplies:\n" + items.filter(([n]) => !skip.has(n)).map(([n, days]) => "- " + n + " (" + days.join(", ") + ")").join("\n");
    const rows = items.map(([name, days]) => el("label", { class: "shop-row" },
      el("input", { type: "checkbox", onchange: (e) => { if (e.target.checked) skip.add(name); else skip.delete(name); } }),
      el("span", {}, name), el("span", { class: "muted" }, days.join(", "))));
    const go = (url) => { location.href = url; };
    openPicker("Shopping list", [
      range,
      el("p", { class: "muted" }, "What your planned ideas need. Tick anything you already have."),
      el("div", { class: "shop-list" }, ...rows),
      el("div", { class: "inline" },
        el("button", { class: "btn sm", type: "button", onclick: () => go("sms:?&body=" + encodeURIComponent(text())) }, "Text it to me"),
        el("button", { class: "btn sm", type: "button", onclick: () => go("mailto:?subject=" + encodeURIComponent("Elf shopping list") + "&body=" + encodeURIComponent(text())) }, "Email it to me"),
        el("button", { class: "ghost", type: "button", onclick: async (e) => {
          try { await navigator.clipboard.writeText(text()); e.target.textContent = "Copied"; } catch (err) { e.target.textContent = "Couldn't copy"; }
        } }, "Copy"))
    ].filter(Boolean));
  }
  // A little beach day: sun, palm tree and sand.
  function vacationIcon(size) {
    const ns = "http://www.w3.org/2000/svg";
    const svg = document.createElementNS(ns, "svg");
    for (const [k, v] of Object.entries({ viewBox: "0 0 48 48", width: String(size), height: String(size), "aria-hidden": "true", class: "vacay-icon" })) svg.setAttribute(k, v);
    const add = (tag, attrs) => { const n = document.createElementNS(ns, tag); for (const [k, v] of Object.entries(attrs)) n.setAttribute(k, v); svg.append(n); };
    add("circle", { cx: "36", cy: "12", r: "7", fill: "#F6B93B" });
    add("path", { d: "M2 42c8-6 36-6 44 0v4H2z", fill: "#EBCB8B" });
    add("path", { d: "M2 41c6-2.5 12-2.5 18 0s12 2.5 18 0 6-1.5 8-1v2c-2-.5-4 0-8 1s-12 2.5-18 0-12-2.5-18 0z", fill: "#7EC8E3" });
    add("path", { d: "M19 41c1-9 2-16 6-22", stroke: "#8B5A2B", "stroke-width": "3", fill: "none", "stroke-linecap": "round" });
    for (const d of ["M25 19c-4-5-11-6-15-3 5-1 10 0 15 3z", "M25 19c-1-6-6-10-11-10 4 2 8 5 11 10z", "M25 19c3-5 9-7 14-5-5 0-10 2-14 5z", "M25 19c5-2 11 0 13 4-4-2-9-3-13-4z", "M25 19c-5-1-10 2-12 6 4-3 8-5 12-6z"])
      add("path", { d, fill: "#3E9B5A" });
    add("circle", { cx: "26", cy: "20", r: "1.6", fill: "#8B5A2B" });
    return svg;
  }
  function cameraIcon() {
    const ns = "http://www.w3.org/2000/svg";
    const svg = document.createElementNS(ns, "svg");
    for (const [k, v] of Object.entries({ viewBox: "0 0 24 24", width: "16", height: "16", fill: "none", stroke: "currentColor",
      "stroke-width": "2", "stroke-linecap": "round", "stroke-linejoin": "round", "aria-hidden": "true" })) svg.setAttribute(k, v);
    for (const d of ["M4 8h3l2-3h6l2 3h3a1 1 0 0 1 1 1v10a1 1 0 0 1-1 1H4a1 1 0 0 1-1-1V9a1 1 0 0 1 1-1z"]) {
      const p = document.createElementNS(ns, "path"); p.setAttribute("d", d); svg.append(p);
    }
    const c = document.createElementNS(ns, "circle");
    c.setAttribute("cx", "12"); c.setAttribute("cy", "13.5"); c.setAttribute("r", "3.5"); svg.append(c);
    return svg;
  }

  // Resize photos so they fit comfortably in browser storage.
  function shrink(file, size = 480, quality = 0.7, limit = 120000) {
    return new Promise((resolve) => {
      const img = new Image();
      img.onerror = () => resolve(null);
      img.onload = () => {
        const scale = Math.min(1, size / Math.max(img.width, img.height));
        const c = document.createElement("canvas");
        c.width = Math.round(img.width * scale);
        c.height = Math.round(img.height * scale);
        c.getContext("2d").drawImage(img, 0, 0, c.width, c.height);
        URL.revokeObjectURL(img.src);
        // Aim for about 50 KB, so a whole season of photos stays small.
        let out = c.toDataURL("image/jpeg", quality);
        if (out.length > limit) out = c.toDataURL("image/jpeg", 0.5);
        resolve(out);
      };
      img.src = URL.createObjectURL(file);
    });
  }

  // ---------- dialogs ----------
  function openPicker(title, options) {
    $("#picker-title").textContent = title;
    $("#picker-body").replaceChildren(...(options.length ? options : [el("p", { class: "muted" }, "Nothing to choose yet.")]));
    $("#picker").showModal();
  }
  // Pictures kept by the app open inside it; other websites still open in a new tab.
  function inApp(idea) {
    return /^\/api\//.test(idea.url || "") ? { target: null, rel: null, onclick: (e) => { e.preventDefault(); viewPhoto(idea.url, idea.title); } } : {};
  }
  // A picture shown inside the app, with the usual × and Close, so there's always a way back.
  function viewPhoto(src, title) {
    openPicker(title || "", [el("img", { class: "viewer-img", src, alt: title || "Photo" })]);
  }
  // Tapping outside a pop-up closes it too.
  document.addEventListener("click", (e) => { if (e.target.tagName === "DIALOG" && e.target.open) e.target.close(); });
  function schedule(key, id) {
    const idea = getIdea(id);
    if (idea && idea.url) state.saved[id] = idea;
    (state.schedule[key] = state.schedule[key] || []).push({ id, done: false, comment: "", photo: null });
    state.removed = (state.removed || []).filter((r) => r !== key + "|" + id);
    save(); renderWeek(); $("#picker").close();
  }
  function pickDay(idea) {
    const today = iso(new Date());
    const ahead = adventDays().filter((d) => d.key >= today);
    openPicker("Schedule “" + idea.title + "”", (ahead.length ? ahead : adventDays()).map((d) =>
      el("button", { class: "ghost pick", type: "button", onclick: () => schedule(d.key, idea.id) },
        d.name + ", Dec " + d.date.getDate(), el("span", { class: "muted" }, String((state.schedule[d.key] || []).length || "")))));
  }
  function pickIdea(day) {
    const choices = rankedAI().concat(rankedWeb(), rankedIdeas()).map(({ idea }) =>
      el("button", { class: "ghost pick", type: "button", onclick: () => schedule(day.key, idea.id) },
        idea.title, el("span", { class: "muted" }, idea.mine ? "Yours" : idea.source === "AI" ? "AI idea" : idea.minutes ? idea.minutes + " min" : idea.source)));
    openPicker("Add an idea for " + day.name + " " + day.date.getDate(), [ownIdeaForm(day), el("div", { class: "label" }, "Or pick one"), ...choices]);
  }

  // Your own setup: saved to your ideas, scheduled for this day, and used to tune suggestions.
  function ownIdeaForm(day) {
    const f = el("div", { class: "own stack-sm" },
      el("div", { class: "label" }, "Your own idea"),
      el("label", { class: "muted", for: "own-title" }, "What's the setup?"),
      el("input", { id: "own-title", class: "field", placeholder: "e.g. Elf zip-lining across the bookcase" }),
      el("label", { class: "muted", for: "own-needs" }, "Props it uses (comma separated)"),
      el("input", { id: "own-needs", class: "field", placeholder: "e.g. string, fairy lights" }),
      el("label", { class: "muted", for: "own-notes" }, "How to set it up (optional, one step per line)"),
      el("textarea", { id: "own-notes", class: "field", rows: "2" }),
      el("div", { class: "label" }, "Fits what your kid loves"),
      el("div", { class: "chips", id: "own-tags" }, ...state.tags.map((t) =>
        el("button", { class: "chip", type: "button", "aria-pressed": state.picked.includes(t) ? "true" : "false",
          onclick: (e) => e.currentTarget.setAttribute("aria-pressed", e.currentTarget.getAttribute("aria-pressed") === "true" ? "false" : "true") }, t))),
      el("button", { class: "btn sm", type: "button", onclick: () => {
        const title = $("#own-title").value.trim();
        if (!title) { $("#own-title").focus(); return; }
        const needs = $("#own-needs").value.split(",").map((s) => s.trim()).filter(Boolean);
        for (const n of needs) if (!state.props.some((p) => p.toLowerCase() === n.toLowerCase())) state.props.push(n);
        const idea = {
          id: "my-" + Date.now().toString(36), mine: true, source: "Yours", title, needs,
          steps: $("#own-notes").value.split(/\n/).map((s) => s.trim()).filter(Boolean),
          tags: [...document.querySelectorAll("#own-tags [aria-pressed=true]")].map((b) => b.textContent.toLowerCase()),
          minutes: 0, rating: 0
        };
        state.custom.push(idea);
        schedule(day.key, idea.id);
        renderProps(); if (state.generated) renderIdeas();
      } }, "Add my idea"));
    return f;
  }

  // ---------- events ----------
  function bind() {
    $("#prop-form").addEventListener("submit", (e) => {
      e.preventDefault();
      const v = $("#prop").value.trim();
      if (!v) return;
      for (const p of v.split(",").map((s) => s.trim()).filter(Boolean)) {
        if (!state.props.some((x) => x.toLowerCase() === p.toLowerCase())) state.props.push(p);
      }
      $("#prop").value = "";
      save(); renderAll();
    });
    $("#tag-form").addEventListener("submit", (e) => {
      e.preventDefault();
      const v = $("#tag-input").value.trim();
      if (!v) return;
      if (!state.tags.includes(v)) state.tags.push(v);
      if (!state.picked.includes(v)) state.picked.push(v);
      $("#tag-input").value = "";
      save(); renderTags(); if (state.generated) renderIdeas();
    });
    $("#kid").value = state.note;
    $("#kid").addEventListener("input", (e) => { state.note = e.target.value; save(); if (state.generated) renderIdeas(); });
    $("#fill").addEventListener("click", fillCalendar);
    $("#any-materials").addEventListener("change", (e) => { state.anyMaterials = e.target.checked; save(); renderAll(); });
    $("#dedupe").addEventListener("click", removeDuplicates);
    // One button does it all: built-in ideas, the web feed, and AI ideas when the server has a Gemini key.
    $("#generate").addEventListener("click", () => {
      state.seen = (state.seen || []).concat(lastShown).slice(-200);
      state.round = (state.round || 0) + 1;
      state.generated = true; $("#fill").hidden = false; save(); loadFeed();
      if (location.protocol !== "file:") askAI(); else { document.body.classList.remove("calendar-only"); $("#ideas").scrollIntoView({ behavior: "smooth" }); }
    });
    $("#open-recap").addEventListener("click", openRecap);
    $("#open-list").addEventListener("click", openShoppingList);
    $("#signin-close").addEventListener("click", hideSignIn);
    $("#recap-prev").addEventListener("click", () => { recapMonth = new Date(recapMonth.getFullYear(), recapMonth.getMonth() - 1, 1); renderRecap(); });
    $("#recap-next").addEventListener("click", () => { recapMonth = new Date(recapMonth.getFullYear(), recapMonth.getMonth() + 1, 1); renderRecap(); });
    $("#recap-print").addEventListener("click", () => {
      document.body.classList.add("printing-recap");
      window.print();
      document.body.classList.remove("printing-recap");
    });
    $("#recap-download").addEventListener("click", downloadRecap);
  }

  // The calendar box is as tall as the Ideas box above it.
  function matchBoxes() {
    const ideas = $(".ideas-card"), week = $(".week-card");
    if (!ideas || !week || !ideas.offsetHeight) return; // Ideas hidden (calendar-only view): keep the last height
    week.style.minHeight = ideas.offsetHeight + "px";
  }
  if ("ResizeObserver" in window) new ResizeObserver(matchBoxes).observe($(".ideas-card"));

  // ---------- Inspo ----------
  // Screenshots saved as ideas for later. They need an account, since the pictures are kept on the server.
  function inspoTiles() {
    const add = el("article", { class: "idea inspo-add" },
      el("h3", {}, "Add your own inspo"),
      el("p", { class: "muted" }, "Saw a setup you love on Instagram or Pinterest? Screenshot it and upload it here to save it as an idea."),
      el("input", { id: "inspo-file", class: "sr-only", type: "file", accept: "image/*", multiple: true,
        onchange: (e) => { const files = [...e.target.files]; e.target.value = ""; if (files.length) addInspo(files); } }),
      el("label", { class: "btn sm upload", for: "inspo-file", onclick: (e) => {
        if (mode === "account") return;
        e.preventDefault();
        showSignIn("Sign in to save your own inspo. What you've made so far comes with you.");
      } }, cameraIcon(), "Upload screenshots"),
      el("div", { class: "muted", id: "inspo-msg", role: "status" }, inspoMsg));
    const saved = (state.inspo || []).slice().reverse().map((it) => el("article", { class: "idea inspo-item", "data-id": "inspo-" + it.id },
      deleteX(() => removeInspo(it), "Delete this inspo"),
      el("a", { href: "/api/inspo/" + it.id, title: "See the whole screenshot", onclick: (e) => { e.preventDefault(); viewPhoto("/api/inspo/" + it.id, it.note || "Your inspo"); } }, inspoFrame(it)),
      el("div", { class: "chips" }, el("span", { class: "tag mine-tag" }, "Your inspo")),
      el("input", { class: "field inspo-note", value: it.note || "", placeholder: "Add a note", "aria-label": "Note",
        onchange: (e) => { it.note = e.target.value.trim().slice(0, 200); save(); } }),
      el("label", { class: "share-off" },
        el("input", { type: "checkbox", checked: it.shared === false, onchange: (e) => setSharing(it, !e.target.checked, e.target) }),
        "Turn off sharing with other moms"),
      it.shareNote ? el("div", { class: "muted small" }, it.shareNote) : null,
      el("div", { class: "actions" },
        el("button", { class: "btn sm", type: "button", onclick: () => pickDay(inspoIdea(it)) }, "Schedule"))));
    return [add, ...saved];
  }
  let inspoMsg = "";
  function setInspoMsg(text) { inspoMsg = text; const m = $("#inspo-msg"); if (m) m.textContent = text; }
  function inspoIdea(it) {
    const id = "inspo-" + it.id;
    let idea = state.custom.find((c) => c.id === id);
    if (!idea) {
      idea = { id, mine: true, source: "Inspo", title: "", needs: [], steps: [], tags: [], minutes: 0, rating: 0, inspo: it.id };
      state.custom.push(idea);
    }
    idea.title = it.note || "Idea from my inspo";
    idea.image = "/api/inspo/" + it.id;
    return idea;
  }
  // Saved until you delete them. Asks first, and asks whether a day it's planned on keeps it.
  async function removeInspo(it) {
    if (!confirm(it.shared === false ? "Delete this inspo?" : "Delete this from your inspo? Other moms will still see it as an idea. (To take it back from them, turn off sharing first.)")) return;
    const id = "inspo-" + it.id;
    const days = Object.keys(state.schedule).filter((k) => (state.schedule[k] || []).some((x) => x.id === id)).sort();
    const fmt = (k) => new Date(k + "T12:00:00").toLocaleDateString(undefined, { month: "short", day: "numeric" });
    const keepDays = days.length > 0 && confirm("It's planned for " + days.map(fmt).join(", ") + ". Keep it on the calendar? (OK keeps it, Cancel takes it off.)");
    try { await fetch("/api/inspo/" + it.id, { method: "DELETE" }); } catch (e) { /* removed from the list anyway */ }
    state.inspo = state.inspo.filter((x) => x.id !== it.id);
    if (!keepDays) {
      for (const k of days) { state.schedule[k] = state.schedule[k].filter((x) => x.id !== id); if (!state.schedule[k].length) delete state.schedule[k]; }
      state.custom = state.custom.filter((c) => c.id !== id);
    }
    save(); renderIdeas(); renderWeek();
  }
  // A saved screenshot, framed on the elf scene the AI found (phone bars and captions left out), shown
  // whole on a soft blurred copy of itself so nothing in the scene is cut off.
  function inspoFrame(it) {
    const src = "/api/inspo/" + it.id;
    const bg = el("img", { class: "inspo-bg", src, alt: "", "aria-hidden": "true", loading: "lazy" });
    const img = el("img", { class: "inspo-fg", src, alt: it.note || "Your inspo screenshot", loading: "lazy" });
    const win = el("div", { class: "inspo-win" }, img);
    const frame = el("div", { class: "inspo-shot" }, bg, win);
    const place = () => {
      const W = frame.clientWidth, H = frame.clientHeight, w = img.naturalWidth, h = img.naturalHeight;
      if (!W || !H || !w || !h) return;
      const [y0, x0, y1, x1] = Array.isArray(it.box) ? it.box : [0, 0, 1000, 1000];
      const bw = (x1 - x0) / 1000 * w, bh = (y1 - y0) / 1000 * h;
      const k = Math.min(W / bw, H / bh); // the whole scene fits
      Object.assign(win.style, { width: bw * k + "px", height: bh * k + "px", left: (W - bw * k) / 2 + "px", top: (H - bh * k) / 2 + "px" });
      Object.assign(img.style, { width: w * k + "px", height: h * k + "px", left: -x0 / 1000 * w * k + "px", top: -y0 / 1000 * h * k + "px" });
    };
    img.addEventListener("load", place);
    requestAnimationFrame(place);
    return frame;
  }
  // Screenshots saved before zooming existed: ask the AI once where the scene is.
  let focusing = false;
  async function focusOlderInspo() {
    if (focusing || mode !== "account") return;
    focusing = true;
    for (const it of (state.inspo || []).filter((x) => x.box === undefined)) {
      try {
        const res = await fetch("/api/inspo/" + it.id + "/focus", { method: "POST" });
        if (res.status === 502) break; // AI busy: try again next visit
        it.box = res.ok ? ((await res.json()).box || null) : null;
        save(); renderIdeas();
      } catch (e) { break; }
    }
    focusing = false;
  }
  // Saved inspo is shared with other moms unless turned off. The app checks each one shows a single elf setup first.
  async function setSharing(it, on, box) {
    if (box) box.disabled = true;
    try {
      const res = await fetch("/api/inspo/" + it.id + "/share", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ share: on }) });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error();
      it.shared = on;
      it.shareNote = !on || data.shared ? "" : data.reason === "ai-down" ? "Couldn't check it for sharing just now. Try again later." : "Not shared: it doesn't look like one elf setup.";
    } catch (e) {
      it.shareNote = "Couldn't change sharing. Try again.";
    }
    save(); renderIdeas();
  }
  // Screenshots saved before sharing existed join the pool once, unless turned off.
  function shareOlderInspo() {
    for (const it of state.inspo || []) if (it.shared === undefined) setSharing(it, true);
  }
  async function addInspo(files) {
    let added = 0;
    for (const [n, file] of files.entries()) {
      setInspoMsg("Saving " + (n + 1) + " of " + files.length + "…");
      const image = await shrink(file, 1080, 0.75, 600000);
      if (!image) continue;
      try {
        const res = await fetch("/api/inspo", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ image }) });
        if (res.status === 401) { showSignIn("Sign in to save inspo screenshots."); break; }
        const data = await res.json().catch(() => ({}));
        if (!res.ok) { setInspoMsg(data.error === "too-many-inspo" ? "Your inspo is full. Delete a few to add more." : "Couldn't save that screenshot. Try again." + (data.reason ? " (" + data.reason + ")" : "")); return; }
        state.inspo.push({ id: data.id, note: "", at: Date.now(), shared: true, box: data.box || null });
        added++;
        save(); renderIdeas();
      } catch (e) {
        setInspoMsg("Couldn't reach the app. Check your connection and try again."); return;
      }
    }
    setInspoMsg(added ? "Saved " + added + " screenshot" + (added === 1 ? "" : "s") + "." : "");
  }

  function renderAll() { renderProps(); renderTags(); renderIdeas(); renderWeek(); $("#fill").hidden = !state.generated; }

  // Highlight the nav link for the section you're looking at.
  function trackNav() {
    const links = [...document.querySelectorAll(".nav a")];
    const mark = (id) => links.forEach((l) => l.setAttribute("aria-current", l.hash === "#" + id ? "true" : "false"));
    // Calendar opens on its own; Shelf and Ideas bring the whole planner back.
    const show = (hash) => {
      const only = hash === "#calendar";
      document.body.classList.toggle("calendar-only", only);
      if (only) { mark("calendar"); window.scrollTo(0, 0); }
    };
    for (const l of links) l.addEventListener("click", (e) => {
      if (l.hash !== "#calendar" && !document.body.classList.contains("calendar-only")) return;
      e.preventDefault();
      history.replaceState(null, "", l.hash);
      show(l.hash);
      if (l.hash !== "#calendar") document.querySelector(l.hash).scrollIntoView();
    });
    if (location.hash === "#calendar") show("#calendar"); else mark("shelf");
    if (!("IntersectionObserver" in window)) return;
    const io = new IntersectionObserver((entries) => {
      const seen = entries.filter((e) => e.isIntersecting).sort((x, y) => y.intersectionRatio - x.intersectionRatio)[0];
      if (seen && !document.body.classList.contains("calendar-only")) mark(seen.target.id);
    }, { rootMargin: "-30% 0px -60% 0px" });
    for (const l of links) { const s = document.querySelector(l.hash); if (s) io.observe(s); }
    // The last section can't scroll up into the band, so mark it when you reach the bottom.
    window.addEventListener("scroll", () => {
      if (window.innerHeight + window.scrollY >= document.documentElement.scrollHeight - 4) mark(links[links.length - 1].hash.slice(1));
    }, { passive: true });
  }

  // ---------- Month recap ----------
  let recapMonth = null; // Date for the 1st of the month shown
  const MONTHS = ["January", "February", "March", "April", "May", "June", "July", "August", "September", "October", "November", "December"];
  function monthDays(first) {
    // Monday-first grid: leading blanks, then each day with its scheduled items.
    const lead = (first.getDay() + 6) % 7;
    // December stops at Christmas, like the main calendar.
    const count = first.getMonth() === 11 ? 25 : new Date(first.getFullYear(), first.getMonth() + 1, 0).getDate();
    const cells = Array.from({ length: lead }, () => null);
    for (let d = 1; d <= count; d++) {
      const date = new Date(first.getFullYear(), first.getMonth(), d);
      const items = (state.schedule[iso(date)] || []).map((it, idx) => ({ it, idx, idea: getIdea(it.id) })).filter((x) => x.idea);
      cells.push({ day: d, key: iso(date), items });
    }
    while (cells.length % 7) cells.push(null);
    return cells;
  }
  function recapTitle() {
    return recapMonth.getFullYear() + " Elf on the Shelf";
  }
  // The month goes under the title, since Prev and Next move between months.
  function recapSubtitle(done) {
    return MONTHS[recapMonth.getMonth()] + " · " + (done ? done + " elf day" + (done === 1 ? "" : "s") : "No finished elf days yet");
  }
  function openRecap() {
    const now = new Date();
    recapMonth = recapMonth || new Date(now.getFullYear(), now.getMonth(), 1);
    renderRecap();
    $("#recap").showModal();
  }
  function renderRecap() {
    $("#recap-title").textContent = recapTitle();
    const cells = monthDays(recapMonth);
    const done = cells.filter((c) => c && c.items.some((x) => x.it.done)).length;
    $("#recap-meta").textContent = recapSubtitle(done);
    $("#recap-grid").replaceChildren(
      ...DAY_NAMES.map((n) => el("div", { class: "recap-head" }, n)),
      ...cells.map((c) => {
        if (!c) return el("div", { class: "recap-cell empty-cell" });
        const pic = c.items.find((x) => x.it.photo);
        const main = pic || c.items[0];
        const edit = main && main.it.done ? () => editDay(c.key, main.idx) : null;
        return el(edit ? "button" : "div", { class: "recap-cell" + (pic ? " has-photo" : "") + (edit ? " editable" : ""), type: edit ? "button" : null,
          title: edit ? "Edit photo or reaction" : null, onclick: edit },
          el("div", { class: "recap-day" }, String(c.day)),
          pic ? el("img", { src: pic.it.photo, alt: pic.idea.title }) : null,
          !pic && main && isVacation(main.it) ? vacationIcon(40) : null,
          // Your kid's reaction is the caption; idea names are left off the month view.
          main && recapCaption(main) ? el("div", { class: main.it.comment ? "recap-quote" : "recap-name" }, recapCaption(main)) : null,
          c.items.length > 1 ? el("div", { class: "recap-more" }, "+" + (c.items.length - 1) + " more") : null);
      }));
  }
  // A day's caption: the kid's reaction in quotes, or "On vacation". Idea titles stay off the month view.
  function recapCaption(main) {
    if (main.it.comment) return "\u201c" + main.it.comment + "\u201d";
    if (isVacation(main.it)) return "On vacation";
    return "";
  }
  function loadImage(src) {
    return new Promise((resolve) => {
      const img = new Image();
      img.onload = () => resolve(img);
      img.onerror = () => resolve(null);
      img.src = src;
    });
  }
  function fitText(ctx, text, maxW) {
    if (ctx.measureText(text).width <= maxW) return text;
    while (text.length > 1 && ctx.measureText(text + "…").width > maxW) text = text.slice(0, -1);
    return text + "…";
  }
  // Draw the month as one picture you can save, share or print.
  async function downloadRecap() {
    const cells = monthDays(recapMonth);
    const W = 1600, pad = 40, cw = (W - pad * 2) / 7, ch = 250, top = 150;
    const rows = cells.length / 7;
    const c = document.createElement("canvas");
    c.width = W;
    c.height = top + 40 + rows * ch + pad;
    const x = c.getContext("2d");
    x.fillStyle = "#14372a"; x.fillRect(0, 0, c.width, c.height);
    x.fillStyle = "#fbf6ea"; x.font = "600 52px Georgia, serif"; x.textBaseline = "top";
    x.fillText(recapTitle(), pad, 40);
    x.font = "500 24px system-ui, sans-serif"; x.fillStyle = "#d5e3d9";
    x.fillText(recapSubtitle(cells.filter((cl) => cl && cl.items.some((it) => it.it.done)).length), pad, 104);
    x.font = "600 20px system-ui, sans-serif"; x.fillStyle = "#d5e3d9";
    DAY_NAMES.forEach((n, i) => x.fillText(n, pad + i * cw + 10, top + 8));
    for (let i = 0; i < cells.length; i++) {
      const cx = pad + (i % 7) * cw, cy = top + 40 + Math.floor(i / 7) * ch;
      x.fillStyle = cells[i] ? "#FBF8F1" : "rgba(255,255,255,.06)";
      x.fillRect(cx + 4, cy + 4, cw - 8, ch - 8);
      const cell = cells[i];
      if (!cell) continue;
      const pic = cell.items.find((it) => it.it.photo);
      const main = pic || cell.items[0];
      const iw = cw - 24, ih = 150;
      if (pic) {
        const img = await loadImage(pic.it.photo);
        if (img) {
          const s = Math.max(iw / img.width, ih / img.height);
          const sw = iw / s, sh = ih / s;
          x.drawImage(img, (img.width - sw) / 2, (img.height - sh) / 2, sw, sh, cx + 12, cy + 12, iw, ih);
        }
      }
      x.fillStyle = "rgba(20,55,42,.85)"; x.fillRect(cx + 12, cy + 12, 40, 30);
      x.fillStyle = "#fff"; x.font = "700 18px system-ui, sans-serif"; x.fillText(String(cell.day), cx + 20, cy + 18);
      if (main && recapCaption(main)) {
        if (main.it.comment) { x.fillStyle = "#6B6255"; x.font = "italic 16px Georgia, serif"; }
        else { x.fillStyle = "#2B2A24"; x.font = "700 16px system-ui, sans-serif"; }
        x.fillText(fitText(x, recapCaption(main), iw), cx + 12, cy + 172);
      }
    }
    const link = el("a", { href: c.toDataURL("image/jpeg", 0.9), download: "elf-on-the-shelf-" + MONTHS[recapMonth.getMonth()].toLowerCase() + "-" + recapMonth.getFullYear() + ".jpg" });
    document.body.append(link);
    link.click();
    link.remove();
  }

  // ---------- Sign in with Google ----------
  let googleClientId = null;
  let gsiLoading = null;
  function loadGoogleScript() {
    if (window.google && window.google.accounts) return Promise.resolve();
    gsiLoading = gsiLoading || new Promise((resolve, reject) => {
      const s = el("script", { src: "https://accounts.google.com/gsi/client", async: true });
      s.onload = resolve;
      s.onerror = () => reject(new Error("Couldn't reach Google"));
      document.head.append(s);
    });
    return gsiLoading;
  }
  async function showSignIn(message) {
    $("#signin").hidden = false;
    $("#signin-close").hidden = mode !== "preview";
    document.body.classList.add("locked");
    $("#signin-msg").textContent = message || "";
    try {
      await loadGoogleScript();
      google.accounts.id.initialize({ client_id: googleClientId, callback: onGoogleCredential });
      google.accounts.id.renderButton($("#gsi-button"), { theme: "filled_black", size: "large", shape: "pill", text: "signin_with" });
    } catch (e) {
      $("#signin-msg").textContent = "Couldn't load Google sign-in. Check your internet connection and reload.";
    }
  }
  // Photos are the finished setups people want to keep, so they need an account.
  function needAccountForPhotos(e) {
    if (mode !== "preview") return;
    e.preventDefault();
    showSignIn("Sign in to save photos of your finished elf setups. What you've made so far comes with you.");
  }
  // Before signing in, visitors can use everything, but nothing is saved.
  async function enterPreview() {
    mode = "preview";
    state = withDefaults({ generated: true });
    $("#kid").value = state.note;
    $("#fill").hidden = false;
    $("#preview-bar").hidden = false;
    renderAll();
    loadFeed();
    try {
      await loadGoogleScript();
      google.accounts.id.initialize({ client_id: googleClientId, callback: onGoogleCredential });
      google.accounts.id.renderButton($("#gsi-preview"), { theme: "filled_black", size: "large", shape: "pill", text: "signin_with" });
    } catch (e) {
      $("#preview-msg").textContent = "Couldn't load Google sign-in. Check your internet connection and reload.";
    }
  }
  function hideSignIn() {
    $("#signin").hidden = true;
    document.body.classList.remove("locked");
  }
  async function onGoogleCredential(response) {
    const msg = $("#signin").hidden ? $("#preview-msg") : $("#signin-msg");
    msg.textContent = "Signing you in…";
    try {
      const res = await fetch("/api/login", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ credential: response.credential }) });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || "Sign-in failed");
      await enterAccount(data.user);
    } catch (e) {
      msg.textContent = "Sign-in didn't work: " + e.message;
    }
  }
  async function enterAccount(user) {
    const wasPreview = mode === "preview";
    account = user;
    mode = "account";
    const data = await (await fetch("/api/state")).json();
    if (data.state) {
      state = withDefaults(data.state);
    } else {
      // First sign-in: keep what they just made while trying it out, or what's saved in this browser.
      if (!wasPreview) state = load();
      saveToAccount();
    }
    $("#preview-bar").hidden = true;
    state.weekOffset = 0;
    $("#kid").value = state.note;
    hideSignIn();
    renderAccount();
    renderAll();
    if (state.generated) loadFeed();
    shareOlderInspo();
    focusOlderInspo();
  }
  async function signOut() {
    clearTimeout(saveTimer);
    await saveToAccount();
    await fetch("/api/logout", { method: "POST", headers: { "Content-Type": "application/json" }, body: "{}" });
    try { google.accounts.id.disableAutoSelect(); } catch (e) { /* not loaded */ }
    location.reload();
  }
  function renderAccount() {
    const box = $("#account");
    if (!account) { box.replaceChildren(); return; }
    box.replaceChildren(...[
      account.picture ? el("img", { class: "avatar", src: account.picture, alt: "", referrerpolicy: "no-referrer" }) : null,
      el("span", { class: "who" }, account.name),
      el("button", { class: "linkish light", type: "button", onclick: signOut }, "Sign out"),
      el("span", { class: "muted", id: "save-note", role: "status" })].filter(Boolean));
  }

  async function boot() {
    renderLights();
    trackNav();
    bind();
    renderAll();
    let config = null;
    if (location.protocol !== "file:") {
      try { config = await (await fetch("/api/config")).json(); } catch (e) { /* no server */ }
    }
    if (!config || !config.googleClientId) {
      if (state.generated) loadFeed();
      return;
    }
    googleClientId = config.googleClientId;
    const me = await (await fetch("/api/me")).json();
    if (me.user) await enterAccount(me.user);
    else enterPreview();
  }
  boot();
})();

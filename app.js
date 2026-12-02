(function () {
  "use strict";

  const IDEAS = window.ELF_IDEAS;
  const byId = Object.fromEntries(IDEAS.map((i) => [i.id, i]));
  const KEY = "elf-on-the-shelf-v1";
  const DAY_NAMES = ["Mon", "Tue", "Wed", "Thu", "Fri", "Sat", "Sun"];

  const defaults = {
    props: ["Washi tape", "Mason jars", "Cardboard tubes", "Fairy lights", "Old magazines", "Dried eucalyptus"],
    tags: ["Dinosaurs", "Baking", "Bluey", "Glitter", "Superheroes", "Bunnies"],
    picked: [],
    note: "",
    shelf: "Bookcase, 3 shelves",
    generated: false,
    weekOffset: 0,
    schedule: {}, // "YYYY-MM-DD" -> [{ id, done, comment, photo }]
    saved: {} // web ideas that were scheduled, by id, so the calendar can show them later
  };

  let state = load();
  state.weekOffset = 0;
  // Web ideas from the server's YouTube/Reddit feed. Not saved; reloaded on "Generate ideas".
  let feed = { status: "idle", ideas: [], sources: null };
  const getIdea = (id) => byId[id] || state.saved[id] || feed.ideas.find((i) => i.id === id);

  function load() {
    try {
      const raw = localStorage.getItem(KEY);
      if (raw) return Object.assign({}, defaults, JSON.parse(raw));
    } catch (e) { /* storage unavailable */ }
    return JSON.parse(JSON.stringify(defaults));
  }
  function save() {
    try { localStorage.setItem(KEY, JSON.stringify(state)); }
    catch (e) { console.warn("Could not save (storage full or blocked).", e); }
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
  function hasProp(need) {
    const n = norm(need);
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
    return IDEAS.map((idea) => {
      const have = idea.needs.filter(hasProp);
      const missing = idea.needs.filter((n) => !hasProp(n));
      let score = have.length * 2;
      for (const t of idea.tags) {
        if (interests.some((w) => w.includes(t) || t.includes(w))) score += 3;
        if (avoid.includes(t)) score -= 10;
        score += liked[t] || 0;
      }
      return { idea, have, missing, score };
    })
      .filter((r) => r.missing.length === 0 && !r.idea.tags.some((t) => avoid.includes(t)))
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

  function renderProps() {
    const box = $("#props");
    box.replaceChildren(...state.props.map((p, i) =>
      el("button", { class: "chip", type: "button", "aria-label": "Remove " + p,
        onclick: () => { state.props.splice(i, 1); save(); renderAll(); } },
        p, el("span", { class: "x", "aria-hidden": "true" }, "×"))));
    if (!state.props.length) box.append(el("span", { class: "muted" }, "No props yet. Add some below."));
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
    const q = new URLSearchParams({ props: state.props.join("|"), tags: state.picked.join("|") });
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

  function rankedWeb() {
    const avoid = dislikes();
    const liked = likedTags();
    const interests = interestWords();
    return feed.ideas
      .filter((i) => !avoid.some((a) => i.title.toLowerCase().includes(a)))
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

  function renderWebIdea(idea) {
    return el("article", { class: "idea" },
      idea.thumbnail
        ? el("img", { class: "shot", src: idea.thumbnail, alt: "", loading: "lazy", referrerpolicy: "no-referrer" })
        : el("div", { class: "shot" }, idea.source + " post"),
      el("h3", {}, idea.title),
      el("div", { class: "chips" },
        el("span", { class: "tag" }, idea.source),
        el("span", { class: "tag" }, "Uses: " + idea.uses.join(", ")),
        ...idea.tags.map((t) => el("span", { class: "tag" }, t))),
      el("div", { class: "muted" }, "Uses " + idea.uses.length + " of your items · " + idea.author),
      el("div", { class: "actions" },
        el("button", { class: "btn sm", type: "button", onclick: () => pickDay(idea) }, "Schedule"),
        el("a", { class: "ghost", href: idea.url, target: "_blank", rel: "noopener noreferrer" }, "Source")));
  }

  function renderIdeas() {
    const list = $("#idea-list");
    if (!state.generated) {
      $("#ideas-meta").textContent = "";
      list.replaceChildren(el("div", { class: "empty" }, "Press “Generate ideas” to see setups you can build with your props."));
      return;
    }
    const ranked = rankedIdeas();
    const web = rankedWeb();
    const n = state.props.length;
    const counts = [];
    if (web.length) counts.push(web.length + " from the web");
    if (ranked.length) counts.push(ranked.length + " from the built-in list");
    $("#ideas-meta").textContent = [
      (counts.join(" + ") || "No ideas") + " matched to your " + n + " item" + (n === 1 ? "" : "s"),
      feedNote()
    ].filter(Boolean).join(" · ");
    if (!ranked.length && !web.length) {
      list.replaceChildren(el("div", { class: "empty" }, feed.status === "loading" ? "Looking on YouTube, Pinterest and blogs…" :
        "Nothing buildable yet. Try adding common props like books, string, or stuffed animals."));
      return;
    }
    list.replaceChildren(...web.map(({ idea }) => renderWebIdea(idea)), ...ranked.map(({ idea, have }) =>
      el("article", { class: "idea" },
        el("h3", {}, idea.title),
        el("div", { class: "chips" },
          el("span", { class: "tag" }, "Elf planner"),
          el("span", { class: "tag" }, "Uses: " + have.join(", ")),
          ...idea.tags.map((t) => el("span", { class: "tag" }, t))),
        el("ol", { class: "steps" }, ...idea.steps.map((s) => el("li", {}, s))),
        el("div", { class: "muted" }, "About " + idea.minutes + " minutes · fits a " + state.shelf.toLowerCase()),
        el("div", { class: "actions" },
          el("button", { class: "btn sm", type: "button", onclick: () => pickDay(idea) }, "Schedule")))));
  }

  function renderWeek() {
    const days = weekDays();
    const fmt = (d) => d.toLocaleDateString(undefined, { month: "short", day: "numeric" });
    $("#week-label").textContent = "Week of " + fmt(days[0].date);
    const today = iso(new Date());
    $("#week").replaceChildren(...days.map((day) => {
      const items = state.schedule[day.key] || [];
      return el("div", { class: "day" + (day.key === today ? " today" : "") },
        el("div", { class: "day-head" }, el("span", {}, day.name), el("span", { class: "muted" }, String(day.date.getDate()))),
        ...items.map((it, idx) => renderScheduled(day.key, it, idx)),
        el("button", { class: "ghost", type: "button", style: "align-self:flex-start",
          onclick: () => pickIdea(day) }, "+ Add idea"));
    }));
  }

  function renderScheduled(key, it, idx) {
    const idea = getIdea(it.id);
    if (!idea) return null;
    const update = (patch) => { Object.assign(state.schedule[key][idx], patch); save(); renderWeek(); if (state.generated) renderIdeas(); };
    const fileId = "photo-" + key + "-" + idx;
    return el("div", { class: "sched" },
      el("strong", {}, idea.title),
      it.photo ? el("img", { src: it.photo, alt: "Photo of " + idea.title }) : null,
      it.done && it.comment ? el("div", { class: "quote" }, "“" + it.comment + "”") : null,
      el("div", { class: "chips" },
        it.done ? el("span", { class: "tag done" }, "Done") : el("span", { class: "tag" }, idea.minutes ? "Planned · " + idea.minutes + " min" : "Planned")),
      idea.url ? el("a", { class: "linkish", href: idea.url, target: "_blank", rel: "noopener noreferrer" }, "Open on " + (idea.source === "Blog" ? idea.author : idea.source)) : null,
      el("div", { class: "photo-btn" },
        el("input", { id: fileId, class: "sr-only", type: "file", accept: "image/*",
          onchange: (e) => e.target.files[0] && shrink(e.target.files[0]).then((photo) => update({ photo, done: true })) }),
        el("label", { class: "btn sm upload", for: fileId }, cameraIcon(), it.photo ? "Change photo" : "Upload photo")),
      it.done
        ? el("div", { class: "stack-sm" },
            el("label", { class: "muted", for: "c-" + fileId }, "What did your kid say?"),
            el("input", { id: "c-" + fileId, class: "field", value: it.comment || "",
              onchange: (e) => update({ comment: e.target.value.trim() }) }))
        : el("button", { class: "ghost", type: "button", onclick: () => update({ done: true }) }, "Mark done"),
      el("button", { class: "linkish", type: "button",
        onclick: () => { state.schedule[key].splice(idx, 1); if (!state.schedule[key].length) delete state.schedule[key]; save(); renderWeek(); } },
        "Remove"));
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
  function shrink(file) {
    return new Promise((resolve) => {
      const img = new Image();
      img.onload = () => {
        const scale = Math.min(1, 480 / Math.max(img.width, img.height));
        const c = document.createElement("canvas");
        c.width = Math.round(img.width * scale);
        c.height = Math.round(img.height * scale);
        c.getContext("2d").drawImage(img, 0, 0, c.width, c.height);
        URL.revokeObjectURL(img.src);
        resolve(c.toDataURL("image/jpeg", 0.7));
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
  function schedule(key, id) {
    const idea = getIdea(id);
    if (idea && idea.url) state.saved[id] = idea;
    (state.schedule[key] = state.schedule[key] || []).push({ id, done: false, comment: "", photo: null });
    save(); renderWeek(); $("#picker").close();
  }
  function pickDay(idea) {
    openPicker("Schedule “" + idea.title + "”", weekDays().map((d) =>
      el("button", { class: "ghost pick", type: "button", onclick: () => schedule(d.key, idea.id) },
        d.name + " " + d.date.getDate(), el("span", { class: "muted" }, String((state.schedule[d.key] || []).length || "")))));
  }
  function pickIdea(day) {
    openPicker("Add an idea for " + day.name + " " + day.date.getDate(), rankedWeb().concat(rankedIdeas()).map(({ idea }) =>
      el("button", { class: "ghost pick", type: "button", onclick: () => schedule(day.key, idea.id) },
        idea.title, el("span", { class: "muted" }, idea.minutes ? idea.minutes + " min" : idea.source))));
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
    $("#shelf-type").value = state.shelf;
    $("#shelf-type").addEventListener("change", (e) => { state.shelf = e.target.value; save(); renderIdeas(); });
    $("#generate").addEventListener("click", () => { state.generated = true; save(); loadFeed(); $("#ideas").scrollIntoView({ behavior: "smooth" }); });
    $("#prev").addEventListener("click", () => { state.weekOffset--; save(); renderWeek(); });
    $("#next").addEventListener("click", () => { state.weekOffset++; save(); renderWeek(); });
  }

  function renderAll() { renderProps(); renderTags(); renderIdeas(); renderWeek(); }

  // Highlight the nav link for the section you're looking at.
  function trackNav() {
    const links = [...document.querySelectorAll(".nav a")];
    const mark = (id) => links.forEach((l) => l.setAttribute("aria-current", l.hash === "#" + id ? "true" : "false"));
    mark("shelf");
    if (!("IntersectionObserver" in window)) return;
    const io = new IntersectionObserver((entries) => {
      const seen = entries.filter((e) => e.isIntersecting).sort((x, y) => y.intersectionRatio - x.intersectionRatio)[0];
      if (seen) mark(seen.target.id);
    }, { rootMargin: "-30% 0px -60% 0px" });
    for (const l of links) { const s = document.querySelector(l.hash); if (s) io.observe(s); }
    // The last section can't scroll up into the band, so mark it when you reach the bottom.
    window.addEventListener("scroll", () => {
      if (window.innerHeight + window.scrollY >= document.documentElement.scrollHeight - 4) mark(links[links.length - 1].hash.slice(1));
    }, { passive: true });
  }

  renderLights();
  trackNav();
  bind();
  renderAll();
  if (state.generated) loadFeed();
})();

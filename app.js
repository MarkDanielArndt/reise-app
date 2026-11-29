"use strict";
// Reise-App: entschlüsselt data.enc.json, zeigt Tagesplan, Karten, Infos und führt das Tagebuch.
// Tagebuch, Fotos und Häkchen bleiben auf diesem Gerät (IndexedDB).

const $view = document.getElementById("view");
const $tabs = document.getElementById("tabs");
let D = null;               // Reisedaten
let dayMode = "plan";       // "plan" | "buch"

// ------------------------------------------------------------ Helfer
function h(tag, attrs, ...kids) {
  const e = document.createElement(tag);
  for (const [k, v] of Object.entries(attrs || {})) {
    if (v == null || v === false) continue;
    if (k.startsWith("on")) e.addEventListener(k.slice(2), v);
    else if (k === "html") e.innerHTML = v;            // nur für Inhalte aus data.enc.json
    else if (k === "color") e.style.setProperty("--c", v);
    else e.setAttribute(k, v === true ? "" : v);
  }
  e.append(...kids.flat().filter(x => x != null && x !== false));
  return e;
}
const card = (title, ...kids) => h("section", { class: "card" }, title && h("h2", {}, title), ...kids);
const ext = (href, text, cls = "btn") => h("a", { href, class: cls, target: "_blank", rel: "noopener" }, text);
const dm = iso => `${iso.slice(8, 10)}.${iso.slice(5, 7)}.`;
const longDate = d => `${d.weekday}, ${dm(d.iso)}${d.iso.slice(0, 4)}`;
const nzToday = () => new Intl.DateTimeFormat("sv-SE", { timeZone: "Pacific/Auckland" }).format(new Date());

// ------------------------------------------------------------ Speicher
let dbp;
function db() {
  return dbp ||= new Promise((ok, no) => {
    const r = indexedDB.open("reise", 1);
    r.onupgradeneeded = () => r.result.createObjectStore("kv");
    r.onsuccess = () => ok(r.result);
    r.onerror = () => no(r.error);
  });
}
async function tx(mode, fn) {
  const d = await db();
  return new Promise((ok, no) => {
    const t = d.transaction("kv", mode);
    const req = fn(t.objectStore("kv"));
    t.oncomplete = () => ok(req && req.result);
    t.onerror = t.onabort = () => no(t.error);
  });
}
const get = k => tx("readonly", s => s.get(k));
const put = (k, v) => tx("readwrite", s => s.put(v, k));
const del = k => tx("readwrite", s => s.delete(k));
const keys = () => tx("readonly", s => s.getAllKeys());

// Ein Feld = ein Eintrag {v, t}. Schlüssel: "f:<datum>:<feld>" oder "todo:<id>".
const pending = new Map();
function save(key, v) {
  clearTimeout(pending.get(key)?.timer);
  const run = () => {
    pending.delete(key);
    return put(key, { v, t: Date.now() }).catch(() => alert("Speichern fehlgeschlagen. Ist der Speicher voll?"));
  };
  pending.set(key, { run, timer: setTimeout(run, 400) });
}
function flush() { return Promise.all([...pending.values()].map(p => { clearTimeout(p.timer); return p.run(); })); }
addEventListener("pagehide", flush);
document.addEventListener("visibilitychange", () => { if (document.hidden) flush(); });

// ------------------------------------------------------------ Entsperren
const b64 = s => Uint8Array.from(atob(s), c => c.charCodeAt(0));
async function derive(pw, box) {
  const base = await crypto.subtle.importKey("raw", new TextEncoder().encode(pw.replace(/[\s-]/g, "").toLowerCase()), "PBKDF2", false, ["deriveKey"]);
  return crypto.subtle.deriveKey({ name: "PBKDF2", hash: "SHA-256", salt: b64(box.salt), iterations: box.iter },
    base, { name: "AES-GCM", length: 256 }, false, ["decrypt"]);
}
async function decrypt(key, box) {
  const plain = await crypto.subtle.decrypt({ name: "AES-GCM", iv: b64(box.iv) }, key, b64(box.ct));
  return JSON.parse(new TextDecoder().decode(plain));
}
async function start() {
  let box;
  try { box = await (await fetch("data.enc.json")).json(); }
  catch { $view.replaceChildren(h("p", { class: "center" }, "Daten konnten nicht geladen werden. Einmal mit Internet öffnen.")); return; }
  let stored = null;
  try { stored = await get("key"); } catch { /* privater Modus */ }
  if (stored && stored.salt === box.salt) {
    try { D = await decrypt(stored.key, box); return ready(); } catch { /* Passwort wurde geändert */ }
  }
  const input = h("input", { type: "password", autocomplete: "current-password", autocapitalize: "off", "aria-label": "Passwort" });
  const msg = h("p", { class: "grey", role: "status" });
  const btn = h("button", { class: "main", type: "submit" }, "Öffnen");
  const form = h("form", {
    onsubmit: async ev => {
      ev.preventDefault();
      btn.disabled = true; msg.textContent = "Wird entschlüsselt …";
      try {
        const key = await derive(input.value, box);
        D = await decrypt(key, box);
        try { await put("key", { key, salt: box.salt }); } catch { /* ohne Merken weiter */ }
        ready();
      } catch {
        msg.textContent = "Passwort stimmt nicht."; btn.disabled = false;
      }
    }
  }, card("Passwort", h("p", { class: "grey" }, "Nur beim ersten Mal nötig. Danach merkt sich dieses Gerät den Zugang."),
    input, h("div", { class: "row" }, btn), msg));
  $view.replaceChildren(h("h1", {}, "Reise"), form);
}
function ready() {
  $tabs.hidden = false;
  navigator.storage?.persist?.();
  addEventListener("hashchange", render);
  render();
}

// ------------------------------------------------------------ Navigation
async function render() {
  await flush();
  document.querySelector(".overlay")?.remove();
  const [tab, arg] = location.hash.slice(1).split("/");
  const today = nzToday();
  const todayDay = D.days.find(d => d.iso === today);
  let name = tab || "heute", node;
  if (name === "tag") { const d = D.days.find(x => x.iso === arg) || D.days[0]; node = await viewDay(d); name = "tage"; }
  else if (name === "tage") node = await viewDays(today);
  else if (name === "karte") node = viewMap();
  else if (name === "tagebuch") node = await viewDiary();
  else if (name === "infos") node = await viewInfos(arg);
  else { name = "heute"; node = todayDay ? await viewDay(todayDay, true) : await viewCountdown(today); }
  $view.replaceChildren(...[node].flat());
  for (const a of $tabs.children) a.classList.toggle("on", a.dataset.tab === name);
  scrollTo(0, 0);
}

async function viewCountdown(today) {
  const first = D.days[0], diff = Math.round((new Date(first.iso) - new Date(today)) / 864e5);
  const text = diff > 0 ? `Noch ${diff} ${diff === 1 ? "Tag" : "Tage"} bis zur Ankunft` : "Die Reise ist vorbei. Ka kite anō!";
  const open = h("div", { html: D.pages["Todos"] });
  open.querySelectorAll("h3, p").forEach(x => x.remove());
  await wireTodos(open);
  open.querySelectorAll("li.check").forEach(li => { if (li.querySelector("input").checked) li.remove(); });
  return [
    h("div", { class: "hero" }, h("small", {}, "Unsere Reise"), h("h1", {}, text)),
    diff > 0 && card("Noch zu erledigen", open.querySelector("li.check") ? open : h("p", {}, "Alles abgehakt.")),
    h("div", { class: "row" }, h("a", { class: "btn main", href: `#tag/${diff > 0 ? first.iso : D.days.at(-1).iso}` }, diff > 0 ? "Ersten Tag ansehen" : "Letzten Tag ansehen"),
      h("a", { class: "btn", href: "#tage" }, "Alle Tage"))
  ].filter(Boolean);
}

async function viewDays(today) {
  const filled = new Set((await keys()).filter(k => k.startsWith("f:")).map(k => k.split(":")[1]));
  return [h("h1", {}, "Alle Tage"), h("div", { class: "daylist" }, D.days.map(d =>
    h("a", { href: `#tag/${d.iso}`, color: d.color, class: d.iso === today ? "today" : null },
      h("b", {}, dm(d.iso)), h("span", {}, d.title, h("br"), h("span", { class: "grey" }, d.stay ? d.stay.name : "Rückflug")),
      filled.has(d.iso) && h("span", { class: "mark", title: "Tagebuch begonnen" }, "✍️"))))];
}

// ------------------------------------------------------------ Tagesseite
async function viewDay(d, isToday) {
  const i = D.days.indexOf(d), prev = D.days[i - 1], next = D.days[i + 1];
  const body = h("div", {});
  const buttons = [["plan", "Plan und Route"], ["buch", "Tagebuch"]].map(([m, label]) =>
    h("button", { type: "button", onclick: () => show(m) }, label));
  async function show(m) {
    await flush();
    dayMode = m;
    buttons.forEach((b, j) => b.classList.toggle("on", (j === 0) === (m === "plan")));
    body.replaceChildren(...(m === "plan" ? planCards(d) : await diaryCards(d)));
  }
  await show(dayMode);
  return h("div", { color: d.color },
    h("div", { class: "pager" },
      prev ? h("a", { class: "btn", href: `#tag/${prev.iso}`, "aria-label": "Voriger Tag" }, "‹") : h("span"),
      h("a", { class: "btn", href: "#tage" }, "Alle Tage"),
      next ? h("a", { class: "btn", href: `#tag/${next.iso}`, "aria-label": "Nächster Tag" }, "›") : h("span")),
    h("div", { class: "hero" }, h("small", {}, `${isToday ? "Heute · " : ""}Tag ${d.n} · ${longDate(d)}`), h("h1", {}, d.title)),
    h("div", { class: "seg" }, buttons), body);
}

function planCards(d) {
  const out = [];
  const r = d.route;
  out.push(card(r ? "Route" : "Wo wir sind",
    mapElement(d),
    r && h("p", {}, r.info),
    h("div", { class: "row" },
      r && ext(r.gmaps, "Route in Google Maps", "btn main"),
      d.planLink && ext(d.planLink, "Link aus der Planung"))));
  if (d.lotr.length) out.push(card("⭐ Herr der Ringe", d.lotr.map(s =>
    h("div", {}, h("p", { html: s.html }), h("div", { class: "row" }, ext(s.nav, "In Google Maps"))))));
  if (d.stay) out.push(card("Heute Nacht",
    h("p", {}, h("b", {}, d.stay.name), " ", h("span", { class: d.stay.paid ? "pill ok" : "pill" }, d.stay.status)),
    d.stayText && h("div", { html: d.stayText }),
    h("div", { class: "row" }, ext(d.stay.nav, "Zur Unterkunft navigieren"))));
  else if (d.stayText) out.push(card("Übernachtung", h("div", { html: d.stayText })));
  for (const [title, key] of [["Plan", "plan"], ["Hinweise und Buchungen", "notes"], ["Infos und Tipps", "info"]])
    if (d[key]) out.push(card(title, h("div", { html: d[key] })));
  // Plan zuerst, dann Route
  const plan = out.findIndex(c => c.querySelector("h2").textContent === "Plan");
  if (plan > 0) out.unshift(...out.splice(plan, 1));
  return out;
}

// ------------------------------------------------------------ Tagebuch
const WEATHER = [["☀️", "sonnig"], ["⛅", "heiter"], ["☁️", "bewölkt"], ["🌧️", "Regen"], ["💨", "Wind"], ["❄️", "Schnee"]];
const MOOD = [["😍", "großartig"], ["😊", "gut"], ["😐", "okay"], ["😴", "müde"], ["😖", "anstrengend"]];

async function field(d, name, label, rows = 3, type) {
  const key = `f:${d.iso}:${name}`;
  const el = type ? h("input", { type, inputmode: type === "number" ? "numeric" : null })
    : h("textarea", { rows });
  el.value = (await get(key))?.v ?? "";
  el.addEventListener("input", () => save(key, el.value));
  return h("label", { class: "field" }, label, el);
}

async function choice(d, name, label, options) {
  const key = `f:${d.iso}:${name}`;
  let cur = (await get(key))?.v ?? "";
  const btns = options.map(([icon, text]) => h("button", {
    type: "button", title: text, "aria-label": text, onclick: () => { cur = cur === icon ? "" : icon; paint(); save(key, cur); }
  }, icon));
  const paint = () => btns.forEach((b, i) => { const on = options[i][0] === cur; b.classList.toggle("on", on); b.setAttribute("aria-pressed", on); });
  paint();
  return h("div", { class: "field" }, h("b", {}, label), h("div", { class: "choices" }, btns));
}

function shrink(file) {
  return new Promise((ok, no) => {
    const img = new Image(), url = URL.createObjectURL(file);
    img.onload = () => {
      const f = Math.min(1, 1600 / Math.max(img.width, img.height));
      const c = h("canvas", { width: Math.round(img.width * f), height: Math.round(img.height * f) });
      c.getContext("2d").drawImage(img, 0, 0, c.width, c.height);
      URL.revokeObjectURL(url);
      ok(c.toDataURL("image/jpeg", 0.82));
    };
    img.onerror = () => { URL.revokeObjectURL(url); no(new Error("Bild")); };
    img.src = url;
  });
}

async function photo(d, name, title, hint) {
  const key = `f:${d.iso}:${name}`;
  const box = h("div", { class: "photo" });
  const input = h("input", {
    type: "file", accept: "image/*", hidden: true, onchange: async () => {
      if (!input.files[0]) return;
      try { const url = await shrink(input.files[0]); await put(key, { v: url, t: Date.now() }); paint(url); }
      catch { alert("Das Foto konnte nicht gespeichert werden."); }
    }
  });
  function paint(url) {
    box.replaceChildren(...[
      url && h("img", { src: url, alt: title }),
      h("div", { class: "row noprint" },
        h("button", { type: "button", onclick: () => input.click() }, url ? "Anderes Foto" : "📷 Foto wählen"),
        url && h("button", { type: "button", onclick: async () => { if (confirm("Foto entfernen?")) { await put(key, { v: "", t: Date.now() }); paint(""); } } }, "Entfernen"))
    ].filter(Boolean));
  }
  paint((await get(key))?.v);
  return card(title, hint && h("p", {}, hint), box, input);
}

async function doodle(d) {
  const key = `f:${d.iso}:doodle`;
  const c = h("canvas", { class: "doodle", width: 900, height: 600, "aria-label": "Zeichenfläche" });
  const g = c.getContext("2d");
  const old = (await get(key))?.v;
  if (old) { const img = new Image(); img.onload = () => g.drawImage(img, 0, 0); img.src = old; }
  let last = null;
  const pos = e => { const r = c.getBoundingClientRect(); return [(e.clientX - r.left) * c.width / r.width, (e.clientY - r.top) * c.height / r.height]; };
  const line = (a, b) => { g.strokeStyle = d.color; g.lineWidth = 6; g.lineCap = "round"; g.beginPath(); g.moveTo(...a); g.lineTo(b[0] + .1, b[1]); g.stroke(); };
  c.addEventListener("pointerdown", e => { c.setPointerCapture(e.pointerId); last = pos(e); line(last, last); });
  c.addEventListener("pointermove", e => { if (!last) return; const p = pos(e); line(last, p); last = p; });
  const end = () => { if (last) { last = null; save(key, c.toDataURL("image/png")); } };
  c.addEventListener("pointerup", end);
  c.addEventListener("pointercancel", end);
  return h("div", { class: "field" }, h("b", {}, "Mal oder kritzel den Tag"), c,
    h("div", { class: "row noprint" }, h("button", {
      type: "button", onclick: () => { if (confirm("Zeichnung löschen?")) { g.clearRect(0, 0, c.width, c.height); save(key, ""); } }
    }, "Löschen")));
}

async function creative(d) {
  const j = d.diary;
  switch (j.creative) {
    case "special": return [await field(d, "special", j.special, 5)];
    case "weather": return [await field(d, "temp", "Temperatur (°C)", 1, "number")];
    case "words": return [await field(d, "word1", "Der Tag in drei Wörtern: 1", 1, "text"), await field(d, "word2", "2", 1, "text"), await field(d, "word3", "3", 1, "text")];
    case "doodle": return [await doodle(d)];
    case "sound": return [await field(d, "sound", "Unser Soundtrack des Tages", 2)];
    case "top3": return [await field(d, "top1", "Meine Top 3 heute: 1.", 1, "text"), await field(d, "top2", "2.", 1, "text"), await field(d, "top3", "3.", 1, "text")];
    default: return [await field(d, "letter", "Nachricht an uns in 10 Jahren", 4)];
  }
}

async function diaryCards(d) {
  const j = d.diary;
  return [
    card(j.ribbon || "Unser Tag",
      h("p", { class: "maori" }, "Māori-Wort: ", h("b", {}, j.maori[0]), ` (${j.maori[1]})`),
      h("p", { class: "grey" }, `Wir schlafen in: ${j.night}`),
      await choice(d, "weather", "Wetter heute", WEATHER),
      await choice(d, "mood", "Stimmung", MOOD)),
    await photo(d, "photo1", "Foto-Challenge", j.challenge),
    card("Das haben wir erlebt",
      await field(d, "story", "Unser Tag", 8),
      await field(d, "highlight", "Highlight des Tages", 2),
      await field(d, "slot", j.slot, 2),
      await creative(d),
      await field(d, "km", "Gefahrene km", 1, "number")),
    await photo(d, "photo2", "Dein Lieblingsfoto"),
    h("p", { class: "grey" }, "Wird automatisch auf diesem Gerät gespeichert. Sichern und teilen unter Tagebuch.")
  ];
}

const EXTRA = { iso: "extra", color: "#e07a5f" };
async function viewDiary() {
  const all = (await keys()).filter(k => k.startsWith("f:"));
  const started = new Set(all.map(k => k.split(":")[1]).filter(x => x !== "extra"));
  const last = await get("lastExport");
  const file = h("input", { type: "file", accept: ".json,application/json", hidden: true, onchange: () => importFile(file.files[0]) });
  const exportBtn = h("button", { type: "button", class: "main", disabled: true }, "Wird vorbereitet …");
  buildExport().then(f => {
    exportBtn.disabled = false; exportBtn.textContent = "Sichern oder teilen";
    exportBtn.onclick = () => shareFile(f);
  });
  return [
    h("h1", {}, "Tagebuch"),
    card(null, h("p", {}, `${started.size} von ${D.days.length} Tagen begonnen.`),
      h("div", { class: "row" }, D.days.filter(d => started.has(d.iso)).map(d =>
        h("a", { class: "btn", href: `#tag/${d.iso}`, onclick: () => dayMode = "buch" }, dm(d.iso))))),
    card("Sichern und zusammenführen",
      h("p", {}, "Die Einträge liegen nur auf diesem Gerät. Regelmäßig sichern, z. B. in die Cloud oder per AirDrop oder WhatsApp aufs andere Handy. Dort auf Einlesen tippen."),
      h("p", { class: "grey" }, last ? `Zuletzt gesichert: ${new Date(last).toLocaleString("de-DE")}` : "Noch nie gesichert."),
      h("div", { class: "row" }, exportBtn, h("button", { type: "button", onclick: () => file.click() }, "Einlesen"), file),
      h("div", { class: "row" }, h("button", { type: "button", onclick: printDiary }, "Als PDF drucken"))),
    h("div", { color: EXTRA.color }, card("Für die ganze Reise",
      await field(EXTRA, "motto", "Unser Reisemotto", 2),
      await field(EXTRA, "expect", "Das erwarten wir uns am meisten", 3),
      await field(EXTRA, "highlights", "Unsere zehn besten Momente", 8),
      await field(EXTRA, "stories", "Lustig, schön, unvergesslich", 6),
      await field(EXTRA, "notes", "Notizen", 6)))
  ];
}

async function buildExport() {
  await flush();
  const entries = {};
  for (const k of await keys()) if (/^(f|todo):/.test(k)) entries[k] = await get(k);
  return new File([JSON.stringify({ app: "reise", v: 1, entries })], `reisetagebuch-${nzToday()}.json`, { type: "application/json" });
}
async function shareFile(file) {
  try {
    if (navigator.canShare?.({ files: [file] })) await navigator.share({ files: [file] });
    else {
      const url = URL.createObjectURL(file);
      h("a", { href: url, download: file.name }).click();
      setTimeout(() => URL.revokeObjectURL(url), 10000);
    }
    await put("lastExport", Date.now());
    render();
  } catch (e) { if (e.name !== "AbortError") alert("Teilen hat nicht geklappt."); }
}

const SEP = "\n· · ·\n";
function merge(key, mine, theirs) {
  if (!mine) return theirs;
  if (mine.v === theirs.v) return null;
  const newer = theirs.t > mine.t;
  const name = key.split(":")[2];
  // Freitexte: nichts verwerfen, wenn beide etwas Verschiedenes geschrieben haben.
  if (/^(story|highlight|slot|special|sound|letter|motto|expect|highlights|stories|notes)$/.test(name || "")) {
    if (!theirs.v || mine.v.includes(theirs.v)) return null;
    if (!mine.v || theirs.v.includes(mine.v)) return theirs;
    const parts = mine.v.split(SEP);
    for (const p of theirs.v.split(SEP)) if (!parts.includes(p)) parts.push(p);
    return { v: parts.join(SEP), t: Math.max(mine.t, theirs.t) };
  }
  return newer ? theirs : null;
}
function valid(key, e) {
  if (!/^(f:(extra|\d{4}-\d\d-\d\d):[a-z0-9]+|todo:[a-f0-9]+)$/.test(key) || !e || !Number.isFinite(e.t)) return false;
  if (key.startsWith("todo:")) return typeof e.v === "boolean";
  if (typeof e.v !== "string") return false;
  return !/:(photo\d|doodle)$/.test(key) || e.v === "" || /^data:image\/(jpeg|png);base64,/.test(e.v);
}
async function importFile(f) {
  if (!f) return;
  try {
    const j = JSON.parse(await f.text());
    if (j.app !== "reise" || !j.entries) throw new Error("Format");
    await flush();
    let n = 0;
    for (const [k, e] of Object.entries(j.entries)) {
      if (!valid(k, e)) continue;
      const m = merge(k, await get(k), e);
      if (m) { await put(k, m); n++; }
    }
    alert(n ? `${n} Einträge übernommen.` : "Nichts Neues in dieser Datei.");
    render();
  } catch { alert("Diese Datei ist keine Tagebuch-Sicherung."); }
}

async function printDiary() {
  const pages = [h("h1", {}, "Unser Reisetagebuch")];
  const have = new Set(await keys());
  for (const d of [...D.days, EXTRA]) {
    const items = [];
    const names = ["weather", "mood", "photo1", "story", "highlight", "slot", "special", "temp", "word1", "word2", "word3",
      "doodle", "sound", "top1", "top2", "top3", "letter", "km", "photo2", "motto", "expect", "highlights", "stories", "notes"];
    const labels = { highlight: "Highlight des Tages", slot: d.diary?.slot, special: d.diary?.special, temp: "Temperatur °C",
      word1: "Wort 1", word2: "Wort 2", word3: "Wort 3", sound: "Soundtrack", top1: "Top 1", top2: "Top 2", top3: "Top 3",
      letter: "Nachricht an uns in 10 Jahren", km: "Gefahrene km", motto: "Reisemotto", expect: "Erwartungen",
      highlights: "Die besten Momente", stories: "Geschichten", notes: "Notizen" };
    for (const n of names) {
      const k = `f:${d.iso}:${n}`;
      if (!have.has(k)) continue;
      const v = (await get(k)).v;
      if (!v) continue;
      if (/^(photo|doodle)/.test(n)) items.push(h("div", { class: "photo" }, h("img", { src: v, alt: "" })));
      else {
        const p = h("p", {}, labels[n] ? h("b", {}, labels[n] + ": ") : null, v);
        p.style.whiteSpace = "pre-wrap";
        items.push(p);
      }
    }
    if (items.length) pages.push(h("section", { class: "card", color: d.color },
      h("h2", {}, d === EXTRA ? "Die ganze Reise" : `${longDate(d)} · ${d.title}`), items));
  }
  $view.replaceChildren(h("div", { class: "row noprint" },
    h("button", { type: "button", class: "main", onclick: () => print() }, "Drucken / PDF"),
    h("button", { type: "button", onclick: render }, "Zurück")), ...pages);
  scrollTo(0, 0);
}

// ------------------------------------------------------------ Infos
async function wireTodos(root) {
  for (const box of root.querySelectorAll("input[data-todo]")) {
    const key = "todo:" + box.dataset.todo;
    const s = await get(key);
    if (s) box.checked = s.v;
    box.addEventListener("change", () => save(key, box.checked));
  }
}
async function viewInfos(arg) {
  const names = ["Wichtige Nummern", "Unterkünfte", ...Object.keys(D.pages)];
  const name = names[Number(arg)];
  if (!name) return [h("h1", {}, "Infos"), h("div", { class: "daylist" }, names.map((n, i) => h("a", { href: `#infos/${i}` }, n))),
    h("p", { class: "grey" }, `Stand der Reisedaten: ${new Date(D.stand).toLocaleDateString("de-DE")}. Belege (📄) öffnen sich im privaten GitHub und brauchen Internet und Anmeldung.`)];
  const back = h("div", { class: "pager" }, h("a", { class: "btn", href: "#infos" }, "‹ Infos"));
  let body;
  if (name === "Wichtige Nummern") body = D.numbers.map(([head, rows]) => card(head, rows.map(([lab, val, tel]) =>
    h("p", {}, lab, h("br"), tel ? h("a", { href: "tel:" + tel.replace(/\s/g, "") }, h("b", {}, val)) : h("b", {}, val)))));
  else if (name === "Unterkünfte") body = D.stays.map(s => card(s.name,
    h("p", {}, `Nacht ${s.nacht} `, h("span", { class: s.paid ? "pill ok" : "pill" }, s.status)),
    h("p", { html: s.html }), h("div", { class: "row" }, ext(s.nav, "Navigieren"))));
  else { body = card(null, h("div", { html: D.pages[name] })); await wireTodos(body); }
  return [back, h("h1", {}, name), body].flat();
}

// ------------------------------------------------------------ Karten (offline, SVG)
const K = Math.cos(41 * Math.PI / 180);
const proj = ([lon, lat]) => [lon * K * 100, -lat * 100];
const svg = (tag, attrs) => {
  const e = document.createElementNS("http://www.w3.org/2000/svg", tag);
  for (const [k, v] of Object.entries(attrs)) e.setAttribute(k, v);
  return e;
};
const pathD = (pts, close) => pts.map((p, i) => { const [x, y] = proj(p); return `${i ? "L" : "M"}${x.toFixed(2)} ${y.toFixed(2)}`; }).join("") + (close ? "Z" : "");

// spec: {routes:[{pts, dash}], points:[{at, name, here}], stars:[{at, name}], color}
function drawMap(spec, big) {
  const M = D.map;
  const root = svg("svg", { class: big ? "map big" : "map", role: "img", "aria-label": "Karte" });
  root.style.setProperty("--c", spec.color);
  const add = (cls, d) => root.append(svg("path", { class: cls, d }));
  M.land.forEach(r => add("land", pathD(r, true)));
  M.glaciers.forEach(r => add("ice", pathD(r, true)));
  M.lakes.forEach(r => add("lake", pathD(r, true)));
  spec.routes.forEach(r => add(r.dash ? "route dash" : "route", pathD(r.pts)));
  const marks = svg("g", {});
  root.append(marks);

  const all = [...spec.routes.flatMap(r => r.pts), ...spec.points.map(p => p.at), ...spec.stars.map(p => p.at)].map(proj);
  const xs = all.map(p => p[0]), ys = all.map(p => p[1]);
  const bw = Math.max(Math.max(...xs) - Math.min(...xs), 45), bh = Math.max(Math.max(...ys) - Math.min(...ys), 45);
  const home = { x: (Math.max(...xs) + Math.min(...xs)) / 2, y: (Math.max(...ys) + Math.min(...ys)) / 2, w: bw * 1.35, h: bh * 1.25 };
  let view = { ...home };

  function paint() {
    const W = root.clientWidth || 340, H = root.clientHeight || 260;
    const unit = Math.max(view.w / W, view.h / H);          // Karteneinheiten pro Pixel
    root.setAttribute("viewBox", `${view.x - view.w / 2} ${view.y - view.h / 2} ${view.w} ${view.h}`);
    marks.replaceChildren();
    const placed = [];
    const label = (x, y, name, small) => {
        const size = (small ? 10 : 12.5) * unit, w = name.length * size * .58, gap = 8 * unit;
      // rechts, links, darüber, darunter: erste freie Stelle im Ausschnitt
      const spots = [[x + gap, y], [x - gap - w, y], [x - w / 2, y - size * 1.1], [x - w / 2, y + size * 1.1]];
      const free = ([bx, by]) => !placed.some(b => bx < b[0] + b[2] && bx + w > b[0] && Math.abs(by - b[1]) < size);
      const inside = ([bx]) => bx >= view.x - (W * unit) / 2 && bx + w <= view.x + (W * unit) / 2;
      const spot = spots.find(p => free(p) && inside(p)) || (inside(spots[0]) ? null : spots.find(free));
      if (!spot) return;
      const [bx, by] = spot;
      placed.push([bx, by, w]);
      const t = svg("text", { x: bx, y: by + size * .35, "font-size": size, "stroke-width": 3 * unit, class: small ? "small" : "" });
      t.textContent = name;
      marks.append(t);
    };
    for (const p of spec.points) {
      const [x, y] = proj(p.at);
      if (!p.name) continue;
      marks.append(svg("circle", { class: p.here ? "here" : "dot", cx: x, cy: y, r: (p.here ? 7 : 4.5) * unit, "vector-effect": "non-scaling-stroke" }));
      label(x, y, p.name);
    }
    for (const s of spec.stars) {
      const [x, y] = proj(s.at);
      const corners = Array.from({ length: 10 }, (_, i) => {
        const r = (i % 2 ? 3.8 : 9) * unit, a = i * Math.PI / 5;
        return `${x + r * Math.sin(a)} ${y - r * Math.cos(a)}`;
      });
      const star = svg("path", { class: "star", d: `M${corners.join("L")}Z` });
      const title = svg("title", {});
      title.textContent = s.name;
      star.append(title);
      marks.append(star);
      if (unit < 1.2) label(x, y, s.name, true);
    }
    if (unit < 1.2) for (const [name, lon, lat] of M.peaks) {
      const [x, y] = proj([lon, lat]), s = 4 * unit;
      marks.append(svg("path", { class: "peak", d: `M${x - s} ${y + s}L${x} ${y - s}L${x + s} ${y + s}Z` }));
      label(x, y, name, true);
    }
  }
  new ResizeObserver(paint).observe(root);

  if (!big) root.addEventListener("click", () => fullscreen(spec));
  else {
    const fingers = new Map();
    const zoom = f => { const w = Math.min(Math.max(view.w * f, 8), 3000); view.h *= w / view.w; view.w = w; paint(); };
    root.addEventListener("pointerdown", e => { root.setPointerCapture(e.pointerId); fingers.set(e.pointerId, [e.clientX, e.clientY]); });
    root.addEventListener("pointermove", e => {
      if (!fingers.has(e.pointerId)) return;
      const before = [...fingers.values()], old = fingers.get(e.pointerId);
      fingers.set(e.pointerId, [e.clientX, e.clientY]);
      const unit = Math.max(view.w / root.clientWidth, view.h / root.clientHeight);
      view.x -= (e.clientX - old[0]) * unit / fingers.size;
      view.y -= (e.clientY - old[1]) * unit / fingers.size;
      if (fingers.size === 2) {
        const dist = a => Math.hypot(a[0][0] - a[1][0], a[0][1] - a[1][1]);
        const now = dist([...fingers.values()]);
        if (now > 0) return zoom(dist(before) / now);
      }
      paint();
    });
    for (const ev of ["pointerup", "pointercancel"]) root.addEventListener(ev, e => fingers.delete(e.pointerId));
    root.addEventListener("wheel", e => { e.preventDefault(); zoom(e.deltaY > 0 ? 1.2 : 1 / 1.2); }, { passive: false });
    root.zoom = zoom;
    root.reset = () => { view = { ...home }; paint(); };
  }
  return root;
}

function fullscreen(spec) {
  const map = drawMap(spec, true);
  const box = h("div", { class: "overlay" }, map, h("div", { class: "bar" },
    h("button", { type: "button", "aria-label": "Vergrößern", onclick: () => map.zoom(1 / 1.5) }, "+"),
    h("button", { type: "button", "aria-label": "Verkleinern", onclick: () => map.zoom(1.5) }, "−"),
    h("button", { type: "button", onclick: () => map.reset() }, "Alles"),
    h("button", { type: "button", "aria-label": "Schließen", onclick: () => box.remove() }, "✕")));
  document.body.append(box);
}

function mapElement(d) {
  const M = D.map, r = d.route;
  if (!r) return drawMap({ color: d.color, routes: [], points: nearby(d.here), stars: d.lotr });
  const routes = r.segs.map(s => ({ pts: M.routes[s] }));
  if (r.side) routes.push({ pts: M.routes[r.side], dash: true });
  if (r.ferry) routes.push({ pts: M.ferry, dash: true });
  return drawMap({ color: d.color, routes, points: r.labels.map(([k, name]) => ({ at: M.city[k], name })), stars: d.lotr });
}
// Tage ohne Fahrt: Standort mit etwas Umgebung
function nearby(here) {
  const at = D.map.city[here];
  const names = { TeAnau: "Te Anau", MountCook: "Mount Cook", FranzJosef: "Franz Josef", Wanaka: "Wānaka", Tekapo: "Lake Tekapo" };
  return [{ at, name: names[here] || here, here: true },
    { at: [at[0] - .5, at[1] - .35], name: "" }, { at: [at[0] + .5, at[1] + .35], name: "" }];
}

function viewMap() {
  const M = D.map;
  const order = D.days.filter(d => d.route);
  const routes = order.flatMap(d => d.route.segs.map(s => ({ pts: M.routes[s] })));
  routes.push({ pts: M.ferry, dash: true });
  const stops = [["Auckland", "Auckland"], ["Christchurch", "Christchurch"], ["Matamata", "Hobbiton"], ["Rotorua", "Rotorua"], ["Whakapapa", "Tongariro"], ["Wellington", "Wellington"],
    ["Motueka", "Abel Tasman"], ["Punakaiki", "Punakaiki"], ["FranzJosef", "Franz Josef"], ["Wanaka", "Wānaka"], ["TeAnau", "Te Anau"],
    ["MountCook", "Mount Cook"], ["Tekapo", "Tekapo"], ["Milford", "Milford"]];
  const map = drawMap({ color: "#d1495b", routes, points: stops.map(([k, name]) => ({ at: M.city[k], name })), stars: D.days.flatMap(d => d.lotr) });
  map.style.height = "55vh";
  return [h("h1", {}, "Die Route"), map, h("p", { class: "grey" }, "Antippen zum Vergrößern. Gestrichelt: Fähre. ⭐ Herr der Ringe (Namen erscheinen beim Hineinzoomen)."),
    h("div", { class: "daylist" }, order.map(d => h("a", { href: `#tag/${d.iso}`, color: d.color, onclick: () => dayMode = "plan" },
      h("b", {}, dm(d.iso)), h("span", {}, d.title, h("br"), h("span", { class: "grey" }, d.route.info))))),
    h("h1", {}, "⭐ Herr der Ringe"),
    h("div", { class: "daylist" }, D.days.filter(d => d.lotr.length).map(d => h("a", { href: `#tag/${d.iso}`, color: d.color, onclick: () => dayMode = "plan" },
      h("b", {}, dm(d.iso)), h("span", {}, d.lotr.map(s => s.name).join(", "))))),
    h("p", { class: "grey" }, "Karten: Straßen © OpenStreetMap-Mitwirkende, Küstenlinien Natural Earth.")];
}

// ------------------------------------------------------------ Offline und Updates
if ("serviceWorker" in navigator) {
  const had = !!navigator.serviceWorker.controller;
  navigator.serviceWorker.register("sw.js").then(r => {
    document.addEventListener("visibilitychange", () => { if (!document.hidden) r.update().catch(() => {}); });
  });
  navigator.serviceWorker.addEventListener("controllerchange", () => {
    if (had) document.getElementById("update").hidden = false;
  });
  document.querySelector("#update button").addEventListener("click", async () => { await flush(); location.reload(); });
}
start();

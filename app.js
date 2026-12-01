"use strict";
/* Прем'єри — PWA-нагадувалка про нові фільми та серіали (дані TMDB). */

const API = "https://api.themoviedb.org/3";
const IMG = "https://image.tmdb.org/t/p/";
const LS = {
  get(k, d) { try { const v = localStorage.getItem("pr_" + k); return v === null ? d : JSON.parse(v); } catch { return d; } },
  set(k, v) { localStorage.setItem("pr_" + k, JSON.stringify(v)); },
};

const S = {
  key: LS.get("key", ""),
  rating: LS.get("rating", 7),
  kinds: LS.get("kinds", "all"),        // all | movie | tv
  days: LS.get("days", 30),
  minVotes: LS.get("minVotes", 20),
  notify: LS.get("notify", false),
  genres: LS.get("genres", []),
  seasons: LS.get("seasons", "all"),     // all | new (только 1-й сезон) | cont (только 2-й сезон и далее)
  period: LS.get("period", { mode: "month" }), // month (ym: "2026-01", пусто = текущий месяц) | range (from, to)          // ключи из GENRES; пусто = все жанры
  favs: LS.get("favs", []),             // [{kind,id,title,poster,date,seen}]
  seen: LS.get("seen", {}),             // id -> время, когда новинку впервые показали
  tab: "new",
  soonKind: "movie",
};
// Жанры TMDB: у фильмов и сериалов разные id, поэтому храним оба набора.
const GENRES = [
  { k: "action", n: "Бойовик", m: [28], t: [10759] },
  { k: "adventure", n: "Пригоди", m: [12], t: [10759] },
  { k: "comedy", n: "Комедія", m: [35], t: [35] },
  { k: "drama", n: "Драма", m: [18], t: [18] },
  // У сериалов в TMDB нет жанров «Триллер» и «Ужасы», поэтому сериалы ищем по ключевым словам (kw).
  { k: "thriller", n: "Трилер", m: [53], t: [], kw: ["thriller", "psychological thriller", "crime thriller", "political thriller", "conspiracy thriller", "suspense"] },
  { k: "horror", n: "Жахи", m: [27], t: [], kw: ["horror", "supernatural horror", "psychological horror", "folk horror", "body horror", "slasher", "survival horror"] },
  { k: "scifi", n: "Фантастика", m: [878], t: [10765] },
  { k: "fantasy", n: "Фентезі", m: [14], t: [10765] },
  { k: "crime", n: "Кримінал", m: [80], t: [80] },
  { k: "mystery", n: "Детектив", m: [9648], t: [9648] },
  { k: "romance", n: "Мелодрама", m: [10749], t: [] },
  { k: "animation", n: "Мультфільм", m: [16], t: [16] },
  { k: "family", n: "Сімейний", m: [10751], t: [10751] },
  { k: "war", n: "Військовий", m: [10752], t: [10768] },
  { k: "history", n: "Історичний", m: [36], t: [] },
  { k: "documentary", n: "Документальний", m: [99], t: [99] },
  { k: "western", n: "Вестерн", m: [37], t: [37] },
];
// Набор запросов к /discover для выбранных жанров: по жанрам и (для сериалов) по ключевым словам.
async function genreQueries(kind) {
  if (!S.genres.length) return [{}];
  const sel = GENRES.filter(g => S.genres.includes(g.k));
  const qs = [];
  const ids = new Set(sel.flatMap(g => kind === "movie" ? g.m : g.t));
  if (ids.size) qs.push({ with_genres: [...ids].join("|") });
  if (kind === "tv") {
    const kw = await keywordIds(sel.flatMap(g => g.kw || []));
    if (kw.length) qs.push({ with_keywords: kw.join("|") });
  }
  return qs;
}
// id ключевых слов TMDB по их названиям (кэшируются на устройстве).
async function keywordIds(names) {
  const cache = LS.get("kwcache", {});
  let changed = false;
  for (const n of names) {
    if (cache[n]) continue;
    try {
      const d = await tmdb("/search/keyword", { query: n });
      cache[n] = (d.results || []).filter(r => (r.name || "").toLowerCase() === n).map(r => r.id);
      changed = true;
    } catch (e) { if (e.message === "NO_KEY" || e.message === "BAD_KEY") throw e; }
  }
  if (changed) LS.set("kwcache", cache);
  return [...new Set(names.flatMap(n => cache[n] || []))];
}
const genreNames = () => GENRES.filter(g => S.genres.includes(g.k)).map(g => g.n.toLowerCase()).join(", ");
// Старый режим «последние N дней» убран: переводим на «Месяц» (текущий).
if (S.period.mode !== "month" && S.period.mode !== "range") S.period = { ...S.period, mode: "month" };
const curYM = () => { const d = new Date(); return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}`; };
const save = (...keys) => keys.forEach(k => LS.set(k, S[k]));

const $ = s => document.querySelector(s);
const esc = s => String(s ?? "").replace(/[&<>"']/g, c => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
const iso = d => d.toISOString().slice(0, 10);
const addDays = n => { const d = new Date(); d.setDate(d.getDate() + n); return d; };
const fmtDate = s => s ? new Date(s + "T00:00:00").toLocaleDateString("uk-UA", { day: "numeric", month: "long", year: "numeric" }) : "дата невідома";

function toast(msg, ms = 2500) {
  const t = $("#toast"); t.textContent = msg; t.hidden = false;
  clearTimeout(toast._t); toast._t = setTimeout(() => (t.hidden = true), ms);
}

// ---------- TMDB ----------
async function tmdb(path, params = {}) {
  if (!S.key) throw new Error("NO_KEY");
  const u = new URL(API + path);
  const headers = {};
  if (S.key.startsWith("eyJ")) headers.Authorization = "Bearer " + S.key; else u.searchParams.set("api_key", S.key);
  u.searchParams.set("language", "uk-UA");
  for (const [k, v] of Object.entries(params)) if (v !== undefined && v !== null && v !== "") u.searchParams.set(k, v);
  const r = await fetch(u, { headers });
  if (r.status === 401) throw new Error("BAD_KEY");
  if (!r.ok) throw new Error("HTTP " + r.status);
  return r.json();
}

const norm = (x, kind) => ({
  kind: kind || x.media_type,
  id: x.id,
  title: x.title || x.name,
  date: x.release_date || x.first_air_date || "",
  vote: x.vote_average || 0,
  votes: x.vote_count || 0,
  poster: x.poster_path,
  backdrop: x.backdrop_path,
  overview: x.overview,
  lang: x.original_language || "",
  countries: x.origin_country || [],
});

// Российские, турецкие и азиатские: по языку оригинала и стране производства.
const EXCL_LANGS = new Set(["ru", "tr", "ja", "ko", "zh", "cn", "th", "hi", "ta", "te", "ml", "kn", "bn", "mr", "pa", "gu", "ur", "id", "ms", "vi", "tl", "km", "lo", "my", "mn", "ne", "si", "kk", "uz", "ky", "tg"]);
const EXCL_COUNTRIES = new Set(["RU", "TR", "JP", "KR", "KP", "CN", "TW", "HK", "MO", "TH", "IN", "ID", "MY", "PH", "VN", "SG", "KH", "LA", "MM", "MN", "NP", "BD", "LK", "PK", "KZ", "UZ", "KG", "TJ", "TM", "BT", "BN", "TL", "MV", "AF"]);
// Российские, турецкие и азиатские фильмы и сериалы не показываются нигде.
const allowed = it => !(EXCL_LANGS.has(it.lang) || it.countries.some(c => EXCL_COUNTRIES.has(c)));

async function discover(kind, from, to, withRating, pages = 3) {
  const dateField = kind === "movie" ? "primary_release_date" : "first_air_date";
  const base = {
    [dateField + ".gte"]: from, [dateField + ".lte"]: to,
    sort_by: "popularity.desc", include_adult: "false",
  };
  if (withRating) { base["vote_average.gte"] = S.rating; base["vote_count.gte"] = S.minVotes; }
  const out = [], seen = new Set();
  for (const q of await genreQueries(kind)) {
    for (let p = 1; p <= pages; p++) {
      const d = await tmdb("/discover/" + kind, { ...base, ...q, page: p });
      for (const it of d.results.map(x => norm(x, kind)).filter(allowed))
        if (!seen.has(it.id)) { seen.add(it.id); out.push(it); }
      if (p >= d.total_pages) break;
    }
  }
  if (kind === "tv") {
    const conts = S.seasons === "new" ? [] : await newSeasons(from, to, withRating, seen);
    return S.seasons === "cont" ? conts : out.concat(conts);
  }
  return out;
}

// Новые сезоны (2-й и дальше) уже идущих сериалов, премьера которых попала в период.
const seasonCache = new Map(); // id сериала -> { t, seasons }
async function showSeasons(id) {
  const c = seasonCache.get(id);
  if (c && Date.now() - c.t < 6 * 3600e3) return c.seasons;
  const d = await tmdb(`/tv/${id}`);
  const seasons = (d.seasons || []).filter(x => x.season_number >= 1).map(x => ({ n: x.season_number, date: x.air_date || "", poster: x.poster_path }));
  seasonCache.set(id, { t: Date.now(), seasons });
  return seasons;
}
async function newSeasons(from, to, withRating, skipIds) {
  const base = { "air_date.gte": from, "air_date.lte": to, sort_by: "popularity.desc", include_adult: "false" };
  if (withRating) { base["vote_average.gte"] = S.rating; base["vote_count.gte"] = S.minVotes; }
  const cands = [], seen = new Set(skipIds);
  for (const q of await genreQueries("tv")) {
    for (let p = 1; p <= 2; p++) {
      const d = await tmdb("/discover/tv", { ...base, ...q, page: p });
      for (const it of d.results.map(x => norm(x, "tv")).filter(allowed))
        if (!seen.has(it.id) && it.date && it.date < from) { seen.add(it.id); cands.push(it); }
      if (p >= d.total_pages) break;
    }
  }
  const out = [];
  // Проверяем сериалы пачками по 8, чтобы не перегружать TMDB.
  for (let i = 0; i < cands.length; i += 8) {
    await Promise.all(cands.slice(i, i + 8).map(async it => {
      try {
        const ss = (await showSeasons(it.id)).filter(x => x.n >= 2 && x.date >= from && x.date <= to);
        for (const sn of ss) out.push({ ...it, season: sn.n, date: sn.date, poster: sn.poster || it.poster });
      } catch {}
    }));
  }
  return out;
}
const itemKey = it => it.kind + it.id + (it.season ? "s" + it.season : "");

const MONTHS_IN = ["січні", "лютому", "березні", "квітні", "травні", "червні", "липні", "серпні", "вересні", "жовтні", "листопаді", "грудні"];
const MONTHS = ["січень", "лютий", "березень", "квітень", "травень", "червень", "липень", "серпень", "вересень", "жовтень", "листопад", "грудень"];
// Диапазон дат для экрана «Новинки» по выбранному периоду.
function periodRange() {
  const p = S.period;
  if (p.mode === "range" && p.from && p.to) return p.from <= p.to ? [p.from, p.to] : [p.to, p.from];
  const ym = p.ym || curYM();
  const [y, m] = ym.split("-").map(Number);
  const last = new Date(y, m, 0).getDate();
  return [`${ym}-01`, `${ym}-${String(last).padStart(2, "0")}`];
}
function periodLabel() {
  const p = S.period;
  if (p.mode === "range" && p.from && p.to) { const [a, b] = periodRange(); return `з ${fmtDate(a)} по ${fmtDate(b)}`; }
  const [y, m] = (p.ym || curYM()).split("-"); return `у ${MONTHS_IN[+m - 1]} ${y}`;
}

async function freshReleases(range) {
  const [from, to] = range || [iso(addDays(-S.days)), iso(new Date())];
  const kinds = S.kinds === "all" ? ["movie", "tv"] : [S.kinds];
  const lists = await Promise.all(kinds.map(k => discover(k, from, to, true)));
  return lists.flat().sort((a, b) => b.vote - a.vote);
}

// ---------- карточки ----------
function card(it, opts = {}) {
  const img = it.poster ? `<img loading="lazy" src="${IMG}w342${it.poster}" alt="">` : `<div class="noimg">${it.kind === "tv" ? "📺" : "🎬"}</div>`;
  const rate = it.vote ? `<div class="rate ${it.vote >= S.rating ? "hi" : ""}">★ ${it.vote.toFixed(1)}</div>` : "";
  const badge = opts.isNew ? `<div class="new">NEW</div>` : `<div class="kind">${it.kind === "tv" ? "📺" : "🎬"}</div>`;
  return `<div class="card" data-kind="${it.kind}" data-id="${it.id}">${img}${rate}${badge}
    <div class="meta"><div class="t">${esc(it.title)}</div>${it.season ? `<div class="season">Сезон ${it.season}</div>` : ""}<div class="d">${opts.sub ?? fmtDate(it.date)}</div></div></div>`;
}
function grid(items, opts) { return `<div class="grid">${items.map(i => card(i, typeof opts === "function" ? opts(i) : opts)).join("")}</div>`; }
const spinner = () => `<div class="spin">Завантаження…</div>`;

function errorView(e) {
  if (e.message === "NO_KEY") return `<div class="empty"><b>Потрібен ключ TMDB</b><br><br>Відкрийте «Налаштування» і вставте безкоштовний ключ API з themoviedb.org.<br><br><button class="btn" onclick="go('settings')">Відкрити налаштування</button></div>`;
  if (e.message === "BAD_KEY") return `<div class="empty"><b>Ключ TMDB не підійшов</b><br><br>Перевірте його в «Налаштуваннях».</div>`;
  return `<div class="empty"><b>Не вдалося завантажити дані</b><br><br>${esc(e.message)}<br>Перевірте інтернет. Якщо TMDB не відкривається у вашого провайдера, може знадобитися VPN.</div>`;
}

// ---------- фильтр по датам ----------
// Переключатель сезонов для сериалов.
function seasonSeg() {
  const b = (k, t) => `<button data-ss="${k}" class="${S.seasons === k ? "on" : ""}">${t}</button>`;
  return `<div class="seg">${b("all", "Усі сезони")}${b("new", "🆕 Нові серіали")}${b("cont", "Продовження (2+ сезон)")}</div>`;
}
function periodBar(withKinds = true) {
  const p = S.period, now = new Date();
  const [cy, cm] = (p.ym || `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, "0")}`).split("-");
  const years = []; for (let y = now.getFullYear() + 1; y >= 1990; y--) years.push(y);
  const btn = (k, t) => `<button data-pm="${k}" class="${p.mode === k ? "on" : ""}">${t}</button>`;
  const kbtn = (k, t) => `<button data-kk="${k}" class="${S.kinds === k ? "on" : ""}">${t}</button>`;
  let extra = "";
  if (p.mode === "month") extra = `<div class="row" style="margin-bottom:12px">
      <select id="pmMonth">${MONTHS.map((n, i) => `<option value="${String(i + 1).padStart(2, "0")}" ${+cm === i + 1 ? "selected" : ""}>${n[0].toUpperCase() + n.slice(1)}</option>`).join("")}</select>
      <select id="pmYear">${years.map(y => `<option ${+cy === y ? "selected" : ""}>${y}</option>`).join("")}</select></div>`;
  if (p.mode === "range") extra = `<div class="row" style="margin-bottom:12px">
      <input type="date" id="pmFrom" value="${p.from || iso(addDays(-30))}"><span style="color:var(--muted)">–</span><input type="date" id="pmTo" value="${p.to || iso(new Date())}"></div>`;
  return `<div class="seg">${btn("month", "📅 Місяць")}${btn("range", "Період")}</div>${extra}
    ${withKinds ? `<div class="seg">${kbtn("all", "Усе")}${kbtn("movie", "🎬 Фільми")}${kbtn("tv", "📺 Серіали")}</div>` + (S.kinds !== "movie" ? seasonSeg() : "") : ""}`;
}
// Обработчики фильтра периода повешены на весь экран один раз (делегирование),
// поэтому продолжают работать после любой перерисовки.
function setPeriod(np) { S.period = np; save("period"); render(S.tab === "settings"); }
function onPeriodClick(e) {
  const pm = e.target.closest("[data-pm]");
  if (pm) {
    const m = pm.dataset.pm, now = new Date();
    if (m === "month") setPeriod({ ...S.period, mode: "month" });
    else if (m === "range") setPeriod({ ...S.period, mode: "range", from: S.period.from || iso(addDays(-30)), to: S.period.to || iso(now) });
    return true;
  }
  const ss = e.target.closest("[data-ss]");
  if (ss) { S.seasons = ss.dataset.ss; save("seasons"); render(S.tab === "settings"); return true; }
  const kk = e.target.closest("[data-kk]");
  if (kk) { S.kinds = kk.dataset.kk; save("kinds"); render(); return true; }
  const sk = e.target.closest("[data-sk]");
  if (sk) { S.soonKind = sk.dataset.sk; render(); return true; }
  return false;
}
function onPeriodChange(e) {
  const id = e.target.id;
  if (id === "pmMonth" || id === "pmYear") {
    setPeriod({ ...S.period, mode: "month", ym: `${$("#pmYear").value}-${$("#pmMonth").value}` });
  } else if (id === "pmFrom" || id === "pmTo") {
    const f = $("#pmFrom").value, t = $("#pmTo").value;
    if (f && t) setPeriod({ ...S.period, mode: "range", from: f, to: t });
  }
}

// ---------- экраны ----------
const views = {
  async new(v) {
    $("#title").textContent = "Новинки";
    $("#sub").textContent = `Вийшли ${periodLabel()} · оцінка від ${S.rating}` + (S.genres.length ? ` · ${genreNames()}` : "");
    const bar = periodBar();
    v.innerHTML = installHint() + bar + spinner();
    const seq = S.seq;
    const items = await freshReleases(periodRange());
    if (isStale(seq)) return;
    const now = Date.now();
    const freshIds = new Set();
    for (const it of items) {
      const k = itemKey(it);
      if (!S.seen[k]) { S.seen[k] = now; freshIds.add(k); }
      else if (now - S.seen[k] < 24 * 3600e3) freshIds.add(k);  // отмечаем как NEW сутки
    }
    save("seen");
    setBadge(0);
    v.innerHTML = installHint() + bar + (items.length
      ? grid(items, i => ({ isNew: freshIds.has(itemKey(i)) }))
      : `<div class="empty">Нічого не знайшлося, що вийшло ${periodLabel()}, з оцінкою від <b>${S.rating}</b>${S.genres.length ? ` у жанрах: ${genreNames()}` : ""}.<br><br>Спробуйте знизити поріг або вибрати інші жанри в налаштуваннях.</div>`);
  },

  async soon(v) {
    $("#title").textContent = "Незабаром вийде";
    $("#sub").textContent = "Найближчі 2 місяці" + (S.genres.length ? ` · ${genreNames()}` : " · додайте в обране, щоб отримати нагадування");
    const seg = `<div class="seg"><button data-sk="movie" class="${S.soonKind === "movie" ? "on" : ""}">🎬 Фільми</button><button data-sk="tv" class="${S.soonKind === "tv" ? "on" : ""}">📺 Серіали</button></div>`;
    const segAll = seg + (S.soonKind === "tv" ? seasonSeg() : "");
    v.innerHTML = segAll + spinner();
    const seq = S.seq;
    const items = await discover(S.soonKind, iso(addDays(1)), iso(addDays(60)), false, 3);
    if (isStale(seq)) return;
    items.sort((a, b) => a.date.localeCompare(b.date));
    v.innerHTML = segAll + (items.length ? grid(items, {}) : `<div class="empty">Нічого не знайдено.</div>`);
  },

  async search(v) {
    $("#title").textContent = "Пошук";
    $("#sub").textContent = "Фільми та серіали";
    v.innerHTML = `<input type="search" id="q" placeholder="Назва фільму або серіалу" autocomplete="off"><div id="res" style="margin-top:12px"></div>`;
    const q = $("#q"), res = $("#res");
    q.value = S.lastQuery || "";
    let t;
    const run = async () => {
      const text = q.value.trim(); S.lastQuery = text;
      if (text.length < 2) { res.innerHTML = `<div class="empty">Почніть вводити назву.</div>`; return; }
      res.innerHTML = spinner();
      try {
        const d = await tmdb("/search/multi", { query: text, include_adult: "false" });
        const items = d.results.filter(x => x.media_type === "movie" || x.media_type === "tv").map(x => norm(x)).filter(allowed);
        res.innerHTML = items.length ? grid(items, {}) : `<div class="empty">Нічого не знайшлося.</div>`;
      } catch (e) { res.innerHTML = errorView(e); }
    };
    q.oninput = () => { clearTimeout(t); t = setTimeout(run, 350); };
    run();
  },

  async fav(v) {
    $("#title").textContent = "Обране";
    $("#sub").textContent = "Нагадаю, коли вийде фільм або нова серія";
    if (!S.favs.length) {
      v.innerHTML = `<div class="empty">Тут поки порожньо.<br><br>Відкрийте будь-який фільм або серіал і натисніть <b>«Нагадати про вихід»</b>.</div>`;
      return;
    }
    const today = iso(new Date());
    const upcoming = S.favs.filter(f => f.date && f.date > today).sort((a, b) => a.date.localeCompare(b.date));
    const released = S.favs.filter(f => !(f.date && f.date > today));
    const sub = f => f.next ? `Наступна серія: ${fmtDate(f.next)}` : (f.date > today ? `Вийде ${fmtDate(f.date)}` : fmtDate(f.date));
    v.innerHTML =
      (upcoming.length ? `<div class="section-h">Чекаємо</div>` + grid(upcoming, f => ({ sub: sub(f) })) : "") +
      (released.length ? `<div class="section-h">Уже вийшло</div>` + grid(released, f => ({ sub: sub(f) })) : "");
  },

  async settings(v) {
    $("#title").textContent = "Налаштування";
    $("#sub").textContent = "";
    const perm = "Notification" in window ? Notification.permission : "unsupported";
    v.innerHTML = `
      <div class="field">
        <label>Мінімальна оцінка</label>
        <div class="big" id="rv">${S.rating.toFixed(1)}</div>
        <input type="range" id="rating" min="5" max="9.5" step="0.1" value="${S.rating}">
        <div class="hint">Показую та нагадую лише про новинки з оцінкою TMDB не нижче за цю.</div>
      </div>
      <div class="field">
        <label>Що показувати</label>
        <div class="seg" id="kinds">
          <button data-k="all">Усе</button><button data-k="movie">🎬 Фільми</button><button data-k="tv">📺 Серіали</button>
        </div>
      </div>
      <div class="field">
        <label>Жанри</label>
        <div class="chips" id="genres" style="display:flex;flex-wrap:wrap;gap:6px">${GENRES.map(g => `<button class="gchip" data-g="${g.k}">${g.n}</button>`).join("")}</div>
        <div class="hint">Позначте жанри, які вас цікавлять. Якщо нічого не позначено, показую всі жанри. <a href="#" id="gclear">Скинути</a></div>
      </div>
      <div class="field">
        <label>Сезони серіалів</label>
        ${seasonSeg()}
        <div class="hint">«Нові серіали» — лише прем'єри (1-й сезон). «Продовження» — лише 2-й, 3-й і наступні сезони серіалів, що вже йдуть. На фільми не впливає.</div>
      </div>
      <div class="field">
        <label>Період для «Новинок»</label>
        ${periodBar(false)}
        <div class="hint">За замовчуванням — поточний місяць. «Місяць» — усе, що вийшло у вибраному місяці. «Період» — власні дати «з» і «по», наприклад з 1 січня по 1 лютого.</div>
      </div>
      <div class="field">
        <label>Мінімум голосів</label>
        <select id="minVotes">${[5, 20, 50, 100, 300].map(d => `<option value="${d}" ${d === S.minVotes ? "selected" : ""}>${d}</option>`).join("")}</select>
        <div class="hint">У свіжих релізів мало оцінок. Цей фільтр відсікає випадкові «10 з 10» від кількох глядачів.</div>
      </div>
      <div class="field">
        <label>Сповіщення</label>
        <button class="btn ${S.notify && perm === "granted" ? "ghost" : ""}" id="notif">${S.notify && perm === "granted" ? "Увімкнено ✓" : "Увімкнути сповіщення"}</button>
        <div class="hint">Застосунок перевіряє новинки під час кожного відкриття і раз на 30 хвилин, поки він відкритий. ${perm === "unsupported" ? "<br><b>На цьому пристрої сповіщення недоступні.</b> На iPhone спершу додайте застосунок на екран «Додому»." : ""}</div>
      </div>
      <div class="field">
        <label>Ключ TMDB API</label>
        <input type="text" id="key" placeholder="Вставте ключ" value="${esc(S.key)}" autocomplete="off" autocapitalize="off" spellcheck="false">
        <div class="hint">Безкоштовно: зареєструйтеся на <a href="https://www.themoviedb.org/signup" target="_blank" rel="noopener">themoviedb.org</a>, потім <a href="https://www.themoviedb.org/settings/api" target="_blank" rel="noopener">Settings → API</a>. Підходить «API Key» або «API Read Access Token». Ключ зберігається лише на цьому пристрої.</div>
        <div class="row" style="margin-top:10px"><button class="btn" id="saveKey">Зберегти ключ</button></div>
      </div>
      <div class="hint" style="color:var(--muted);font-size:12px;text-align:center;margin:20px 0">Дані про фільми: TMDB. Цей продукт використовує API TMDB, але не схвалений і не сертифікований TMDB.</div>`;

    const r = $("#rating");
    r.oninput = () => { $("#rv").textContent = (+r.value).toFixed(1); };
    r.onchange = () => { S.rating = +r.value; save("rating"); toast(`Поріг: ${S.rating.toFixed(1)}`); };
    const kb = v.querySelectorAll("[data-k]");
    const mark = () => kb.forEach(b => b.classList.toggle("on", b.dataset.k === S.kinds));
    mark();
    kb.forEach(b => b.onclick = () => { S.kinds = b.dataset.k; save("kinds"); mark(); });
    const gb = v.querySelectorAll("[data-g]");
    const gmark = () => gb.forEach(b => b.classList.toggle("on", S.genres.includes(b.dataset.g)));
    gmark();
    gb.forEach(b => b.onclick = () => {
      const k = b.dataset.g;
      S.genres = S.genres.includes(k) ? S.genres.filter(x => x !== k) : [...S.genres, k];
      save("genres"); gmark();
    });
    $("#gclear").onclick = e => { e.preventDefault(); S.genres = []; save("genres"); gmark(); toast("Показую всі жанри"); };
    $("#minVotes").onchange = e => { S.minVotes = +e.target.value; save("minVotes"); };
    $("#saveKey").onclick = async () => {
      S.key = $("#key").value.trim(); save("key");
      try { await tmdb("/configuration"); toast("Ключ працює ✓"); } catch (e) { toast(e.message === "BAD_KEY" ? "Ключ не підійшов" : "Не вдалося перевірити ключ: " + e.message, 4000); }
    };
    $("#notif").onclick = async () => {
      if (!("Notification" in window)) { toast("Сповіщення не підтримуються на цьому пристрої"); return; }
      const p = await Notification.requestPermission();
      S.notify = p === "granted"; save("notify");
      toast(S.notify ? "Сповіщення увімкнено" : "Сповіщення заборонені в налаштуваннях браузера");
      render();
    };
  },
};

function installHint() {
  const standalone = matchMedia("(display-mode: standalone)").matches || navigator.standalone;
  if (standalone || LS.get("hideInstall", false)) return "";
  const ios = /iphone|ipad|ipod/i.test(navigator.userAgent);
  return `<div class="install">📲 <b>Встановіть як застосунок:</b> ${ios ? "у Safari натисніть «Поділитися» → «На екран „Додому“»" : "у меню браузера виберіть «Встановити застосунок» або «Додати на головний екран»"}.
    <a href="#" style="color:var(--muted);float:right" onclick="localStorage.setItem('pr_hideInstall','true');this.parentNode.remove();return false">сховати</a></div>`;
}

// ---------- карточка фильма ----------
const TRAILER_LANG = { uk: "українською", ru: "російською", en: "англійською" };
// Трейлер: сначала украинский, потом русский, потом английский; трейлер важнее тизера.
function pickTrailer(videos) {
  const yt = (videos || []).filter(v => v.site === "YouTube" && v.key);
  const typeRank = v => ({ Trailer: 0, Teaser: 1 }[v.type] ?? 2);
  for (const lang of ["uk", "ru", "en"]) {
    const list = yt.filter(v => v.iso_639_1 === lang).sort((a, b) => typeRank(a) - typeRank(b) || (b.official === true) - (a.official === true));
    if (list.length && typeRank(list[0]) < 2) return list[0];
  }
  return null;
}
async function openDetails(kind, id) {
  const sheet = $("#sheet"), body = $("#sheet-body");
  sheet.hidden = false; body.innerHTML = spinner();
  try {
    const d = await tmdb(`/${kind}/${id}`, { append_to_response: "videos", include_video_language: "uk,ru,en" });
    const it = norm(d, kind);
    // Немає українського опису: беремо англійський.
    if (!it.overview) { try { it.overview = (await tmdb(`/${kind}/${id}`, { language: "en-US" })).overview; } catch {} }
    let videos = d.videos?.results || [];
    // У серіалів трейлери часто прив'язані до сезону (і українські теж): додаємо відео останнього сезону.
    if (kind === "tv" && d.number_of_seasons && !videos.some(v => v.iso_639_1 === "uk" && v.site === "YouTube")) {
      try {
        const sv = await tmdb(`/tv/${id}/season/${d.number_of_seasons}/videos`, { include_video_language: "uk,ru,en" });
        videos = (sv.results || []).concat(videos);
      } catch {}
    }
    const trailer = pickTrailer(videos);
    // Якщо в TMDB немає українського трейлера, пропонуємо пошук на YouTube.
    const ukSearch = (!trailer || trailer.iso_639_1 !== "uk")
      ? "https://www.youtube.com/results?search_query=" + encodeURIComponent(`${it.title} ${kind === "tv" ? "серіал" : ""} трейлер українською`.replace(/\s+/g, " "))
      : "";
    const isFav = S.favs.some(f => f.kind === kind && f.id === id);
    const next = d.next_episode_to_air?.air_date;
    const facts = [
      kind === "tv" ? "Серіал" : "Фільм",
      fmtDate(it.date),
      d.runtime ? `${d.runtime} хв` : "",
      kind === "tv" && d.number_of_seasons ? `${d.number_of_seasons} сез.` : "",
    ].filter(Boolean).join(" · ");
    body.innerHTML = `
      <button class="close" onclick="closeSheet()">✕</button>
      ${trailer
        ? `<div class="player"><iframe src="https://www.youtube-nocookie.com/embed/${encodeURIComponent(trailer.key)}?playsinline=1&rel=0" title="Трейлер" allow="autoplay; encrypted-media; picture-in-picture; fullscreen" allowfullscreen></iframe></div>`
        : (it.backdrop ? `<img class="hero" src="${IMG}w780${it.backdrop}" alt="">` : "")}
      <div class="inner">
        ${trailer ? `<div class="facts">▶ Трейлер ${TRAILER_LANG[trailer.iso_639_1] || ""}</div>` : ""}
        <h2>${esc(it.title)}</h2>
        <div class="facts">${facts}</div>
        ${it.vote ? `<div><b style="color:${it.vote >= S.rating ? "var(--good)" : "var(--text)"}">★ ${it.vote.toFixed(1)}</b> <span style="color:var(--muted)">(${it.votes} голосів)</span></div>` : `<div style="color:var(--muted)">Оцінок поки немає</div>`}
        ${next ? `<div style="margin-top:6px">📅 Наступна серія: <b>${fmtDate(next)}</b></div>` : ""}
        <div class="chips">${(d.genres || []).map(g => `<span class="chip">${esc(g.name)}</span>`).join("")}</div>
        <div class="actions">
          <button class="btn ${isFav ? "ghost" : ""}" id="favBtn">${isFav ? "✓ В обраному" : "🔔 Нагадати про вихід"}</button>
          ${trailer ? `<a class="btn ghost" href="https://www.youtube.com/watch?v=${encodeURIComponent(trailer.key)}" target="_blank" rel="noopener">▶ В YouTube</a>` : ""}
        </div>
        ${ukSearch ? `<a class="btn ghost" style="display:block;text-align:center;text-decoration:none;margin:-4px 0 12px" href="${ukSearch}" target="_blank" rel="noopener">🇺🇦 Знайти український трейлер на YouTube</a>` : ""}
        <p>${esc(it.overview) || "<span style='color:var(--muted)'>Опису поки немає.</span>"}</p>
        <a href="https://www.themoviedb.org/${kind}/${id}" target="_blank" rel="noopener" style="color:var(--muted);font-size:13px">Відкрити на TMDB</a>
      </div>`;
    $("#favBtn").onclick = () => {
      const i = S.favs.findIndex(f => f.kind === kind && f.id === id);
      if (i >= 0) { S.favs.splice(i, 1); toast("Видалено з обраного"); }
      else {
        S.favs.push({ kind, id, title: it.title, poster: it.poster, date: it.date, vote: it.vote, next, lastEp: d.last_episode_to_air?.air_date || "", notified: it.date && it.date <= iso(new Date()) });
        toast(kind === "tv" ? "Нагадаю про нові серії" : "Нагадаю, коли вийде");
      }
      save("favs"); openDetails(kind, id); if (S.tab === "fav") render();
    };
  } catch (e) { body.innerHTML = `<button class="close" onclick="closeSheet()">✕</button>` + errorView(e); }
}
function closeSheet() { $("#sheet").hidden = true; }

// ---------- проверка новинок и уведомления ----------
function setBadge(n) { const b = $("#badge"); b.hidden = !n; b.textContent = n; }

async function notify(title, body, tag) {
  if (!S.notify || !("Notification" in window) || Notification.permission !== "granted") return;
  try {
    const reg = await navigator.serviceWorker?.getRegistration();
    if (reg) reg.showNotification(title, { body, tag, icon: "icons/icon-192.png", badge: "icons/icon-192.png" });
    else new Notification(title, { body, tag, icon: "icons/icon-192.png" });
  } catch {}
}

async function backgroundCheck() {
  if (!S.key) return;
  const today = iso(new Date());
  // 1) новинки выше порога, которых пользователь ещё не видел
  try {
    const items = await freshReleases();
    const unseen = items.filter(it => !S.seen[itemKey(it)]);
    if (S.tab !== "new") setBadge(unseen.length);
    if (unseen.length) {
      const top = unseen.slice(0, 3).map(i => `${i.title}${i.season ? ` (сезон ${i.season})` : ""} ★${i.vote.toFixed(1)}`).join(", ");
      notify(`Новинок з оцінкою від ${S.rating}: ${unseen.length}`, top, "fresh");
    }
  } catch {}
  // 2) избранное: вышел фильм или новая серия
  let changed = false;
  for (const f of S.favs) {
    try {
      if (f.kind === "movie" && !f.notified && f.date && f.date <= today) {
        notify("Вийшов фільм з обраного", f.title, "fav" + f.id); f.notified = true; changed = true;
      }
      if (f.kind === "tv") {
        const d = await tmdb(`/tv/${f.id}`);
        const last = d.last_episode_to_air?.air_date || "";
        if (last && last > (f.lastEp || "") && last <= today) {
          const ep = d.last_episode_to_air;
          notify(`Нова серія: ${f.title}`, `Сезон ${ep.season_number}, серія ${ep.episode_number}`, "tv" + f.id);
          f.lastEp = last; changed = true;
        }
        const nxt = d.next_episode_to_air?.air_date || null;
        if (nxt !== f.next) { f.next = nxt; changed = true; }
      }
    } catch {}
  }
  if (changed) save("favs");
}

// ---------- навигация ----------
let renderSeq = 0;
const isStale = seq => seq !== renderSeq; // пользователь уже переключил фильтр, старый результат не рисуем
async function render(keepScroll = false) {
  const seq = ++renderSeq; S.seq = seq;
  document.querySelectorAll(".tabs button").forEach(b => b.classList.toggle("active", b.dataset.tab === S.tab));
  const v = $("#view");
  if (!keepScroll) window.scrollTo(0, 0);
  try { await views[S.tab](v); } catch (e) { if (!isStale(seq)) v.innerHTML = errorView(e); }
}
function go(tab) { S.tab = tab; render(); }
window.go = go; window.closeSheet = closeSheet;

document.querySelectorAll(".tabs button").forEach(b => b.onclick = () => go(b.dataset.tab));
$("#view").addEventListener("change", onPeriodChange);
$("#view").addEventListener("click", e => {
  if (onPeriodClick(e)) return;
  const c = e.target.closest(".card"); if (c) openDetails(c.dataset.kind, +c.dataset.id);
});
$(".sheet-bg").onclick = closeSheet;

if ("serviceWorker" in navigator) navigator.serviceWorker.register("sw.js").catch(() => {});
if (!S.key) S.tab = "settings";
render();
backgroundCheck();
setInterval(backgroundCheck, 30 * 60e3);
document.addEventListener("visibilitychange", () => { if (document.visibilityState === "visible") backgroundCheck(); });

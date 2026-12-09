/* Life Atlas - renders window.LIFE_ATLAS (built by pipeline/build.py).
   Plain SVG + DOM, no libraries, works offline.

   Home (the start page) is a chat with Claude: ask about your life and it
   shows the answer in the graph; in the other views the chat sits at the
   bottom, to refine what you see or fix what was grouped wrongly (see
   chat.py). Below the chat: your life in chapters.

   One full-window graph in the spirit of Obsidian's graph view, plus other
   views of the same story (buttons in the corner): a Timeline, a Globe that
   puts the same dots where they happened, and a Review (of your whole life,
   or of what's selected).

   With nothing selected, the graph shows your "main nodes". By default these
   are the places you lived, linked by numbered moves; the switch in the corner
   shows cities, people, activities, trips, countries or years instead.

   Clicking a dot adds it to a selection (Berlin › Food & drinks › Jonas),
   shown at the top left. The graph then shows only what goes with the whole
   selection, and the photo panel shows exactly those photos. Each photo is
   tagged with its home, stay, trip, people, activities, country and year;
   a selection is the list of tags a photo must have.

   State lives in the URL hash, so the browser's Back button works:
     #view=map|timeline|globe & main=<kind> & f=<tag> & f=<tag> ...

   The graph is a small force simulation (repel + springs + soft anchors):
   drag dots, scroll to zoom, drag the background to pan. A dot you drop
   stays where you put it.                                                  */
(() => {
  'use strict';
  const D = window.LIFE_ATLAS;
  const $ = (id) => document.getElementById(id);
  const store = {
    get(k, d) {
      try { const v = localStorage.getItem('life-atlas:' + k); return v == null ? d : JSON.parse(v); } catch (e) { return d; }
    },
    set(k, v) { try { localStorage.setItem('life-atlas:' + k, JSON.stringify(v)); } catch (e) { /* storage off */ } },
  };
  $('btn-theme').addEventListener('click', () => {
    const t = document.documentElement.dataset.theme === 'light' ? 'dark' : 'light';
    document.documentElement.dataset.theme = t;
    store.set('theme', t);
  });
  if (!D) {
    ['graph', 'hud-right', 'hint'].forEach((id) => $(id).setAttribute('hidden', ''));
    if (location.protocol.startsWith('http') && window.LifeAtlasSetup) window.LifeAtlasSetup.open({ welcome: true });
    else $('no-data').hidden = false;  // opened as a file: the setup needs the server
    return;
  }

  // ------------------------------------------------------------ helpers
  const NS = 'http://www.w3.org/2000/svg';
  function el(tag, attrs, parent) {
    const e = document.createElementNS(NS, tag);
    for (const [k, v] of Object.entries(attrs || {})) if (v != null) e.setAttribute(k, v);
    if (parent) parent.appendChild(e);
    return e;
  }
  function txt(parent, str, attrs) {
    const t = el('text', attrs, parent);
    t.textContent = str;
    return t;
  }
  /** Shorten an SVG text node until it fits `maxPx` (measure, never clip). */
  function fit(t, maxPx) {
    let s = t.textContent;
    while (s.length > 3 && t.getComputedTextLength() > maxPx) {
      s = s.slice(0, -1);
      t.textContent = s.trimEnd() + '…';
    }
    return t;
  }
  const DAY = 864e5;
  const ms = (s) => Date.parse(s + 'T00:00:00Z');
  const fmtM = new Intl.DateTimeFormat('en', { month: 'short', year: 'numeric', timeZone: 'UTC' });
  const fmtD = new Intl.DateTimeFormat('en', { day: 'numeric', month: 'short', year: 'numeric', timeZone: 'UTC' });
  const month = (s) => fmtM.format(ms(s));
  const dayStr = (s) => fmtD.format(ms(s));
  const esc = (s) => String(s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  const num = (n) => n.toLocaleString('en');
  const plural = (n, one, many) => `${num(n)} ${n === 1 ? one : many || one + 's'}`;
  function duration(days) {
    if (days < 14) return plural(days, 'day');
    if (days < 60) return `${Math.round(days / 7)} weeks`;
    const m = Math.round(days / 30.44);
    return m < 24 ? `${m} months` : `${(days / 365.25).toFixed(1)} years`;
  }
  const span = (a, b) => (month(a) === month(b) ? month(a) : `${month(a)} – ${month(b)}`);
  const tripDates = (t) => (t.start === t.end ? dayStr(t.start) : `${dayStr(t.start)} – ${dayStr(t.end)}`);
  const names = (list, n = 3) => list.slice(0, n).map((x) => x[0]).join(', ') + (list.length > n ? ` +${list.length - n}` : '');
  const yy = (s) => `’${s.slice(2, 4)}`;
  const yrs = (p) => (p.start.slice(0, 4) === p.end.slice(0, 4) ? yy(p.start) : `${yy(p.start)}–${yy(p.end)}`);
  function hash01(s) {
    let h = 2166136261;
    for (let i = 0; i < s.length; i++) { h ^= s.charCodeAt(i); h = Math.imul(h, 16777619); }
    return (h >>> 0) / 4294967296;
  }

  const placeById = new Map(D.places.map((p) => [p.id, p]));
  const pname = (id) => placeById.get(id)?.name ?? 'Unknown';
  const pfull = (id) => {
    const p = placeById.get(id);
    if (!p) return 'Unknown';
    return p.country && !p.name.includes(p.country) ? `${p.name}, ${p.country}` : p.name;
  };
  const periodById = new Map(D.periods.map((p) => [p.id, p]));
  const T0 = ms(D.range[0]);
  const T1 = ms(D.range[1]) + DAY;
  const homeIds = [...new Set(D.periods.map((p) => p.placeId))];
  const staysOf = new Map(homeIds.map((id) => [id, D.periods.filter((p) => p.placeId === id)]));
  const daysLived = (id) => staysOf.get(id).reduce((s, p) => s + p.days, 0);
  const tripsFrom = (id) => staysOf.get(id).reduce((s, p) => s + p.tripIds.length, 0);
  const tripsByName = new Map();
  D.trips.forEach((t) => tripsByName.set(t.name, [...(tripsByName.get(t.name) || []), t]));
  const MAX_PEOPLE = 30;
  const ME = D.meta.me || null;  // Settings › People › This is me: left out of the people lists, your photos still count
  const meTag = ME ? `person:${ME}` : null;

  // ------------------------------------------------------------ tags: what a photo is about
  // home:<placeId> stay:<periodId> city:<placeId> trip:<name> person:<name> act:<label> country:<name> year:<yyyy>
  // A place lived (home, stay) is the time you lived there, trips included; a city is where a photo was taken.
  const KINDS = ['home', 'cities', 'trips', 'people', 'activities', 'countries', 'years'];
  const PREFIX = { home: 'home', cities: 'city', trips: 'trip', people: 'person', activities: 'act', countries: 'country', years: 'year' };
  const TAG_KIND = { home: 'home', stay: 'home', city: 'cities', trip: 'trips', person: 'people', act: 'activities', country: 'countries', year: 'years' };
  const LABEL = { home: 'Places lived', cities: 'Cities', trips: 'Trips', people: 'People', activities: 'Activities', countries: 'Countries', years: 'Years' };
  const MAIN_LABEL = { home: 'Places', cities: 'Cities', trips: 'Trips', people: 'People', activities: 'Activities', countries: 'Countries', years: 'Years' };
  const MAINS = KINDS;
  /** A city's name: photo places that aren't in data.js are named in photos.js. */
  const cname = (id) => placeById.get(id)?.name ?? (PH || window.LIFE_ATLAS_PHOTOS)?.places?.[id] ?? 'Unknown';
  const cfull = (id) => (placeById.has(id) ? pfull(id) : cname(id));
  const splitTag = (t) => { const i = t.indexOf(':'); return i < 0 ? ['', t] : [t.slice(0, i), t.slice(i + 1)]; };
  const kindOf = (t) => TAG_KIND[splitTag(t)[0]];
  const homeOfTag = (t) => {
    const [p, v] = splitTag(t);
    return p === 'home' ? Number(v) : p === 'stay' ? periodById.get(Number(v))?.placeId : undefined;
  };
  function labelOf(t) {
    const [p, v] = splitTag(t);
    if (p === 'home') return pname(Number(v));
    if (p === 'stay') { const s = periodById.get(Number(v)); return s ? `${pname(s.placeId)} ${yrs(s)}` : v; }
    if (p === 'city') return cname(Number(v));
    return v;
  }
  function validTag(t) {
    const [p, v] = splitTag(t);
    if (!TAG_KIND[p] || !v) return false;
    if (p === 'home') return staysOf.has(Number(v));
    if (p === 'stay') return periodById.has(Number(v));
    if (p === 'city') return /^\d+$/.test(v);
    if (p === 'year') return /^\d{4}$/.test(v);
    return true;
  }
  /** "with Jonas", "in 2023": a tag as part of a sentence about a selection. */
  function phrase(t) {
    const [p, v] = splitTag(t);
    if (p === 'home' || p === 'stay') return `while living in ${labelOf(t)}`;
    if (p === 'trip') return `on the ${v} trip${(tripsByName.get(v) || []).length > 1 ? 's' : ''}`;
    if (p === 'person') return `with ${v}`;
    if (p === 'city') return `in ${labelOf(t)}`;
    if (p === 'country' || p === 'year') return `in ${v}`;
    return v;
  }

  // ------------------------------------------------------------ tooltip
  const tip = $('tooltip');
  let dragging = false;
  function moveTipBox(e) {
    const pad = 14;
    const r = tip.getBoundingClientRect();
    let x = e.clientX + pad;
    let y = e.clientY + pad;
    if (x + r.width > innerWidth - 8) x = e.clientX - r.width - pad;
    if (y + r.height > innerHeight - 8) y = e.clientY - r.height - pad;
    tip.style.transform = `translate(${Math.max(4, x)}px, ${Math.max(4, y)}px)`;
  }
  function tipOn(node, html) {
    node.addEventListener('mouseenter', (e) => { if (dragging) return; tip.innerHTML = html(); tip.hidden = false; moveTipBox(e); });
    node.addEventListener('mousemove', (e) => { if (!tip.hidden) moveTipBox(e); });
    node.addEventListener('mouseleave', () => { tip.hidden = true; });
  }
  const muted = (s) => `<br><span class="muted">${s}</span>`;
  const periodTip = (p, act = 'click to open') => `<b>${esc(pfull(p.placeId))}</b><br>${span(p.start, p.end)} · ${duration(p.days)}`
    + muted(`Photos on ${plural(p.photoDays, 'day')} · ${plural(p.tripIds.length, 'trip')} · ${act}`);
  function tripTip(t) {
    const route = t.placeIds.length > 1 ? `<br>${t.placeIds.map((id) => esc(pname(id))).join(' → ')}` : '';
    const ppl = t.people.filter((x) => x[0] !== ME);
    const who = ppl.length ? `<br>With ${esc(names(ppl))}` : '';
    const act = t.activities.length ? `<br>${esc(t.activities.map((a) => a[0]).join(', '))}` : '';
    return `<b>${esc(t.name)}</b><br><span class="muted">${tripDates(t)} · ${duration(t.days)} · from ${esc(pname(t.baseId))}</span>${route}${who}${act}`;
  }
  const tripLines = (trips) => trips.slice(0, 5).map((t) => `<br>${tripDates(t)} <span class="muted">(${duration(t.days)} · from ${esc(pname(t.baseId))})</span>`).join('')
    + (trips.length > 5 ? muted(`+${trips.length - 5} more`) : '');
  const stayLines = (id) => staysOf.get(id).map((p) => `<br>${span(p.start, p.end)} <span class="muted">(${duration(p.days)})</span>`).join('');
  const moveTip = (mv) => `<b>Move ${mv.n}</b><br>${esc(pname(mv.from))} → ${esc(pname(mv.to))}${muted(`${dayStr(mv.date)} · click to open`)}`;
  /** A dot's tooltip: what it is, then how many photos of the current selection it has. */
  function tagTip(t, s) {
    const [p, v] = splitTag(t);
    const extra = p === 'trip' ? tripLines(tripsByName.get(v) || []) : p === 'home' ? stayLines(Number(v))
      : p === 'city' ? muted(staysOf.has(Number(v)) ? 'Photos taken here, also after you moved away' : 'Photos taken here') : '';
    const count = s ? muted(`${plural(s.n, 'photo')} on ${plural(s.days, 'day')} · ${span(s.first, s.last)}`) : '';
    const title = p === 'home' ? pfull(Number(v)) : p === 'city' ? cfull(Number(v)) : labelOf(t);
    return `<b>${esc(title)}</b>${extra}${count}`;
  }
  function activitiesNote() {
    const L = D.meta.labels || {};
    if (L.source === 'vision' || L.source === 'mobilenet') return `Activities recognized on this computer in ${num(L.photos)} photos.`;
    if (L.source === 'demo') return 'Demo activities are made up.';
    if (L.source === 'file') return 'Activities from your labels file.';
    return 'Only skiing and hiking (from altitude). Turn on “Recognize activities” in Settings › Photos › Change photos for more.';
  }

  // ------------------------------------------------------------ state (URL hash)
  function readState() {
    const q = new URLSearchParams(location.hash.slice(1));
    let asked = q.get('view') || (location.hash.length > 1 ? null : store.get('start-view', 'home'));
    if (asked === 'story' || asked === 'memoir') asked = q.has('view') ? 'review' : 'home';  // the old Story page lives on in Review
    const life = asked === 'stats';  // the old Stats page: now the review of your whole life
    if (life) asked = 'review';
    const view = ['home', 'timeline', 'globe', 'review'].includes(asked) ? asked : 'map';
    const page = view === 'home' || life;  // a page without a selection
    const main = MAINS.includes(q.get('main')) ? q.get('main') : 'home';
    let path = q.getAll('f').filter(validTag);
    if (!path.length && q.has('place')) {  // links from before there were selections
      const stay = Number(q.get('stay'));
      if (q.has('stay') && periodById.has(stay)) path = [`stay:${stay}`];
      else if (staysOf.has(Number(q.get('place')))) path = [`home:${q.get('place')}`];
    }
    // the kinds of dots Claude picked for what it showed ("dots=trips"); none: your own switches
    const dots = q.has('dots') && !page ? q.get('dots').split(',').filter((k) => KINDS.includes(k)) : null;
    // a second selection to compare with ("c=person:Lena"): two rows in the timeline
    const cmp = view === 'timeline' ? [...new Set(q.getAll('c').filter(validTag))] : [];
    return { view, main, path: page ? [] : [...new Set(path)], dots, cmp: cmp.length ? cmp : null };
  }
  let state = readState();
  let wantPhotos = false;
  let nextDrawer = null;  // a photo panel to open with the next view ("photos of dogs", from the chat)
  function go(patch, photos = false) {
    const s = { ...state, ...patch };
    const page = s.view === 'home';
    if (page) s.path = [];  // home starts fresh: no selection
    // Claude's choice of dots goes with what it showed: selecting something else brings your own switches back
    const moved = s.main !== state.main || s.path.length !== state.path.length || s.path.some((t, i) => t !== state.path[i]);
    if (page || (moved && !('dots' in patch))) s.dots = null;
    if (s.view !== 'timeline' || (moved && !('cmp' in patch))) s.cmp = null;  // a comparison lives in the timeline
    const q = new URLSearchParams({ view: s.view });
    if (s.main !== 'home') q.set('main', s.main);
    s.path.forEach((t) => q.append('f', t));
    if (s.dots) q.set('dots', s.dots.join(','));
    (s.cmp || []).forEach((t) => q.append('c', t));
    const hash = '#' + q.toString();
    wantPhotos = photos;
    if (hash === location.hash) onHash();
    else location.hash = hash;
  }
  function onHash() {
    if (RP.on) rpStop(false);  // a new selection or view ends the replay
    const next = readState();
    if (next.view !== 'globe') RP.want = false;
    const swap = next.view !== state.view
      || (next.main !== state.main && !next.path.length && !state.path.length && (next.view === 'map' || next.view === 'globe'));
    smoothly(swap, () => {
      state = next;
      const keep = !$('drawer').hidden && drawerMode === 'path';
      if (nextDrawer) { const s = nextDrawer; nextDrawer = null; showDrawer(s); } else if (state.path.length && (wantPhotos || keep)) openPhotos(); else closeDrawer(false);
      wantPhotos = false;
      render();
    });
  }
  /** Run fn (it changes what's on screen) with a short cross-fade, where the browser can and motion is welcome. */
  let viewMove = null;  // the view transition under way, if any
  function smoothly(on, fn) {
    const calm = matchMedia('(prefers-reduced-motion: reduce)').matches;
    if (on && !calm && document.startViewTransition && document.visibilityState === 'visible') {
      const vt = document.startViewTransition(fn);
      viewMove = vt;
      vt.ready.catch(() => {});  // skipped by a quicker click: fine
      vt.finished.catch(() => {}).finally(() => { if (viewMove === vt) viewMove = null; });
      return;
    }
    fn();
    if (on && !calm) {  // older browsers: fade the new view in
      const v = { map: svg, home: $('home-view'), timeline: $('timeline-view'), globe: $('globe-view'), review: $('stats-view') }[state.view];
      if (!v) return;
      v.classList.remove('view-in');
      void v.getBoundingClientRect();
      v.classList.add('view-in');
    }
  }
  addEventListener('hashchange', onHash);
  /** Click a dot: add it to the selection and show the photos of the whole selection. */
  function refine(t) {
    const i = state.path.indexOf(t);
    go({ view: state.view === 'globe' ? 'globe' : 'map', path: i >= 0 ? state.path.slice(0, i + 1) : [...state.path, t] }, true);
  }
  const backTo = (i) => go({ path: state.path.slice(0, i + 1) });
  function openPeriod(periodId) {
    const p = periodById.get(periodId);
    go({ view: 'map', path: [staysOf.get(p.placeId).length > 1 ? `stay:${p.id}` : `home:${p.placeId}`] });
  }
  addEventListener('keydown', (e) => {
    if (PREFS.open) {
      if (e.key === 'Escape') { e.preventDefault(); if (PREFS.edit) { PREFS.edit = null; renderPrefs(); } else closePrefs(); }
      else if (e.key === 'Tab') {  // keep focus inside the dialog
        const f = [...$('prefs').querySelectorAll('button:not([disabled]), input, select, summary, [tabindex="0"]')].filter((x) => x.offsetParent);
        const i = f.indexOf(document.activeElement);
        if (e.shiftKey && i <= 0) { e.preventDefault(); f[f.length - 1]?.focus(); }
        else if (!e.shiftKey && i === f.length - 1) { e.preventDefault(); f[0]?.focus(); }
      }
      return;
    }
    if (!$('lightbox').hidden) {
      if (e.target.closest && e.target.closest('#face-form')) {  // typing a name
        if (e.key === 'Escape') { e.preventDefault(); hideFaceForm(); }
        return;
      }
      if (e.key === 'Escape') { if (!$('face-form').hidden) hideFaceForm(); else closeLightbox(); }
      else if (e.key === 'ArrowLeft') stepLightbox(-1);
      else if (e.key === 'ArrowRight') stepLightbox(1);
      else if (e.key === 'f' || e.key === 'F') setShowFaces(!showFaces);
      return;
    }
    if (e.target.closest && e.target.closest('#chat')) {  // typing in the chat: Esc folds the dock's conversation away
      if (e.key === 'Escape') {
        if ($('chat').classList.contains('dock') && !chat.folded && $('chat').classList.contains('has-items')) setFolded(true);
        else e.target.blur();
      }
      return;
    }
    if (e.target.closest && e.target.closest('#note-box, .note-card, #mem-rec')) {  // writing a memory: Esc is done (and saves)
      if (e.key === 'Escape') { e.preventDefault(); e.target.blur(); }
      return;
    }
    if (state.view === 'globe' && !$('replay').hidden) {
      const field = e.target.closest && e.target.closest('input, select, textarea, [role="slider"]');
      const own = e.target.closest && (e.target.closest('#replay') || !e.target.closest('button'));  // Space on the bar's buttons plays too
      if (e.key === ' ' && own && !e.target.closest('input, select, textarea')) { e.preventDefault(); rpToggle(); return; }
      if (RP.on && !field && (e.key === 'ArrowRight' || e.key === 'ArrowLeft')) { e.preventDefault(); rpStep(e.key === 'ArrowRight' ? 1 : -1); return; }
      if (RP.on && e.key === 'Escape') { rpStop(); return; }
    }
    if (state.view === 'timeline' && !e.metaKey && !e.ctrlKey && !e.altKey && !(e.target.closest && e.target.closest('input, textarea, select'))) {
      const act = { '+': () => tlZoomBy(0.5), '=': () => tlZoomBy(0.5), '-': () => tlZoomBy(2), '0': () => tlAnimate(0, 1),
        ArrowLeft: () => tlPanBy(-0.25), ArrowRight: () => tlPanBy(0.25) }[e.key];
      if (act) { e.preventDefault(); act(); return; }
    }
    if (e.key !== 'Escape') return;
    if (!$('drawer').hidden) closeDrawer(true);
    else if (state.path.length) go({ path: state.path.slice(0, -1) });
  });
  function asButton(node, action) {
    node.addEventListener('click', action);
    node.addEventListener('keydown', (e) => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); action(); } });
  }

  // ------------------------------------------------------------ settings
  const DEFAULTS = { arrows: true, numbers: true, labels: true, nodeSize: 1, linkWidth: 1, center: 0.3, repel: 10, link: 0.7, distance: 120 };
  const cfg = { ...DEFAULTS, ...store.get('settings', {}) };
  const show = {
    map: new Set(store.get('show-map', [])),  // around your homes, on the start page
    focus: new Set(store.get('show-focus', ['home', 'trips', 'people', 'activities'])),  // around a selection
    main: Object.fromEntries(Object.entries(store.get('show-main', {})).map(([k, v]) => [k, new Set(v)])),  // around cities, people, ... (per kind)
  };
  const aroundSet = (kind) => show.main[kind] || (show.main[kind] = new Set());
  /** The kinds of dots shown now: the ones Claude picked for what it showed, else your switches. */
  const showScope = () => (state.path.length ? 'focus' : state.main === 'home' ? 'map' : 'main');
  function shownKinds(scope = showScope()) {
    if (state.dots) return new Set(state.dots);
    return scope === 'main' ? aroundSet(state.main) : show[scope];
  }
  const saveAround = () => store.set('show-main', Object.fromEntries(Object.entries(show.main).filter(([, v]) => v.size).map(([k, v]) => [k, [...v]])));
  const layoutKey = 'layout:' + homeIds.map(pname).sort().join('|');

  // ------------------------------------------------------------ photos: the index behind selections
  let PH = null;  // window.LIFE_ATLAS_PHOTOS plus a tag list per photo
  let phPromise = null;
  function photoData() {
    if (PH) return Promise.resolve(PH);
    if (!phPromise) {
      phPromise = new Promise((resolve, reject) => {
        const ready = () => {
          const P = window.LIFE_ATLAS_PHOTOS;
          if (!P) { reject(new Error('missing')); return; }
          PH = indexPhotos(P);
          if (NOTES.loaded && NOTES.list.length) resolveNotes();
          loadFaceTags().finally(() => resolve(PH));
        };
        if (window.LIFE_ATLAS_PHOTOS) { ready(); return; }
        const sc = document.createElement('script');
        sc.src = 'photos.js';
        sc.onload = ready;
        sc.onerror = () => reject(new Error('missing'));
        document.head.appendChild(sc);
      });
    }
    return phPromise;
  }
  /** Tags per photo (rows of photos.js are [date, placeId, [people], [activities], filename]).
      A photo's "unit" is its trip, or its day when you were at home: things in the
      same unit happened together, which is what the faint links show. */
  function indexPhotos(P) {
    const byStart = (a, b) => a.start.localeCompare(b.start);
    const periods = [...D.periods].sort(byStart);
    const trips = [...D.trips].sort(byStart);
    const find = (list, d) => {  // the entry whose [start, end] holds day d (entries never overlap)
      let lo = 0;
      let hi = list.length - 1;
      let best = -1;
      while (lo <= hi) {
        const mid = (lo + hi) >> 1;
        if (list[mid].start <= d) { best = mid; lo = mid + 1; } else hi = mid - 1;
      }
      return best >= 0 && list[best].end >= d ? list[best] : null;
    };
    const tags = [];
    const units = [];
    P.photos.forEach((r) => {
      const d = r[0];
      const t = [];
      const per = find(periods, d);
      if (per) t.push(`home:${per.placeId}`, `stay:${per.id}`);  // the time you lived there, trips included
      const trip = find(trips, d);
      if (trip) t.push(`trip:${trip.name}`);
      if (r[1] >= 0) t.push(`city:${r[1]}`);  // where the photo was taken
      r[2].forEach((k) => t.push(`person:${P.people[k]}`));
      r[3].forEach((k) => t.push(`act:${P.activities[k]}`));
      const c = placeById.get(r[1])?.country;
      if (c) t.push(`country:${c}`);
      t.push(`year:${d.slice(0, 4)}`);
      tags.push(t);
      units.push(trip ? `trip#${trip.id}` : d);
    });
    return { ...P, tags, base: tags, units, faceTags: {}, faceVersion: null };
  }
  /** People the face model found (or you named) on photos: added to the tags from the build. */
  function applyFaceTags(res) {
    if (!PH || !res || res.state !== 'ok' || !res.tags) return false;
    if (res.version === PH.faceVersion) return false;
    PH.faceTags = res.tags;
    PH.faceVersion = res.version;
    PH.tags = PH.base.map((t, i) => {
      const extra = res.tags[i];
      if (!extra) return t;
      const out = t.slice();
      extra.forEach((n) => { if (!out.includes(`person:${n}`)) out.push(`person:${n}`); });
      return out;
    });
    memo = { key: null, ids: [] };
    return true;
  }
  /** From serve.py; the page works without it (opened as a file, or no face models). */
  function loadFaceTags() {
    return fetch('api/faces/tags', { cache: 'no-store' }).then((r) => (r.ok ? r.json() : null))
      .then((j) => applyFaceTags(j), () => false);
  }
  let memo = { key: null, ids: [] };
  /** Positions of the photos that carry every tag of the selection. */
  function matching(path) {
    const key = path.join('\n');
    if (memo.key !== key) {
      const ids = [];
      PH.tags.forEach((t, i) => { if (path.every((x) => t.includes(x))) ids.push(i); });
      memo = { key, ids };
    }
    return memo.ids;
  }
  /** Per tag: photos, days, first and last day, and the units (trips or days) it appears in. */
  function tally(ids, skip) {
    const m = new Map();
    for (const i of ids) {
      const d = PH.photos[i][0];
      for (const t of PH.tags[i]) {
        if (skip(t)) continue;
        let s = m.get(t);
        if (!s) { s = { n: 0, days: 0, first: d, last: '', units: new Set() }; m.set(t, s); }
        s.n++;
        if (s.last !== d) { s.days++; s.last = d; }
        s.units.add(PH.units[i]);
      }
    }
    return m;
  }
  function unitSets(ids, keep) {
    const m = new Map();
    for (const i of ids) {
      const u = PH.units[i];
      let s = m.get(u);
      if (!s) m.set(u, (s = new Set()));
      for (const t of PH.tags[i]) if (keep(t)) s.add(t);
    }
    return m;
  }
  function pairCount(sets) {
    const pairs = new Map();
    for (const s of sets) {
      const a = [...s].sort().slice(0, 80);
      for (let x = 0; x < a.length; x++) {
        for (let y = x + 1; y < a.length; y++) {
          const k = `${a[x]}\n${a[y]}`;
          pairs.set(k, (pairs.get(k) || 0) + 1);
        }
      }
    }
    return pairs;
  }
  /** The strongest links of each dot (overlap: shared units / units of the smaller one). */
  function strongest(pairs, unitsOf, { perNode = 3, minCount = 1, minShare = 0 } = {}) {
    const list = [];
    pairs.forEach((c, k) => {
      if (c < minCount) return;
      const [a, b] = k.split('\n');
      const s = c / Math.max(1, Math.min(unitsOf(a), unitsOf(b)));
      if (s >= minShare) list.push({ a, b, c, s });
    });
    list.sort((x, y) => y.s - x.s || y.c - x.c);
    const deg = new Map();
    return list.filter((l) => {
      if ((deg.get(l.a) || 0) >= perNode && (deg.get(l.b) || 0) >= perNode) return false;
      deg.set(l.a, (deg.get(l.a) || 0) + 1);
      deg.set(l.b, (deg.get(l.b) || 0) + 1);
      return true;
    });
  }

  // ------------------------------------------------------------ graph data
  /** Homes placed by real direction from your main region, with distances
      log-compressed (Kyoto shouldn't push Europe into a corner), then pushed
      apart until labels have room. These are the starting spots and soft
      anchors of the home graph. */
  function layoutHomes(W, H) {
    const rad = Math.PI / 180;
    const km = (a, b) => 2 * 6371 * Math.asin(Math.min(1, Math.sqrt(Math.sin((b.lat - a.lat) * rad / 2) ** 2
      + Math.cos(a.lat * rad) * Math.cos(b.lat * rad) * Math.sin((b.lon - a.lon) * rad / 2) ** 2)));
    const main = placeById.get([...homeIds].sort((a, b) => daysLived(b) - daysLived(a))[0]);
    const region = homeIds.filter((id) => km(placeById.get(id), main) < 2500);
    let w = 0;
    let lat0 = 0;
    let lon0 = 0;
    region.forEach((id) => {
      const p = placeById.get(id);
      const d = daysLived(id);
      w += d;
      lat0 += p.lat * d;
      lon0 += p.lon * d;
    });
    lat0 /= w;
    lon0 /= w;
    const nodes = homeIds.map((id) => {
      const p = placeById.get(id);
      const dlon = ((p.lon - lon0 + 540) % 360) - 180;
      const dx = dlon * Math.cos(lat0 * rad) * 111.32;
      const dy = (p.lat - lat0) * 110.57;
      const r = Math.log1p(Math.hypot(dx, dy) / 100);
      const a = Math.atan2(dy, dx);
      return { id, days: daysLived(id), x: r * Math.cos(a), y: -r * Math.sin(a) };
    });
    const pad = 70;
    const xs = nodes.map((n) => n.x);
    const ys = nodes.map((n) => n.y);
    const [x0, x1, y0, y1] = [Math.min(...xs), Math.max(...xs), Math.min(...ys), Math.max(...ys)];
    const s = Math.min((W - 2 * pad) / ((x1 - x0) || 1), (H - 2 * pad) / ((y1 - y0) || 1));
    nodes.forEach((n) => { n.x = (n.x - (x0 + x1) / 2) * s; n.y = (n.y - (y0 + y1) / 2) * s; });
    const minSep = 125;
    for (let it = 0; it < 400; it++) {
      let moved = false;
      for (let i = 0; i < nodes.length; i++) {
        for (let j = i + 1; j < nodes.length; j++) {
          const a = nodes[i];
          const b = nodes[j];
          let dx = b.x - a.x;
          let dy = b.y - a.y;
          let d = Math.hypot(dx, dy);
          if (d >= minSep) continue;
          if (d < 0.01) { dx = 1; dy = 0.4; d = Math.hypot(dx, dy); }
          const push = (minSep - d) / 2;
          a.x -= (dx / d) * push; a.y -= (dy / d) * push;
          b.x += (dx / d) * push; b.y += (dy / d) * push;
          moved = true;
        }
      }
      if (!moved) break;
    }
    return nodes;
  }

  const SELECT_HINT = muted('Click to select it and see its photos');
  const REFINE_HINT = muted('Click to add it to the selection');

  /** Trips, people and activities across all homes (start page, from data.js). */
  function homeGroups() {
    const tripG = new Map();
    D.trips.forEach((t) => {
      const dest = t.placeIds.length === 1 ? t.placeIds[0] : null;
      if (dest != null && staysOf.has(dest)) return;  // a trip back to a former home is already a node
      const g = tripG.get(t.name) || { tag: `trip:${t.name}`, label: t.name, value: 0, homes: new Map() };
      g.value += t.days;
      g.homes.set(t.baseId, (g.homes.get(t.baseId) || 0) + t.days);
      tripG.set(t.name, g);
    });
    const trips = [...tripG.values()].sort((a, b) => b.value - a.value);
    trips.forEach((g) => { g.tip = () => tagTip(g.tag); });
    const byHome = (homes) => (homes.size
      ? muted([...homes].sort((a, b) => b[1] - a[1]).slice(0, 4).map(([h, n]) => `${esc(pname(h))} ${plural(n, 'day')}`).join(' · '))
      : '');
    const people = D.people.filter((p) => p.name !== ME).slice(0, MAX_PEOPLE).map((p) => {
      const homes = new Map();
      (p.periods || []).forEach(([pid, n]) => {
        const h = periodById.get(pid)?.placeId;
        if (h != null) homes.set(h, (homes.get(h) || 0) + n);
      });
      return { tag: `person:${p.name}`, label: p.name, value: p.days, homes,
        tip: () => `<b>${esc(p.name)}</b><br>In your photos on ${plural(p.days, 'day')} · ${span(p.first, p.last)}${byHome(homes)}` };
    });
    const actHomes = new Map();
    D.periods.forEach((per) => per.activities.forEach(([a, n]) => {
      const m = actHomes.get(a) || new Map();
      m.set(per.placeId, (m.get(per.placeId) || 0) + n);
      actHomes.set(a, m);
    }));
    const activities = D.activities.map(([label, days]) => {
      const homes = actHomes.get(label) || new Map();
      return { tag: `act:${label}`, label, value: days, homes, tip: () => `<b>${esc(label)}</b><br>${plural(days, 'day')} in total${byHome(homes)}` };
    });
    return { trips, people, activities };
  }

  /** Start page with places as the main nodes: homes, numbered moves, and optionally what was around them. */
  function homeSpec() {
    const saved = store.get(layoutKey, null) || {};
    const geo = layoutHomes(innerWidth, innerHeight - 120);
    const maxDays = Math.max(...geo.map((g) => g.days));
    const homes = geo.map((g) => {
      const s = saved[pname(g.id)];
      const pos = s ? { x: s[0], y: s[1] } : { x: g.x, y: g.y };
      return {
        id: `home:${g.id}`, kind: 'home', label: pname(g.id), value: g.days, r: 6 + 12 * Math.sqrt(g.days / maxDays),
        anchor: { ...pos, k: 0.08 }, seed: pos, aria: `${pfull(g.id)}: select`,
        tip: () => tagTip(`home:${g.id}`) + muted(`${plural(tripsFrom(g.id), 'trip')} from here`) + SELECT_HINT,
        onClick: () => refine(`home:${g.id}`),
        ...(s ? { fx: pos.x, fy: pos.y, dropped: true } : {}),  // you put it there earlier
      };
    });
    const links = [];
    const pair = (a, b) => (a < b ? `${a}-${b}` : `${b}-${a}`);
    const perPair = new Map();
    const perDir = new Map();
    D.moves.forEach((mv) => perPair.set(pair(mv.from, mv.to), (perPair.get(pair(mv.from, mv.to)) || 0) + 1));
    D.moves.forEach((mv) => {
      const dk = `${mv.from}>${mv.to}`;
      const i = perDir.get(dk) || 0;
      perDir.set(dk, i + 1);
      links.push({
        id: `move:${mv.n}`, source: `home:${mv.from}`, target: `home:${mv.to}`, kind: 'move', n: mv.n,
        curve: perPair.get(pair(mv.from, mv.to)) > 1 ? 0.16 + 0.16 * i : 0,  // a move and its return bend apart
        tip: () => moveTip(mv), onClick: () => openPeriod(mv.n), aria: `Move ${mv.n}: ${pname(mv.from)} to ${pname(mv.to)}, ${month(mv.date)}`,
      });
    });
    const groups = homeGroups();
    const items = [];
    ['trips', 'people', 'activities'].forEach((k) => {
      if (!shownKinds('map').has(k)) return;
      const max = Math.max(1, ...groups[k].map((d) => d.value));
      groups[k].forEach((d, i) => {
        items.push({ id: d.tag, kind: k, label: d.label, value: d.value, r: 3.5 + 8 * Math.sqrt(d.value / max), minor: i >= 5,
          homes: d.homes, tip: () => d.tip() + SELECT_HINT, aria: `${d.label}: select`, onClick: () => refine(d.tag) });
      });
    });
    items.forEach((n) => n.homes.forEach((days, h) => {
      links.push({ id: `${n.id}~${h}`, source: `home:${h}`, target: n.id, kind: 'member', len: 0.6 });
    }));
    const counts = { trips: groups.trips.length, people: groups.people.length, activities: groups.activities.length };
    return { nodes: [...homes, ...items], links, counts };
  }

  /** Start page with cities, people, activities, trips, countries or years as the main nodes, and, if you
      turned them on, the other kinds around them (like trips, people and activities around your homes). */
  const mainSpec = (kind) => withAround(kind, mainCore(kind));
  function mainCore(kind) {
    const pre = PREFIX[kind] + ':';
    const all = matching([]);
    const st = tally(all, (t) => !t.startsWith(pre) || t === meTag);
    let tags = [...st.keys()];
    if (kind === 'years') tags.sort();
    else tags = tags.sort((a, b) => st.get(b).n - st.get(a).n || a.localeCompare(b)).slice(0, { people: 60, trips: 80, cities: 60 }[kind] || 200);
    const max = Math.max(1, ...tags.map((t) => st.get(t).n));
    const nodes = tags.map((t, i) => ({
      id: t, kind, label: labelOf(t), value: st.get(t).n, r: (kind === 'years' ? 8 : 5) + 11 * Math.sqrt(st.get(t).n / max), minor: tags.length > 25 && i >= 15,  // with many dots, small ones show their name when you zoom in
      tip: () => tagTip(t, st.get(t)) + SELECT_HINT, aria: `${labelOf(t)}: select`, onClick: () => refine(t),
    }));
    const links = [];
    if (kind === 'years') {  // one row, in order
      nodes.forEach((n, i) => { const x = (i - (nodes.length - 1) / 2) * 120; n.anchor = { x, y: 0, k: 0.15 }; n.seed = { x, y: 0 }; });
      for (let i = 1; i < nodes.length; i++) links.push({ id: `y${i}`, source: nodes[i - 1].id, target: nodes[i].id, kind: 'trail' });
      return { nodes, links };
    }
    const keep = new Set(tags);
    let sets;
    let unitsOf;
    if (kind === 'trips') {  // trips are linked by the people who came along
      const people = new Map();
      all.forEach((i) => {
        const tr = PH.tags[i].find((t) => t.startsWith('trip:'));
        if (!tr || !keep.has(tr)) return;
        if (!people.has(tr)) people.set(tr, new Set());
        PH.tags[i].forEach((t) => { if (t.startsWith('person:') && t !== meTag) people.get(tr).add(t); });
      });
      const byPerson = new Map();
      people.forEach((ps, tr) => ps.forEach((p) => byPerson.set(p, (byPerson.get(p) || new Set()).add(tr))));
      // someone on most trips (probably you) would link everything to everything
      sets = [...byPerson.values()].filter((s) => people.size < 6 || s.size <= people.size / 2);
      unitsOf = (t) => people.get(t)?.size || 1;
    } else {  // linked when they happened on the same trip or day
      const byUnit = unitSets(all, (t) => keep.has(t));
      sets = byUnit.values();
      unitsOf = (t) => st.get(t).units.size;
    }
    // people and activities meet often, so one shared day is noise in a big library; trips, cities and countries meet rarely
    const minCount = (kind === 'people' || kind === 'activities') && all.length > 500 ? 2 : 1;
    strongest(pairCount(sets), unitsOf, { perNode: 3, minCount }).forEach((l) => {
      links.push({ id: `${l.a}~${l.b}`, source: l.a, target: l.b, kind: 'tie', weight: 0.25 + 0.75 * l.s });
    });
    return { nodes, links };
  }
  /* Around main nodes: for each other kind, its dots that happened together with the main ones (same trip or
     day), each tied to the up to 3 main dots it goes with most. */
  const AROUND_MAX = { home: 20, cities: 40, trips: 40, people: 30, activities: 30, countries: 40, years: 40 };
  const AROUND = { key: null, co: null, st: null };
  function withAround(kind, spec) {
    const pre = PREFIX[kind] + ':';
    const all = matching([]);
    const mains = new Set(spec.nodes.map((n) => n.id));
    const key = `${kind}|${PH.faceVersion}|${[...mains].join('\n')}`;
    if (AROUND.key !== key) {
      const co = new Map();  // other tag -> Map(main tag -> units they share)
      for (const i of all) {
        const tags = PH.tags[i];
        const here = tags.filter((t) => mains.has(t));
        if (!here.length) continue;
        const u = PH.units[i];
        for (const t of tags) {
          if (t.startsWith(pre) || t.startsWith('stay:') || t === meTag) continue;
          let m = co.get(t);
          if (!m) co.set(t, (m = new Map()));
          for (const h of here) {
            let us = m.get(h);
            if (!us) m.set(h, (us = new Set()));
            us.add(u);
          }
        }
      }
      AROUND.key = key;
      AROUND.co = co;
      AROUND.st = tally(all, (t) => !co.has(t));
    }
    const want = shownKinds('main');
    const counts = {};
    const items = [];
    const links = [...spec.links];
    KINDS.forEach((k) => {
      if (k === kind) return;
      const kp = PREFIX[k] + ':';
      let list = [];
      AROUND.co.forEach((m, t) => {
        if (!t.startsWith(kp)) return;
        let total = 0;
        m.forEach((us) => { total += us.size; });
        list.push({ t, m, total });
      });
      list = list.sort((a, b) => b.total - a.total || a.t.localeCompare(b.t)).slice(0, AROUND_MAX[k]);
      counts[k] = list.length;
      if (!want.has(k) || !list.length) return;
      const max = Math.max(1, ...list.map((c) => c.total));
      list.forEach((c, i) => {
        items.push({
          id: c.t, kind: k, label: labelOf(c.t), value: c.total, r: 3.5 + 8 * Math.sqrt(c.total / max), minor: i >= 6,
          tip: () => tagTip(c.t, AROUND.st.get(c.t)) + SELECT_HINT, aria: `${labelOf(c.t)}: select`, onClick: () => refine(c.t),
        });
        const ties = [...c.m].map(([h, us]) => [h, us.size]).sort((a, b) => b[1] - a[1]);
        ties.slice(0, 3).forEach(([h, n], j) => {
          if (j === 0 || n >= ties[0][1] * 0.25) links.push({ id: `${h}~${c.t}`, source: h, target: c.t, kind: 'member', len: 0.6 });
        });
      });
    });
    spec.nodes.forEach((n) => { n.lead = !n.minor; });  // the main dots keep their names when zoomed out
    return { ...spec, nodes: [...spec.nodes, ...items], links, counts };
  }
  const MAIN_NOTE = {
    people: 'Lines join people who were in your photos on the same day or trip.',
    activities: 'Lines join activities from the same day or trip.',
    trips: 'Lines join trips that the same people came along on.',
    cities: 'Cities are where photos were taken. Lines join cities from the same trip or day.',
    countries: 'Lines join countries from the same trip.',
    years: 'One dot per year.',
  };

  /** A selection: the trail of what you picked, and everything that goes with all of it. */
  function pathSpec() {
    const path = state.path;
    const L = path.length;
    const focus = path[L - 1];
    const trail = path.map((t, i) => {
      const last = i === L - 1;
      const x = -(L - 1 - i) * cfg.distance * 1.25;
      return {
        id: t, kind: kindOf(t), label: labelOf(t), value: 0, r: last ? 13 : 9, center: last, trail: !last,
        anchor: { x, y: 0, k: last ? 0.2 : 0.12 }, seed: { x, y: 0 },
        tip: () => tagTip(t) + muted(last ? 'Click to see the photos' : 'Click to go back to here'),
        aria: last ? `${labelOf(t)}: show photos` : `${labelOf(t)}: go back to here`,
        onClick: last ? () => openPhotos() : () => backTo(i),
      };
    });
    const links = [];
    for (let i = 1; i < L; i++) links.push({ id: `trail:${i}`, source: path[i - 1], target: path[i], kind: 'trail', len: 1.1 });
    return selectionSpec(trail, links, matching(path), new Set(path), focus);
  }
  /** Around a selection: what goes with its photos, and the faint links among those.
      `head` are the dots of the selection itself, `skip` the tags not to repeat. */
  function selectionSpec(head, links, ids, skip, focus) {
    const homes = new Set([...skip].map(homeOfTag).filter((h) => h != null).map((h) => `home:${h}`));
    const st = tally(ids, (t) => skip.has(t) || t.startsWith('stay:') || homes.has(t) || t === meTag);
    const byKind = Object.fromEntries(KINDS.map((k) => [k, []]));
    st.forEach((s, t) => byKind[kindOf(t)].push(t));
    const counts = Object.fromEntries(KINDS.map((k) => [k, byKind[k].length]));

    const items = [];
    const on = shownKinds('focus');
    KINDS.forEach((k) => {
      if (!on.has(k)) return;
      const list = byKind[k].sort((a, b) => st.get(b).n - st.get(a).n || a.localeCompare(b)).slice(0, { people: 30, trips: 40 }[k] || 60);
      const max = Math.max(1, ...list.map((t) => st.get(t).n));
      list.forEach((t, i) => items.push({
        id: t, kind: k, label: labelOf(t), value: st.get(t).n, r: 3.5 + 8 * Math.sqrt(st.get(t).n / max), minor: i >= 10,
        tip: () => tagTip(t, st.get(t)) + REFINE_HINT, aria: `${labelOf(t)}: add to the selection`, onClick: () => refine(t),
      }));
    });
    items.forEach((n, i) => {
      const a = (i / items.length) * 2 * Math.PI - Math.PI / 2;
      n.seed = { x: Math.cos(a) * cfg.distance, y: Math.sin(a) * cfg.distance };
      links.push({ id: `c~${n.id}`, source: focus, target: n.id, kind: 'member' });
    });
    // what happened together inside the selection: faint links between the dots around
    const keep = new Set(items.map((n) => n.id));
    const sets = unitSets(ids, (t) => keep.has(t));
    strongest(pairCount(sets.values()), (t) => st.get(t).units.size, { perNode: 2, minCount: sets.size >= 40 ? 2 : 1, minShare: 0.3 })
      .forEach((l) => links.push({ id: `${l.a}~${l.b}`, source: l.a, target: l.b, kind: 'cross', weight: 0.3 }));
    const why = (!ids.length ? 'No photos match this selection'
      : !items.length ? (on.size ? 'Nothing else goes with this selection' : 'Turn on Places, Trips, People … in the top-right corner') : null);
    return { nodes: [...head, ...items], links, counts, empty: why };
  }

  // ------------------------------------------------------------ graph engine
  const svg = $('graph');
  const viewport = $('viewport');
  const layers = { links: $('links'), badges: $('badges'), nodes: $('nodes') };
  const sim = { key: null, nodes: [], links: [], springs: [], byId: new Map(), alpha: 0, target: 0, raf: 0 };
  const view = { x: innerWidth / 2, y: innerHeight / 2, k: 1 };
  const DECAY = 0.03;
  const rEff = (n) => n.r * cfg.nodeSize;

  function springsFor(nodes, links) {
    const byId = new Map(nodes.map((n) => [n.id, n]));
    const seen = new Set();
    const deg = new Map();
    const out = [];
    links.forEach((l) => {
      if (l.spring === false) return;
      const a = byId.get(l.source);
      const b = byId.get(l.target);
      const key = l.source < l.target ? `${l.source}|${l.target}` : `${l.target}|${l.source}`;
      if (!a || !b || a === b || seen.has(key)) return;
      seen.add(key);
      out.push({ s: a, t: b, w: l.weight ?? 1, len: l.len ?? 1 });
      deg.set(a, (deg.get(a) || 0) + 1);
      deg.set(b, (deg.get(b) || 0) + 1);
    });
    out.forEach((sp) => {
      const ds = deg.get(sp.s);
      const dt = deg.get(sp.t);
      sp.k = sp.w / Math.min(ds, dt);
      sp.bias = ds / (ds + dt);
    });
    return out;
  }

  /** One step of the simulation (same maths as d3-force: many-body, links, centering). */
  function tick(nodes, springs, alpha) {
    const n = nodes.length;
    const charge = -cfg.repel * 30;
    for (let i = 0; i < n; i++) {
      const a = nodes[i];
      for (let j = i + 1; j < n; j++) {
        const b = nodes[j];
        let dx = b.x - a.x;
        let dy = b.y - a.y;
        let d2 = dx * dx + dy * dy;
        if (d2 > 1e6) continue;
        if (d2 < 1e-6) { dx = hash01(a.id + b.id) - 0.5; dy = hash01(b.id + a.id) - 0.5; d2 = dx * dx + dy * dy; }
        if (d2 < 400) d2 = Math.sqrt(400 * d2);
        const w = (charge * alpha) / d2;
        a.vx += dx * w; a.vy += dy * w;
        b.vx -= dx * w; b.vy -= dy * w;
      }
    }
    for (const sp of springs) {
      const s = sp.s;
      const t = sp.t;
      let dx = t.x + t.vx - s.x - s.vx;
      let dy = t.y + t.vy - s.y - s.vy;
      const l = Math.sqrt(dx * dx + dy * dy) || 1e-6;
      const f = ((l - cfg.distance * sp.len) / l) * alpha * sp.k * cfg.link;
      dx *= f; dy *= f;
      t.vx -= dx * sp.bias; t.vy -= dy * sp.bias;
      s.vx += dx * (1 - sp.bias); s.vy += dy * (1 - sp.bias);
    }
    const c = cfg.center * 0.1;
    for (const nd of nodes) {
      if (nd.anchor) { nd.vx += (nd.anchor.x - nd.x) * nd.anchor.k * alpha; nd.vy += (nd.anchor.y - nd.y) * nd.anchor.k * alpha; }
      else { nd.vx -= nd.x * c * alpha; nd.vy -= nd.y * c * alpha; }
    }
    for (const nd of nodes) {
      if (nd.fx != null) { nd.x = nd.fx; nd.y = nd.fy; nd.vx = 0; nd.vy = 0; continue; }
      nd.vx *= 0.6; nd.vy *= 0.6;
      nd.x += nd.vx; nd.y += nd.vy;
    }
    for (let i = 0; i < n; i++) {  // soft collision: dots never sit on top of each other
      const a = nodes[i];
      for (let j = i + 1; j < n; j++) {
        const b = nodes[j];
        const rr = rEff(a) + rEff(b) + 8;
        const dx = b.x - a.x;
        const dy = b.y - a.y;
        const d2 = dx * dx + dy * dy;
        if (d2 >= rr * rr || d2 === 0) continue;
        const d = Math.sqrt(d2);
        const p = ((rr - d) / d) * 0.35;
        const fa = a.fx != null ? 0 : b.fx != null ? 2 : 1;
        const fb = b.fx != null ? 0 : a.fx != null ? 2 : 1;
        a.x -= dx * p * fa; a.y -= dy * p * fa;
        b.x += dx * p * fb; b.y += dy * p * fb;
      }
    }
  }

  function frame() {
    sim.raf = 0;
    sim.alpha += (sim.target - sim.alpha) * DECAY;
    tick(sim.nodes, sim.springs, sim.alpha);
    draw();
    if (sim.alpha > 0.004 || sim.target > 0) sim.raf = requestAnimationFrame(frame);
  }
  function reheat(a) {
    sim.alpha = Math.max(sim.alpha, a);
    if (!sim.raf) sim.raf = requestAnimationFrame(frame);
  }
  function stopSim() {
    if (sim.raf) cancelAnimationFrame(sim.raf);
    sim.raf = 0;
  }
  /** Where the layout will come to rest (run on copies), so the view can be fitted up front. */
  function settle(nodes, springs, start = 1) {
    const copies = new Map(nodes.map((n) => [n, { ...n }]));
    const sp = springs.map((s) => ({ ...s, s: copies.get(s.s), t: copies.get(s.t) }));
    const list = [...copies.values()];
    let a = start;
    for (let i = 0; i < 400 && a > 0.004; i++) { a += -a * DECAY; tick(list, sp, a); }
    return list;
  }

  function setGraph(key, spec) {
    const fresh = key !== sim.key;
    const old = fresh ? new Map() : sim.byId;
    const byId = new Map();
    spec.nodes.forEach((n) => {
      const o = old.get(n.id);
      if (o) {
        Object.assign(n, { x: o.x, y: o.y, vx: o.vx, vy: o.vy });
        if (o.dropped && !n.anchor) Object.assign(n, { fx: o.fx, fy: o.fy, dropped: true });
      }
      if (!n.dropped) { n.fx = null; n.fy = null; }
      byId.set(n.id, n);
    });
    const links = spec.links.filter((l) => byId.has(l.source) && byId.has(l.target))
      .map((l) => ({ ...l, s: byId.get(l.source), t: byId.get(l.target) }));
    // New dots start at their seed, or next to the dots they link to. A fresh graph blooms out from the middle.
    const placed = (n) => Number.isFinite(n.x);
    const goal = new Map();
    spec.nodes.forEach((n) => { if (placed(n)) goal.set(n, n); else if (n.seed) goal.set(n, n.seed); });
    spec.nodes.forEach((n) => {
      if (goal.has(n)) return;
      const pts = links.filter((l) => l.s === n || l.t === n).map((l) => goal.get(l.s === n ? l.t : l.s)).filter(Boolean);
      const cx = pts.length ? pts.reduce((s, p) => s + p.x, 0) / pts.length : 0;
      const cy = pts.length ? pts.reduce((s, p) => s + p.y, 0) / pts.length : 0;
      const a = hash01(n.id) * 2 * Math.PI;
      goal.set(n, { x: cx + Math.cos(a) * 45, y: cy + Math.sin(a) * 45 });
    });
    spec.nodes.forEach((n) => {
      if (placed(n)) return;
      const p = goal.get(n);
      const f = fresh ? 0.15 : 1;
      Object.assign(n, { x: p.x * f, y: p.y * f, vx: 0, vy: 0 });
    });
    Object.assign(sim, { key, nodes: spec.nodes, links, byId, springs: springsFor(spec.nodes, links) });
    buildDom();
    if (fresh) {
      fitView(settle(sim.nodes, sim.springs), false);
      sim.alpha = 0;
    } else {  // dots were added or removed: glide the view to where the graph will settle
      fitView(settle(sim.nodes, sim.springs, Math.max(sim.alpha, 0.5)), true);
    }
    draw();
    reheat(fresh ? 1 : 0.5);
  }

  const diamond = (r) => { const s = r * 1.3; return `M0,${-s}L${s},0L0,${s}L${-s},0Z`; };
  const triangle = (r) => { const s = r * 1.25; return `M0,${f1(-s)}L${f1(s * 0.95)},${f1(s * 0.65)}L${f1(-s * 0.95)},${f1(s * 0.65)}Z`; };
  function buildDom() {
    Object.values(layers).forEach((g) => g.replaceChildren());
    svg.classList.remove('hl');
    sim.links.forEach((l) => {
      l.el = el('path', { class: `link ${l.kind}` }, layers.links);
      if (l.kind !== 'move') return;
      const g = el('g', { class: 'badge', tabindex: 0, role: 'button', 'aria-label': l.aria }, layers.badges);
      el('circle', { r: 7.5 }, g);
      txt(g, l.n, { dy: '0.35em' });
      tipOn(g, l.tip);
      g.addEventListener('mouseenter', () => highlightLink(l));
      g.addEventListener('mouseleave', () => { if (!dragging) highlight(null); });
      asButton(g, l.onClick);
      l.badge = g;
    });
    sim.nodes.forEach((n) => {
      const r = rEff(n);
      const cls = ['node', n.kind, n.center && 'center', n.trail && 'trail', n.minor && 'minor', n.lead && 'lead'].filter(Boolean).join(' ');
      const g = el('g', { class: cls, 'data-node': n.id, tabindex: n.onClick ? 0 : null, role: n.onClick ? 'button' : null, 'aria-label': n.aria }, layers.nodes);
      el('circle', { class: 'hitc', r: Math.max(r + 6, 12) }, g);
      if (n.center) el('circle', { class: 'ring', r: r + 6 }, g);
      // cities, countries and years share the neutral colour with homes, so they get their own shapes
      if (n.kind === 'countries') el('path', { class: 'dot', d: diamond(r) }, g);
      else if (n.kind === 'cities') el('path', { class: 'dot', d: triangle(r) }, g);
      else if (n.kind === 'years') el('rect', { class: 'dot', x: -r, y: -r, width: 2 * r, height: 2 * r, rx: r * 0.3 }, g);
      else el('circle', { class: 'dot', r }, g);
      txt(g, n.label, { class: 'label', y: r + (n.center ? 26 : n.kind === 'home' || n.trail ? 17 : 14) });
      tipOn(g, () => n.tip() + noteTip(n.id));
      g.addEventListener('mouseenter', () => { if (!dragging) highlight(n); });
      g.addEventListener('mouseleave', () => { if (!dragging) highlight(null); });
      if (n.onClick) g.addEventListener('keydown', (e) => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); n.onClick(); } });
      n.el = g;
      noteMark(g, n);
    });
    if (sim.emptyText) txt(layers.nodes, sim.emptyText, { class: 'empty', y: sim.nodes.length ? 78 : 0, 'text-anchor': 'middle' });
    highlight(null);
  }

  function towards(p, q, d) {
    const vx = q.x - p.x;
    const vy = q.y - p.y;
    const l = Math.hypot(vx, vy) || 1;
    return { x: p.x + (vx / l) * d, y: p.y + (vy / l) * d };
  }
  const f1 = (v) => v.toFixed(1);
  function draw() {
    for (const n of sim.nodes) n.el.setAttribute('transform', `translate(${f1(n.x)},${f1(n.y)})`);
    for (const l of sim.links) {
      const a = l.s;
      const b = l.t;
      const k = l.curve || 0;
      const c = { x: (a.x + b.x) / 2 + (b.y - a.y) * k, y: (a.y + b.y) / 2 - (b.x - a.x) * k };
      const s = towards(a, c, rEff(a) + (a.center ? 8 : 2));
      const e = towards(b, c, rEff(b) + (l.kind === 'move' ? 3 : 2) + (b.center ? 6 : 0));
      l.el.setAttribute('d', `M${f1(s.x)},${f1(s.y)}Q${f1(c.x)},${f1(c.y)} ${f1(e.x)},${f1(e.y)}`);
      if (l.badge) l.badge.setAttribute('transform', `translate(${f1(0.25 * s.x + 0.5 * c.x + 0.25 * e.x)},${f1(0.25 * s.y + 0.5 * c.y + 0.25 * e.y)})`);
    }
  }

  function mark(l) {
    l.el.classList.add('on');
    l.s.el.classList.add('on');
    l.t.el.classList.add('on');
    if (l.badge) l.badge.classList.add('on');
  }
  /** Hovering a dot fades everything that isn't connected to it. */
  function highlight(n) {
    svg.querySelectorAll('.on').forEach((e) => e.classList.remove('on'));
    svg.classList.toggle('hl', !!n);
    if (!n) return;
    n.el.classList.add('on');
    sim.links.forEach((l) => { if (l.s === n || l.t === n) mark(l); });
  }
  function highlightLink(l) {
    if (dragging) return;
    highlight(null);
    svg.classList.add('hl');
    mark(l);
  }

  // ------------------------------------------------------------ pan, zoom, drag
  function applyView() {
    viewport.setAttribute('transform', `translate(${f1(view.x)},${f1(view.y)}) scale(${view.k.toFixed(4)})`);
    svg.dataset.zoom = view.k < 0.45 ? 'far' : view.k < 1.25 ? 'mid' : 'near';
    svg.style.setProperty('--zk', view.k.toFixed(3));  // zoomed far out, the main dots' names grow back to a readable size
  }
  const toWorld = (cx, cy) => ({ x: (cx - view.x) / view.k, y: (cy - view.y) / view.k });
  function zoomAt(cx, cy, f) {
    const k = Math.min(5, Math.max(0.15, view.k * f));
    const r = k / view.k;
    setFitted(false);
    view.x = cx - (cx - view.x) * r;
    view.y = cy - (cy - view.y) * r;
    view.k = k;
    applyView();
  }
  let tween = 0;
  let fitted = true;  // until you pan, zoom or drag, a resized window refits the graph
  const setFitted = (v) => { if (fitted !== v) { fitted = v; syncFit(); } };
  function setView(v, animate) {
    cancelAnimationFrame(tween);
    if (!animate) { Object.assign(view, v); applyView(); return; }
    const from = { ...view };
    const t0 = performance.now();
    const step = (now) => {
      const t = Math.min(1, (now - t0) / 350);
      const e = 1 - (1 - t) ** 3;
      view.x = from.x + (v.x - from.x) * e;
      view.y = from.y + (v.y - from.y) * e;
      view.k = from.k + (v.k - from.k) * e;
      applyView();
      if (t < 1) tween = requestAnimationFrame(step);
    };
    tween = requestAnimationFrame(step);
  }
  function fitView(nodes, animate) {
    if (!nodes.length) {
      setFitted(true);
      setView({ k: 1, x: innerWidth / 2 - ($('drawer').hidden ? 0 : $('drawer').offsetWidth / 2), y: (innerHeight - dockSpace()) / 2 }, animate);
      return;
    }
    let x0 = Infinity;
    let x1 = -Infinity;
    let y0 = Infinity;
    let y1 = -Infinity;
    nodes.forEach((n) => {
      const r = rEff(n);
      const half = Math.max(r, Math.min(n.label.length * 3.6, 80));
      x0 = Math.min(x0, n.x - half); x1 = Math.max(x1, n.x + half);
      y0 = Math.min(y0, n.y - r - 4); y1 = Math.max(y1, n.y + r + 24);
    });
    // a lone dot shouldn't fill the screen
    const cx = (x0 + x1) / 2;
    const cy = (y0 + y1) / 2;
    x0 = Math.min(x0, cx - 180); x1 = Math.max(x1, cx + 180);
    y0 = Math.min(y0, cy - 150); y1 = Math.max(y1, cy + 150);
    // keep clear of the title (top left), the photo panel (right) and the controls (top right):
    // the controls are either above the graph or beside it, whichever leaves it bigger
    const drawer = $('drawer').hidden ? 0 : $('drawer').offsetWidth;
    const dock = dockSpace();  // the chat at the bottom
    dockFit = dock;
    const left = document.querySelector('.hud-left').getBoundingClientRect().bottom;
    const hud = $('hud-right').getBoundingClientRect();
    const fitIn = (top, right) => {
      const pad = { l: 30, r: right, t: Math.max(70, top + 16), b: Math.max(44, dock + 16) };
      const aw = Math.max(200, innerWidth - pad.l - pad.r);
      const ah = Math.max(200, innerHeight - pad.t - pad.b);
      return { pad, aw, ah, k: Math.min(1.35, Math.max(0.2, Math.min(aw / ((x1 - x0) || 1), ah / ((y1 - y0) || 1)))) };
    };
    const above = fitIn(Math.max(left, hud.bottom), drawer + 30);
    const beside = fitIn(left, innerWidth - hud.left + 16);
    const best = beside.k > above.k ? beside : above;
    const { pad, aw, ah, k } = best;
    setFitted(true);
    setView({ k, x: pad.l + aw / 2 - (k * (x0 + x1)) / 2, y: pad.t + ah / 2 - (k * (y0 + y1)) / 2 }, animate);
  }

  function saveLayout() {
    const out = {};
    sim.nodes.forEach((n) => { if (n.kind === 'home' && n.dropped) out[n.label] = [Math.round(n.fx), Math.round(n.fy)]; });
    store.set(layoutKey, out);
  }

  let drag = null;
  svg.addEventListener('pointerdown', (e) => {
    if (e.button !== 0 || e.target.closest('.badge')) return;
    const g = e.target.closest('.node');
    tip.hidden = true;
    svg.setPointerCapture(e.pointerId);
    drag = g ? { n: sim.byId.get(g.dataset.node), sx: e.clientX, sy: e.clientY, moved: false }
      : { n: null, sx: e.clientX, sy: e.clientY, vx: view.x, vy: view.y, moved: false };
  });
  svg.addEventListener('pointermove', (e) => {
    if (!drag) return;
    const dx = e.clientX - drag.sx;
    const dy = e.clientY - drag.sy;
    if (!drag.moved) {
      if (Math.hypot(dx, dy) < 4) return;
      drag.moved = true;
      dragging = true;
      setFitted(false);
      tip.hidden = true;
      svg.classList.add(drag.n ? 'dragging' : 'panning');
      if (drag.n) { highlight(drag.n); sim.target = 0.25; reheat(0.25); }
    }
    if (drag.n) {
      const w = toWorld(e.clientX, e.clientY);
      drag.n.fx = w.x;
      drag.n.fy = w.y;
    } else {
      view.x = drag.vx + dx;
      view.y = drag.vy + dy;
      applyView();
    }
  });
  function endDrag(e, cancelled) {
    if (!drag) return;
    const d = drag;
    drag = null;
    dragging = false;
    svg.classList.remove('dragging', 'panning');
    if (d.n && d.moved) {
      d.n.dropped = true;  // it stays where you dropped it; the rest settles around it
      sim.target = 0;
      reheat(0.15);
      if (sim.key === 'main:home') saveLayout();
    } else if (d.n && !cancelled && d.n.onClick) {
      d.n.onClick();
      return;
    }
    const over = document.elementFromPoint(e.clientX, e.clientY);
    const g = over && over.closest ? over.closest('.node') : null;
    highlight(g ? sim.byId.get(g.dataset.node) : null);
  }
  svg.addEventListener('pointerup', (e) => endDrag(e, false));
  svg.addEventListener('pointercancel', (e) => endDrag(e, true));
  svg.addEventListener('wheel', (e) => {
    e.preventDefault();
    tip.hidden = true;
    const dy = e.deltaMode === 1 ? e.deltaY * 16 : e.deltaY;
    zoomAt(e.clientX, e.clientY, Math.exp(-dy * (e.ctrlKey ? 0.01 : 0.002)));
  }, { passive: false });
  svg.addEventListener('dblclick', (e) => { if (!e.target.closest('.node, .badge')) fitView(sim.nodes, true); });

  // ------------------------------------------------------------ controls (top right)
  function applyDisplay() {
    svg.classList.toggle('arrows', cfg.arrows);
    svg.classList.toggle('numbers', cfg.numbers);
    svg.classList.toggle('no-labels', !cfg.labels);
    svg.style.setProperty('--link-w', cfg.linkWidth);
  }
  function saveSettings() {
    const diff = Object.fromEntries(Object.entries(cfg).filter(([k, v]) => DEFAULTS[k] !== v));
    store.set('settings', diff);
  }

  /** "Main nodes" (what the start page shows), then the switches for what to show around. */
  function renderShowPanel(counts) {
    const p = $('panel-show');
    let html = '<div class="panel-title">Main nodes</div><div class="seg" role="group" aria-label="Main nodes">'
      + MAINS.map((k) => `<button type="button" data-main="${k}" aria-pressed="${state.main === k}">`
        + `<i class="dot ${k}"></i>${MAIN_LABEL[k]}</button>`).join('') + '</div>';
    const scope = showScope();
    const set = shownKinds(scope);
    const kinds = scope === 'map' ? ['trips', 'people', 'activities'] : scope === 'main' ? KINDS.filter((k) => k !== state.main) : KINDS;
    const title = scope === 'map' ? 'Show around your homes' : scope === 'main' ? `Show around ${MAIN_LABEL[state.main].toLowerCase()}`
      : `Show around ${esc(labelOf(state.path[state.path.length - 1]))}`;
    html += `<div class="panel-title">${title}</div>` + kinds.map((k) =>
      `<button type="button" class="toggle" role="switch" data-kind="${k}" aria-checked="${set.has(k)}"${counts[k] ? '' : ' disabled'}>`
      + `<i class="dot ${k}"></i><span class="name">${LABEL[k]}</span><span class="count">${num(counts[k] || 0)}</span><span class="switch"></span></button>`).join('')
      + (set.has('activities') ? `<p class="panel-note">${esc(activitiesNote())}</p>` : '')
      + (scope === 'main' ? `<p class="panel-note">${MAIN_NOTE[state.main]} Click a dot to see what goes with it.</p>` : '')
      + (state.dots ? '<p class="panel-note">' + esc(AIName()) + ' picked these for what it showed. Your own switches come back when you select something else. <button type="button" class="panel-link" id="dots-mine">Use mine now</button></p>' : '');
    p.innerHTML = html;
    p.querySelector('#dots-mine')?.addEventListener('click', () => go({ dots: null }));
    p.querySelectorAll('[data-main]').forEach((b) => b.addEventListener('click', () => go({ main: b.dataset.main, path: [] })));
    p.querySelectorAll('.toggle').forEach((b) => b.addEventListener('click', () => {
      const k = b.dataset.kind;
      if (state.dots) {  // Claude's pick: change it for this view only
        go({ dots: set.has(k) ? state.dots.filter((x) => x !== k) : [...state.dots, k] });
        return;
      }
      if (set.has(k)) set.delete(k); else set.add(k);
      if (scope === 'main') saveAround(); else store.set(`show-${scope}`, [...show[scope]]);
      render();
    }));
  }

  function renderSettings() {
    const sw = (key, label) => `<button type="button" class="toggle" role="switch" data-key="${key}" aria-checked="${cfg[key]}"><span class="name">${label}</span><span class="switch"></span></button>`;
    const sl = (key, label, min, max, step) => `<label class="slider"><span>${label}</span>`
      + `<input type="range" data-key="${key}" min="${min}" max="${max}" step="${step}" value="${cfg[key]}"></label>`;
    const p = $('panel-settings');
    p.innerHTML = '<div class="panel-title">Display</div><div class="group">'
      + sw('arrows', 'Arrows') + sw('numbers', 'Move numbers') + sw('labels', 'Labels')
      + sl('nodeSize', 'Node size', 0.5, 2, 0.05) + sl('linkWidth', 'Link thickness', 0.3, 3, 0.1) + '</div>'
      + '<div class="panel-title">Forces</div><div class="group">'
      + sl('center', 'Center force', 0, 1, 0.02) + sl('repel', 'Repel force', 0, 20, 0.5)
      + sl('link', 'Link force', 0, 1, 0.02) + sl('distance', 'Link distance', 30, 300, 5) + '</div>'
      + '<button type="button" class="reset" id="reset">Reset layout and settings</button>'
      + `<p class="panel-note">${sourceNote()}</p>`;
    p.querySelectorAll('.toggle').forEach((b) => b.addEventListener('click', () => {
      cfg[b.dataset.key] = !cfg[b.dataset.key];
      b.setAttribute('aria-checked', String(cfg[b.dataset.key]));
      applyDisplay();
      saveSettings();
    }));
    p.querySelectorAll('input').forEach((inp) => inp.addEventListener('input', () => {
      const key = inp.dataset.key;
      cfg[key] = Number(inp.value);
      if (key === 'linkWidth') applyDisplay();
      else if (key === 'nodeSize') { buildDom(); draw(); reheat(0.3); }
      else reheat(0.3);
      saveSettings();
    }));
    $('reset').addEventListener('click', () => {
      Object.assign(cfg, DEFAULTS);
      store.set('settings', {});
      store.set(layoutKey, null);
      applyDisplay();
      renderSettings();
      sim.key = null;
      render();
    });
  }

  $('btn-settings').addEventListener('click', () => {
    if ($('btn-settings').getAttribute('aria-disabled') === 'true') return;
    const p = $('panel-settings');
    p.hidden = !p.hidden;
    $('btn-settings').setAttribute('aria-expanded', String(!p.hidden));
  });
  $('btn-fit').addEventListener('click', () => {
    if ($('btn-fit').getAttribute('aria-disabled') === 'true') return;
    if (state.view === 'globe') fitGlobe(true); else if (state.view === 'map') fitView(sim.nodes, true);
  });
  /** Fit is greyed out while everything already fits the screen (it does something once you pan, zoom or drag),
      and in Timeline and Review. It stays in the toolbar either way, so the buttons don't move. */
  function syncFit() {
    const b = $('btn-fit');
    const spatial = state.view === 'map' || state.view === 'globe';
    const can = state.view === 'map' ? !fitted : state.view === 'globe' && !G.fitted;
    b.setAttribute('aria-disabled', String(!can));
    b.title = !spatial ? 'Fit to screen (in the graph and on the globe)'
      : can ? 'Fit to screen (or double-click the background)' : 'Everything fits the screen. After you pan or zoom, this brings it all back';
  }
  // Timeline and Globe: a second click goes back to where you came from (home or the graph)
  let baseView = state.view === 'map' ? 'map' : 'home';
  $('btn-graph').addEventListener('click', () => go({ view: state.view === 'map' ? 'home' : 'map' }));
  $('btn-timeline').addEventListener('click', () => go({ view: state.view === 'timeline' ? baseView : 'timeline' }));
  $('btn-globe').addEventListener('click', () => go({ view: state.view === 'globe' ? baseView : 'globe' }));
  $('btn-home').addEventListener('click', () => go({ view: 'home' }));
  $('btn-review').addEventListener('click', () => { go({ view: 'review' }); $('stats-view').scrollTop = 0; });
  $('home-title').addEventListener('click', () => go({ view: 'home' }));
  /** Where a click on a dot elsewhere (a note's dot, a record) goes: the graph, unless you're on the globe or the timeline. */
  const browseView = () => (state.view === 'home' || state.view === 'review' ? 'map' : state.view);

  // ------------------------------------------------------------ title and selection (top left)
  function renderTitle() {
    const s = D.meta.stats;
    const longTrips = D.trips.filter((t) => t.days > 1).length;
    $('subtitle').textContent = [
      span(D.range[0], D.range[1]),
      `${plural(homeIds.length, 'place')} lived`,
      plural(D.moves.length, 'move'),
      `${plural(longTrips, 'trip')} + ${plural(D.trips.length - longTrips, 'day trip')}`,
      plural(D.countries.length, 'country', 'countries'),
      plural(D.people.filter((p) => p.name !== ME).length, 'person', 'people'),
      `${num(s.photos)} photos`,
    ].join(' · ');
    $('demo-badge').hidden = !D.meta.demo;
  }
  function sourceNote() {
    const sources = (D.meta.stats.sources || []).map((x) => ({ folder: 'a photo folder', 'apple-photos': 'Apple Photos' }[x.type] || 'Google Takeout')).join(' and ') || 'Google Takeout';
    return `Built from ${sources}${D.meta.demo ? ' (demo data)' : ''} on ${dayStr(D.meta.generated.slice(0, 10))}. `
      + `Place names: GeoNames${D.meta.gazetteer ? ` (${esc(D.meta.gazetteer)})` : ' not installed'}. Your photos and data stay on this computer.`;
  }

  function selectionSummary() {
    const path = state.path;
    let stay = '';
    if (path.length === 1 && homeOfTag(path[0]) != null) {  // just a place: how long you lived there
      const id = homeOfTag(path[0]);
      const [p, v] = splitTag(path[0]);
      const sel = p === 'stay' ? [periodById.get(Number(v))] : staysOf.get(id);
      const total = sel.reduce((s, x) => s + x.days, 0);
      stay = sel.length === 1 ? `${span(sel[0].start, sel[0].end)} · ${duration(total)} · ` : `${plural(sel.length, 'stay')} · ${duration(total)} in total · `;
    }
    if (!PH) return stay + (phPromise ? 'counting photos…' : '');
    const ids = matching(path);
    if (!ids.length) return stay + 'no photos';
    const days = new Set(ids.map((i) => PH.photos[i][0])).size;
    // how many times: the trips these photos are from (a place you only visited: every visit is a trip)
    const trips = path.some((t) => homeOfTag(t) != null) ? 0 : new Set(ids.map((i) => PH.units[i]).filter((u) => u.startsWith('trip#'))).size;
    const onTrips = trips > 1 || (trips === 1 && !path.some((t) => kindOf(t) === 'trips'));  // not "on 1 trip" for a trip
    return `${stay}${plural(ids.length, 'photo')} on ${plural(days, 'day')}${onTrips ? `, on ${plural(trips, 'trip')}` : ''}`
      + (stay ? '' : ` · ${span(PH.photos[ids[0]][0], PH.photos[ids[ids.length - 1]][0])}`);
  }
  const countOf = (ids) => (ids.length ? `${plural(ids.length, 'photo')} on ${plural(new Set(ids.map((i) => PH.photos[i][0])).size, 'day')}` : 'no photos');
  /** If a place you lived in more than once is selected: pick one stay or all of them. */
  function stayChips() {
    const i = state.path.findIndex((t) => { const h = homeOfTag(t); return h != null && staysOf.get(h).length > 1; });
    if (i < 0) return '';
    const t = state.path[i];
    const id = homeOfTag(t);
    const opts = [[`home:${id}`, 'All stays'], ...staysOf.get(id).map((s) => [`stay:${s.id}`, span(s.start, s.end)])];
    return `<div class="chips" data-i="${i}">` + opts.map(([tag, l]) =>
      `<button type="button" class="chip" data-tag="${tag}" aria-pressed="${tag === t}">${esc(l)}</button>`).join('') + '</div>';
  }
  function renderHead() {
    const path = state.view === 'home' ? [] : state.path;
    $('subtitle').hidden = path.length > 0;
    const head = $('place-head');
    head.hidden = !path.length;
    if (!path.length) return;
    const crumbs = path.map((t, i) => {
      const last = i === path.length - 1;
      return `<span class="crumb${last ? ' focus' : ''}"><button type="button" class="go" data-i="${i}" title="${last ? 'Show the photos' : 'Go back to here'}">`
        + `<i class="dot ${kindOf(t)}"></i>${esc(labelOf(t))}</button>`
        + `<button type="button" class="x" data-i="${i}" title="Remove from the selection" aria-label="Remove ${esc(labelOf(t))}">×</button></span>`;
    }).join('<span class="sep" aria-hidden="true">›</span>');
    const cmp = state.view === 'timeline' && state.cmp;
    const cmpLine = cmp ? `<p class="summary cmp"><i class="cmp-key b"></i>Compared with <b>${esc(cmp.map(labelOf).join(' › '))}</b>`
      + (PH ? ` · ${esc(countOf(matching(cmp)))}` : '') + ' <button type="button" class="cmp-x" id="cmp-x" title="Stop comparing">×</button></p>' : '';
    head.innerHTML = `<div class="row"><button type="button" class="back" id="back">← All ${MAIN_LABEL[state.main].toLowerCase()}</button>`
      + `<nav class="crumbs" aria-label="Selection">${crumbs}</nav></div><p class="summary">${cmp ? '<i class="cmp-key a"></i>' : ''}${esc(selectionSummary())}`
      + ' <button type="button" class="rv-go rec-go" id="rec-go" title="Write down what you remember about this: a few questions made from its photos help you start. Type, or just speak.">✎ Record memories</button>'
      + `${state.view === 'review' ? '' : ' <button type="button" class="rv-go" id="rv-go" title="The story of this selection: trips, people, firsts, your memories, photos">Review ›</button>'}`
      + `${path.some((t) => t.startsWith('trip:')) && !(state.view === 'globe' && RP.on) ? ' <button type="button" class="rv-go" id="rp-go" title="Play it day by day on the globe, with its photos">▶ Replay</button>' : ''}</p>${cmpLine}${stayChips()}`;
    $('rv-go')?.addEventListener('click', () => { go({ view: 'review' }); $('stats-view').scrollTop = 0; });
    $('rec-go').addEventListener('click', recordSelection);
    $('rp-go')?.addEventListener('click', () => replayOnGlobe(path));
    if (cmp) $('cmp-x').addEventListener('click', () => go({ cmp: null }));
    $('back').addEventListener('click', () => go({ path: [] }));
    head.querySelectorAll('.crumb .go').forEach((b) => b.addEventListener('click', () => {
      const i = Number(b.dataset.i);
      if (i === path.length - 1) openPhotos(); else backTo(i);
    }));
    head.querySelectorAll('.crumb .x').forEach((b) => b.addEventListener('click', () => {
      go({ path: path.filter((_, j) => j !== Number(b.dataset.i)) });
    }));
    head.querySelectorAll('.chip').forEach((b) => b.addEventListener('click', () => {
      const i = Number(b.parentNode.dataset.i);
      go({ path: path.map((t, j) => (j === i ? b.dataset.tag : t)) });
    }));
  }

  // ------------------------------------------------------------ timeline view
  // Four lanes over one time axis. Away: each trip an arc, as high as it went far from home (log scale).
  // Lived: the step chart of where you lived. People: the days your most photographed people are in
  // your photos. Photos: a strip of pictures, and how many you took. Scroll to zoom, drag to pan.
  const shortLen = (days) => (days < 60 ? `${Math.max(1, Math.round(days / 7))} wk` : days < 730 ? `${Math.round(days / 30.44)} mo` : `${(days / 365.25).toFixed(1)} y`);
  const fmtMon = new Intl.DateTimeFormat('en', { month: 'short', timeZone: 'UTC' });
  const tripById = new Map(D.trips.map((t) => [t.id, t]));
  function kmBetween(a, b) {
    const r = Math.PI / 180;
    const h = Math.sin(((b.lat - a.lat) * r) / 2) ** 2 + Math.cos(a.lat * r) * Math.cos(b.lat * r) * Math.sin(((b.lon - a.lon) * r) / 2) ** 2;
    return 12742 * Math.asin(Math.sqrt(Math.min(1, h)));
  }
  /** How far a trip went from the place you lived in then, and to which of its places. */
  const tripFar = new Map(D.trips.map((t) => {
    const home = placeById.get(t.baseId);
    let far = { km: 0, id: t.placeIds[0] };
    t.placeIds.forEach((id) => {
      const p = placeById.get(id);
      const d = home && p ? kmBetween(home, p) : 0;
      if (d > far.km) far = { km: d, id };
    });
    return [t.id, far];
  }));
  /** A trip's name on its arc: "Japan" rather than "Japan · Germany". */
  function tripShort(t) {
    const parts = t.name.split(' · ');
    if (parts.length < 2) return t.name;
    const c = placeById.get(tripFar.get(t.id).id)?.country;
    return parts.includes(c) ? c : parts[0];
  }
  const lowerBound = (n, at, t) => {  // first k < n with at(k) >= t
    let lo = 0;
    let hi = n;
    while (lo < hi) { const m = (lo + hi) >> 1; if (at(m) < t) lo = m + 1; else hi = m; }
    return lo;
  };
  const firstDay = (list, t) => lowerBound(list.length, (k) => list[k][0], t);

  /** Time on the x axis, squeezed where you took few photos: a month is as wide as its photo days (full
      width from 5 on), a month without any a thirtieth, and full width around a move. u(t) runs from
      0 to 1; the view shows the part between TL.u0 and TL.u1. */
  let TS = null;
  function timeScale() {
    if (TS) return TS;
    const d0 = new Date(T0);
    const y0 = d0.getUTCFullYear();
    const m0 = d0.getUTCMonth();
    const idx = (t) => { const d = new Date(t); return (d.getUTCFullYear() - y0) * 12 + d.getUTCMonth() - m0; };
    const n = idx(T1 - 1) + 1;
    const pd = new Array(n).fill(0);
    D.days.forEach((d) => { const k = idx(ms(d.d)); if (k >= 0 && k < n) pd[k]++; });
    const raw = pd.map((c) => (c ? 0.15 + 0.85 * Math.min(1, c / 5) : 0.035));
    const w = raw.map((v, k) => 0.25 * (raw[k - 1] ?? v) + 0.5 * v + 0.25 * (raw[k + 1] ?? v));  // no jitter month to month
    D.moves.forEach((mv) => { const k = idx(ms(mv.date)); if (k >= 0 && k < n) w[k] = Math.max(w[k], 0.8); });
    const cum = [0];
    w.forEach((v) => cum.push(cum[cum.length - 1] + v));
    const total = cum[n];
    const start = (k) => Math.min(Math.max(Date.UTC(y0, m0 + k, 1), T0), T1);
    const u = (t) => {
      const k = clamp(idx(t), 0, n - 1);
      const f = clamp((t - start(k)) / (start(k + 1) - start(k) || 1), 0, 1);
      return (cum[k] + f * w[k]) / total;
    };
    const t = (v) => {
      const c = clamp(v, 0, 1) * total;
      const k = clamp(lowerBound(n + 1, (j) => cum[j], c) - 1, 0, n - 1);
      return start(k) + clamp((c - cum[k]) / (w[k] || 1), 0, 1) * (start(k + 1) - start(k));
    };
    TS = { u, t, n, w, total, start, idx };
    return TS;
  }

  const TL = { zoomKey: null, want: null, cmp: null, u0: 0, u1: 1, raf: 0, anim: 0, drag: null, panned: 0, input: 0, geo: null, thumbs: new Map(), data: null, sel: null, wait: false, later: 0 };
  /** Photos per day, and per person the days they're in photos: from the photo index (with the people
      the face model found) once it's loaded, from data.js until then. */
  function tlData() {
    const key = PH ? `ph:${PH.faceVersion}` : 'days';
    if (TL.data && TL.data.key === key) return TL.data;
    const perDay = new Map();
    const byPerson = new Map();
    const add = (name, d, n) => {
      let m = byPerson.get(name);
      if (!m) byPerson.set(name, (m = new Map()));
      m.set(d, (m.get(d) || 0) + n);
    };
    if (PH) {
      PH.photos.forEach((r, i) => {
        perDay.set(r[0], (perDay.get(r[0]) || 0) + 1);
        for (const t of PH.tags[i]) if (t.startsWith('person:')) add(t.slice(7), r[0], 1);
      });
    } else {
      D.days.forEach((d) => { perDay.set(d.d, d.n); (d.pe || []).forEach((name) => add(name, d.d, 0)); });
    }
    const list = (m) => [...m].map(([d, n]) => [ms(d), n, d]).sort((a, b) => a[0] - b[0]);
    TL.data = {
      key,
      days: list(perDay),
      people: [...byPerson].map(([name, m]) => ({ name, days: list(m) }))
        .sort((a, b) => b.days.length - a.days.length || a.name.localeCompare(b.name)),
    };
    return TL.data;
  }
  /** The current selection: its photos per day, its trips, and per person the days with a photo of them in it. */
  function tlSel() {
    if (!PH || !state.path.length) return null;
    const key = `${state.path.join('\n')}|${PH.faceVersion}`;
    if (TL.sel && TL.sel.key === key) return TL.sel;
    const ids = matching(state.path);
    const perDay = new Map();
    const people = new Map();
    const trips = new Set();
    ids.forEach((i) => {
      const d = PH.photos[i][0];
      perDay.set(d, (perDay.get(d) || 0) + 1);
      for (const t of PH.tags[i]) {
        if (!t.startsWith('person:')) continue;
        let s = people.get(t.slice(7));
        if (!s) people.set(t.slice(7), (s = new Set()));
        s.add(d);
      }
      const u = PH.units[i];
      if (u.startsWith('trip#')) trips.add(Number(u.slice(5)));
    });
    TL.sel = { key, ids, perDay, people, trips };
    return TL.sel;
  }
  function photoTimes() {
    if (!PH.times) PH.times = Float64Array.from(PH.photos, (r) => ms(r[0]));
    return PH.times;
  }
  /** The photo in the middle of [ta, tb), from `ids` if given (positions in date order). */
  function pickPhoto(ta, tb, ids) {
    const T = photoTimes();
    const n = ids ? ids.length : T.length;
    const at = ids ? (k) => T[ids[k]] + DAY / 2 : (k) => T[k] + DAY / 2;
    const lo = lowerBound(n, at, ta);
    const hi = lowerBound(n, at, tb);
    if (hi <= lo) return null;
    const k = lo + ((hi - lo) >> 1);
    return ids ? ids[k] : k;
  }
  /** Positions of the photos of day d (yyyy-mm-dd) that carry every tag in `need`. */
  function photosOfDay(d, need = []) {
    const T = photoTimes();
    const t = ms(d);
    const out = [];
    for (let i = lowerBound(T.length, (k) => T[k], t); i < T.length && T[i] === t; i++) {
      if (need.every((x) => PH.tags[i].includes(x))) out.push(i);
    }
    return out;
  }
  const dayPhotos = (d, need = []) => ({
    mode: 'day', kind: 'years', title: dayStr(d), sub: need.map(phrase).join(' · ') || 'that day', note: '', tags: need, day: d,
    ids: () => photosOfDay(d, need),
  });
  /** Open a photo in the lightbox, with the photos of its trip (or its day) in the panel behind it. */
  function openPhotoAt(i) {
    const u = PH.units[i];
    const trip = u.startsWith('trip#') ? tripById.get(Number(u.slice(5))) : null;
    showDrawer({ ...(trip ? tripSelection(trip) : dayPhotos(PH.photos[i][0])), focus: i });
  }
  /** A photo from the middle of a trip, for its tooltip. */
  function tripPhoto(t) {
    if (!PH || serverOk !== true) return '';
    const i = pickPhoto(ms(t.start), ms(t.end) + DAY);
    return i == null ? '' : `<img class="tip-photo" src="${photoUrl(i, 'thumb')}" alt="" onerror="this.remove()">`;
  }

  // zoom and pan
  const tlSpan = () => TL.u1 - TL.u0;
  function tlDraw() {
    if (!TL.raf) TL.raf = requestAnimationFrame(() => { TL.raf = 0; if (state.view === 'timeline') renderTimeline(); });
  }
  /** The narrowest view around u: two weeks. */
  function tlMinSpan(u) {
    const S = timeScale();
    const t = S.t(u);
    return Math.max(1e-5, S.u(t + 7 * DAY) - S.u(t - 7 * DAY));
  }
  function tlZoom(f, at) {
    TL.anim++;
    TL.input = performance.now();
    const s = tlSpan();
    const c = TL.u0 + at * s;
    const ns = clamp(s * f, tlMinSpan(c), 1);
    TL.u0 = clamp(c - at * ns, 0, 1 - ns);
    TL.u1 = TL.u0 + ns;
    tlDraw();
  }
  function tlPanTo(u0) {
    const s = tlSpan();
    TL.u0 = clamp(u0, 0, 1 - s);
    TL.u1 = TL.u0 + s;
    tlDraw();
  }
  function tlAnimate(u0, u1) {
    const s = clamp(u1 - u0, tlMinSpan((u0 + u1) / 2), 1);
    const a = clamp((u0 + u1) / 2 - s / 2, 0, 1 - s);
    const to = [a, a + s];
    const from = [TL.u0, TL.u1];
    const id = ++TL.anim;
    if (document.hidden || matchMedia('(prefers-reduced-motion: reduce)').matches) {
      [TL.u0, TL.u1] = to;
      tlDraw();
      return;
    }
    const t0 = performance.now();
    const step = (now) => {
      if (TL.anim !== id || state.view !== 'timeline') return;
      const k = Math.min(1, (now - t0) / 420);
      const e = k < 0.5 ? 4 * k ** 3 : 1 - (-2 * k + 2) ** 3 / 2;
      TL.u0 = from[0] + (to[0] - from[0]) * e;
      TL.u1 = from[1] + (to[1] - from[1]) * e;
      renderTimeline();
      if (k < 1) requestAnimationFrame(step);
    };
    requestAnimationFrame(step);
  }
  /** Zoom to the time from a to b, with a little room on both sides. */
  function tlTo(a, b) {
    const S = timeScale();
    const u0 = S.u(a);
    const u1 = S.u(b);
    const pad = (u1 - u0) * 0.04;
    tlAnimate(Math.max(0, u0 - pad), Math.min(1, u1 + pad));
  }
  function tlZoomBy(f) {
    const c = (TL.u0 + TL.u1) / 2;
    const s = tlSpan() * f;
    tlAnimate(c - s / 2, c + s / 2);
  }
  function tlPanBy(frac) {
    const s = tlSpan();
    const u0 = clamp(TL.u0 + frac * s, 0, 1 - s);
    tlAnimate(u0, u0 + s);
  }
  /** Click a stay or a place: select it (keeping people and the like) and zoom to it. */
  function tlSelectHome(tag, a, b) {
    tlTo(a, b);
    const path = [tag, ...state.path.filter((t) => homeOfTag(t) == null)];
    TL.zoomKey = tlKey(path, null);  // zoomed already: to the whole stay, not just its photos
    if (path.join('\n') !== state.path.join('\n')) go({ path });
  }
  /** From when to when a selection goes: its first photo to its last. Before the photo index is in, from the dates
   *  of its stays, trips and years, when those are all it has (null otherwise: try again once it's in). */
  function tlSpanOf(path) {
    if (PH) {
      const ids = path === state.path ? tlSel()?.ids || [] : matching(path);
      if (!ids.length) return [T0, T1];
      const T = photoTimes();
      let a = Infinity;
      let b = -Infinity;
      for (const i of ids) { if (T[i] < a) a = T[i]; if (T[i] > b) b = T[i]; }
      return [a, b + DAY];
    }
    let a = T0;
    let b = T1;
    for (const t of path) {
      const [k, v] = splitTag(t);
      let r;
      if (k === 'home') { const ss = staysOf.get(Number(v)); r = ss && [ms(ss[0].start), ms(ss[ss.length - 1].end) + DAY]; }
      else if (k === 'stay') { const st = periodById.get(Number(v)); r = st && [ms(st.start), ms(st.end) + DAY]; }
      else if (k === 'trip') { const ts = tripsByName.get(v) || []; r = ts.length && [Math.min(...ts.map((x) => ms(x.start))), Math.max(...ts.map((x) => ms(x.end))) + DAY]; }
      else if (k === 'year') r = [Date.UTC(Number(v), 0, 1), Date.UTC(Number(v) + 1, 0, 1)];
      if (!r) return null;
      a = Math.max(a, r[0]);
      b = Math.min(b, r[1]);
    }
    return b > a ? [a, b] : null;
  }
  /** The timeline follows the selection: when you open it, or the selection changes, it zooms to the selection's
   *  time (all of it with nothing selected). In between, zooming and panning are yours. */
  const tlKey = (path, cmp) => `${path.join('\n')}|${(cmp || []).join('\n')}`;
  function tlFollow() {
    const key = tlKey(state.path, state.cmp);
    if (TL.want) {  // Claude asked for a stretch of time ("spring 2021", around a first meeting)
      const [a, b] = TL.want;
      TL.want = null;
      TL.zoomKey = key;
      tlTo(Math.max(T0, a), Math.min(T1, b));
      return;
    }
    if (TL.zoomKey === key) return;
    let span = state.path.length ? tlSpanOf(state.path) : [T0, T1];
    if (span && state.cmp) {  // comparing: both selections in view
      const o = tlSpanOf(state.cmp);
      span = o && [Math.min(span[0], o[0]), Math.max(span[1], o[1])];
    }
    if (!span) return;
    TL.zoomKey = key;
    tlTo(Math.max(T0, span[0]), Math.min(T1, span[1]));
  }
  /** Comparing: per selection, its photos per day (the two rows of the Compare lane). */
  function tlCmp() {
    if (!state.cmp || !PH) return null;
    const key = `${tlKey(state.path, state.cmp)}|${PH.faceVersion}`;
    if (TL.cmp && TL.cmp.key === key) return TL.cmp;
    const row = (path) => {
      const per = new Map();
      const ids = path.length ? matching(path) : PH.photos.map((_, i) => i);
      ids.forEach((i) => { const d = PH.photos[i][0]; per.set(d, (per.get(d) || 0) + 1); });
      return { path, photos: ids.length, days: [...per].map(([d, n]) => [ms(d), n, d]).sort((x, y) => x[0] - y[0]) };
    };
    TL.cmp = { key, rows: [row(state.path), row(state.cmp)] };
    return TL.cmp;
  }
  const tlStay = (p) => tlSelectHome(staysOf.get(p.placeId).length > 1 ? `stay:${p.id}` : `home:${p.placeId}`, ms(p.start), ms(p.end) + DAY);
  function tlPlace(id) {
    const s = staysOf.get(id);
    tlSelectHome(`home:${id}`, ms(s[0].start), ms(s[s.length - 1].end) + DAY);
  }
  function tlPerson(name) {
    const tag = `person:${name}`;
    go({ path: state.path.includes(tag) ? state.path.filter((t) => t !== tag) : [...state.path, tag] });
  }
  function rangeText(a, b) {
    const days = (b - a) / DAY;
    const ya = new Date(a).getUTCFullYear();
    const yb = new Date(b - 1).getUTCFullYear();
    if (days > 3 * 365) return ya === yb ? String(ya) : `${ya} – ${yb}`;
    if (days > 75) return `${fmtM.format(a)} – ${fmtM.format(b - 1)}`;
    return `${fmtD.format(a)} – ${fmtD.format(b - 1)}`;
  }

  {
    const host = $('timeline-view');
    const plotAt = (e) => {
      const g = TL.geo;
      const x = e.clientX - host.getBoundingClientRect().left;
      return clamp((x - g.L) / g.PW, 0, 1);
    };
    host.addEventListener('wheel', (e) => {
      if (state.view !== 'timeline' || !TL.geo) return;
      e.preventDefault();
      tip.hidden = true;
      const k = e.deltaMode === 1 ? 16 : e.deltaMode === 2 ? 400 : 1;
      const dx = e.deltaX * k;
      const dy = e.deltaY * k;
      if (e.shiftKey || Math.abs(dx) > Math.abs(dy)) {  // sideways: pan
        TL.anim++;
        TL.input = performance.now();
        tlPanTo(TL.u0 + ((Math.abs(dx) > Math.abs(dy) ? dx : dy) / TL.geo.PW) * tlSpan());
      } else {
        tlZoom(Math.exp(clamp(dy, -300, 300) * (e.ctrlKey ? 0.01 : 0.002)), plotAt(e));  // ctrl: pinch on a trackpad
      }
    }, { passive: false });
    host.addEventListener('pointerdown', (e) => {
      if (state.view !== 'timeline' || e.button !== 0 || !TL.geo || e.target.closest('button')) return;
      TL.drag = { x: e.clientX, u0: TL.u0, moved: false };
    });
    addEventListener('pointermove', (e) => {
      const d = TL.drag;
      if (!d) return;
      const dx = e.clientX - d.x;
      if (!d.moved && Math.abs(dx) < 4) return;
      if (!d.moved) { d.moved = true; dragging = true; tip.hidden = true; host.classList.add('panning'); }
      TL.anim++;
      TL.input = performance.now();
      tlPanTo(d.u0 - (dx / TL.geo.PW) * tlSpan());
    });
    addEventListener('pointerup', () => {
      const d = TL.drag;
      if (!d) return;
      TL.drag = null;
      if (d.moved) { TL.panned = performance.now(); dragging = false; host.classList.remove('panning'); tlDraw(); }
    });
    // a drag isn't a click on whatever it started on
    host.addEventListener('click', (e) => { if (performance.now() - TL.panned < 350) { e.stopPropagation(); e.preventDefault(); } }, true);
    host.addEventListener('dblclick', (e) => {
      if (!TL.geo || e.target.closest('.trip-g, .hit, .badge, .link, .thumbs, .pband, button')) return;
      tlZoom(e.shiftKey ? 2.5 : 0.4, plotAt(e));
    });
  }

  function renderTimeline() {
    const host = $('timeline-view');
    host.replaceChildren();
    tip.hidden = true;
    if (serverOk == null) checkServer().then(() => tlDraw());  // trip tooltips and the photo strip need serve.py
    if (!PH && !TL.wait) { TL.wait = true; photoData().then(() => tlDraw(), () => {}); }
    const W = Math.max(host.clientWidth || innerWidth, 320);
    const Hwin = host.clientHeight || innerHeight;
    const top = Math.max(100, document.querySelector('.hud-left').getBoundingClientRect().bottom + 44);
    const L = 136;  // the plot runs from L to R; names and scales sit left of it
    const R = W - 32;
    const PW = R - L;
    TL.geo = { L, PW };
    const S = timeScale();
    const vspan = tlSpan();
    const X = (t) => L + ((S.u(t) - TL.u0) / vspan) * PW;
    const tA = S.t(TL.u0);
    const tB = S.t(TL.u1);
    const data = tlData();
    const sel = tlSel();
    const thumbs = serverOk === true && !!PH;

    // the selection from the graph stays selected here: its place, its trips, its people, its photos
    const homeTag = state.path.find((t) => homeOfTag(t) != null);
    const focus = homeTag ? homeOfTag(homeTag) : null;
    const stays = focus == null ? null : homeTag.startsWith('stay:') ? [periodById.get(Number(splitTag(homeTag)[1]))] : staysOf.get(focus);
    const lit = (periodId) => !stays || stays.some((p) => p.id === periodId);
    const tripOn = (t) => (sel ? sel.trips.has(t.id) : lit(t.periodId));

    // lane sizes: Away gets the room the others leave
    const GAP = 30;  // between lanes, with the lane's name in it
    const AXIS = 46;  // under Away: the time axis
    const rowH = clamp(Math.round((Hwin - top) / 32), 17, 24);
    const livedH = homeIds.length * rowH;
    const pRow = 15;
    const photosH = thumbs ? 64 : 30;
    // People: whoever you selected, then the 5 people (Settings › Display) on the most days in the part of time in view.
    // The lane keeps its height while you zoom; rows just change who's in them.
    const picked = state.path.filter((t) => t.startsWith('person:')).map((t) => t.slice(7));
    const here = (p) => {  // days and photos of p in view
      let n = 0;
      const lo = firstDay(p.days, tA - DAY + 1);
      const hi = firstDay(p.days, tB);
      for (let i = lo; i < hi; i++) n += p.days[i][1];
      return { days: hi - lo, photos: n };
    };
    const counted = data.people.filter((p) => p.name !== ME || picked.includes(p.name)).map((p) => ({ ...p, here: here(p) }));
    const ranked = [...picked.map((n) => counted.find((p) => p.name === n) || { name: n, days: [], here: { days: 0, photos: 0 } }),
      ...counted.filter((p) => !picked.includes(p.name) && p.here.days > 0)
        .sort((a, b) => b.here.days - a.here.days || b.here.photos - a.here.photos || b.days.length - a.days.length)];
    const hintTop = document.querySelector('.hud-bottom').getBoundingClientRect().top - host.getBoundingClientRect().top;
    const avail = Math.min(Hwin - 48, hintTop - 14) - top;
    const peopleH = (n) => (n ? n * pRow + GAP : 0);
    let nP = Math.max(picked.length, Math.min(counted.length, clamp(Number(store.get('tl-people', 5)) || 5, 1, 12)));
    const cmpRow = pRow + 4;
    const cmpH = state.cmp ? 2 * cmpRow + GAP : 0;
    let awayH = avail - AXIS - livedH - GAP - photosH - peopleH(nP) - cmpH;
    while (awayH < 140 && nP > Math.max(2, picked.length)) { nP--; awayH += pRow; }
    awayH = clamp(awayH, 110, 340);
    const rows = ranked.slice(0, nP);
    const base = top + awayH;
    const livedTop = base + AXIS;
    const cmpTop = livedTop + livedH + GAP;
    const peopleTop = cmpTop + cmpH;
    const photosTop = peopleTop + peopleH(nP);
    const end = photosTop + photosH;
    const H = Math.max(Hwin, end + 48);

    const chart = el('svg', { width: W, height: H, class: 'tl', role: 'img', 'aria-label': 'Timeline: your trips, where you lived, who was in your photos, and your photos, over time' }, host);
    const defs = el('defs', {}, chart);
    const pat = el('pattern', { id: 'tl-squeeze', width: 6, height: 6, patternUnits: 'userSpaceOnUse', patternTransform: 'rotate(45)' }, defs);
    el('line', { x1: 0, y1: 0, x2: 0, y2: 6, class: 'squeeze-hatch' }, pat);
    el('rect', { x: L, y: 0, width: PW, height: H }, el('clipPath', { id: 'tl-clip' }, defs));
    el('rect', { class: 'tl-bg', x: 0, y: 0, width: W, height: H }, chart);
    const g = el('g', { 'clip-path': 'url(#tl-clip)' }, chart);  // everything that moves with time
    const title = (s, y) => txt(chart, s, { x: 18, y, class: 'lane-title' });

    // quiet months, squeezed: hatched
    const k0 = clamp(S.idx(tA), 0, S.n - 1);
    const k1 = clamp(S.idx(tB - 1), 0, S.n - 1);
    for (let k = k0; k <= k1; k++) {
      if (S.w[k] >= 0.3) continue;
      let j = k;
      while (j + 1 <= k1 && S.w[j + 1] < 0.3) j++;
      const a = X(S.start(k));
      const b = X(S.start(j + 1));
      if (b - a >= 3) el('rect', { x: a, y: top - 6, width: b - a, height: end - top + 6, class: 'squeezed' }, g);
      k = j;
    }

    // the time axis under Away: years, or months, or days, as the zoom allows; grid lines through every lane
    const grid = el('g', { class: 'grid' }, g);
    const vline = (x, cls) => { if (x > L + 0.5 && x < R) el('line', { x1: x, x2: x, y1: top - 6, y2: end, class: cls }, grid); };
    const axisY = base + 18;
    let axisRight = -Infinity;
    const axisLabel = (s, x, cls, zoom, note = 'Click to zoom in') => {
      const w = s.length * 6.6;
      if (x - w / 2 < Math.max(axisRight + 6, L - 4) || x + w / 2 > R + 4) return null;
      axisRight = x + w / 2;
      const t = txt(chart, s, { x, y: axisY, 'text-anchor': 'middle', class: `axis-label${cls ? ` ${cls}` : ''}` });
      if (zoom) {
        t.classList.add('link');
        tipOn(t, () => `<b>${esc(zoom[2])}</b>${muted(note)}`);
        t.addEventListener('click', () => tlTo(zoom[0], zoom[1]));
      }
      return t;
    };
    const fullMonth = PW / (vspan * S.total);  // how wide a month with photos on most days is
    if (fullMonth < 30) {
      const ys = [];
      for (let y = new Date(tA).getUTCFullYear(); y <= new Date(tB - 1).getUTCFullYear(); y++) {
        const s0 = Math.max(Date.UTC(y, 0, 1), T0);
        const s1 = Math.min(Date.UTC(y + 1, 0, 1), T1);
        // quiet: much narrower than a year with photos most days would be, so squeezed
        ys.push({ y, s0, s1, x0: X(s0), a: Math.max(L, X(s0)), b: Math.min(R, X(s1)), quiet: X(s1) - X(s0) < 0.45 * fullMonth * 12 * ((s1 - s0) / (365.25 * DAY)) });
      }
      for (let k = 0; k < ys.length;) {
        const Y = ys[k];
        vline(Y.x0, 'year');
        if (!Y.quiet) {
          const w = Y.b - Y.a;
          if (w >= 16) axisLabel(w >= 42 ? String(Y.y) : yy(String(Y.y)), (Y.a + Y.b) / 2, '', [Y.s0, Y.s1, String(Y.y)]);
          k++;
          continue;
        }
        let j = k;  // a run of quiet years shares one label
        while (j + 1 < ys.length && ys[j + 1].quiet) j++;
        const a = Y.a;
        const b = ys[j].b;
        const label = j > k ? (b - a >= 58 ? `${Y.y}–${String(ys[j].y).slice(2)}` : b - a >= 34 ? `${yy(String(Y.y))}–${String(ys[j].y).slice(2)}` : '') : b - a >= 18 ? yy(String(Y.y)) : '';
        if (label) axisLabel(label, (a + b) / 2, 'squeezed-label', [Y.s0, ys[j].s1, j > k ? `${Y.y} – ${ys[j].y}` : String(Y.y)], 'Few photos, so squeezed · click to zoom in');
        k = j + 1;
      }
    } else if (fullMonth < 280) {
      let first = true;
      for (let k = k0; k <= k1; k++) {
        const s0 = S.start(k);
        const s1 = S.start(k + 1);
        const x0 = X(s0);
        const a = Math.max(L, x0);
        const b = Math.min(R, X(s1));
        const d = new Date(s0);
        const jan = d.getUTCMonth() === 0;
        vline(x0, jan ? 'year' : 'month');
        if (b - a < 24) continue;
        const yr = String(d.getUTCFullYear());
        const s = jan ? yr : first && b - a >= 46 ? `${fmtMon.format(s0)} ’${yr.slice(2)}` : fmtMon.format(s0);
        if (axisLabel(s, (a + b) / 2, jan ? 'year' : '', [s0, s1, fmtM.format(s0)])) first = false;
      }
    } else {
      let first = true;
      for (let t = Math.floor(tA / DAY) * DAY; t <= tB; t += DAY) {
        const x0 = X(t);
        const x1 = X(t + DAY);
        const d = new Date(t);
        const dom = d.getUTCDate();
        if (dom === 1) vline(x0, d.getUTCMonth() === 0 ? 'year' : 'month');
        else if (x1 - x0 >= 9 && x0 > L && x0 < R) el('line', { x1: x0, x2: x0, y1: base, y2: base + 4, class: 'tick' }, grid);
        if (!(x1 - x0 >= 26 || [1, 8, 15, 22].includes(dom))) continue;
        const s = dom === 1 || first ? `${dom} ${fmtMon.format(t)}${dom === 1 && d.getUTCMonth() === 0 ? ` ${d.getUTCFullYear()}` : ''}` : String(dom);
        if (axisLabel(s, (x0 + x1) / 2, dom === 1 ? 'year' : '')) first = false;
      }
    }

    // Away: an arc per trip, as wide as the trip was long and as high as it went far from home
    title('Away', top - 14);
    const kmMin = D.meta.params?.radiusKm || 20;
    const kmMax = Math.max(500, ...[...tripFar.values()].map((f) => f.km));
    const hOf = (k) => 8 + (awayH - 28) * clamp(Math.log(Math.max(k, kmMin) / kmMin) / Math.log(kmMax / kmMin), 0, 1);
    [100, 1000, 10000].forEach((k) => {
      if (k > kmMax * 1.15 || k < kmMin * 2) return;
      const y = Math.round(base - hOf(k)) + 0.5;
      el('line', { x1: L, x2: R, y1: y, y2: y, class: 'km-guide' }, chart);
      txt(chart, `${num(k)} km`, { x: L - 12, y, dy: '0.35em', 'text-anchor': 'end', class: 'km-label' });
    });
    el('line', { x1: L, x2: R, y1: base + 0.5, y2: base + 0.5, class: 'tl-base' }, chart);
    txt(chart, 'home', { x: L - 12, y: base, dy: '0.35em', 'text-anchor': 'end', class: 'km-label' });
    const arcs = el('g', { class: 'arcs' }, g);
    const vis = D.trips.filter((t) => ms(t.end) + DAY >= tA && ms(t.start) <= tB).map((t) => {
      const a = X(ms(t.start));
      const b = X(ms(t.end) + DAY);
      const far = tripFar.get(t.id);
      return { t, a, b, mid: (a + b) / 2, h: hOf(far.km), km: far.km, on: tripOn(t) };
    }).sort((p, q) => q.h - p.h);  // short trips on top, so you can reach them
    vis.forEach((v) => {
      // a trip with room is an arc from its first day to its last; a narrow one a stem with a dot on top
      const tip0 = f1(base - v.h);
      const tg = el('g', { class: `trip-g${v.on ? '' : ' dim'}` }, arcs);
      if (v.b - v.a >= 8) {
        const c = f1(base - 1.33 * v.h);
        el('path', { d: `M${f1(v.a)},${base}C${f1(v.a)},${c} ${f1(v.b)},${c} ${f1(v.b)},${base}`, class: 'arc' }, tg);
      } else {
        el('line', { x1: f1(v.mid), x2: f1(v.mid), y1: base, y2: tip0, class: 'stem' }, tg);
      }
      el('circle', { cx: f1(v.mid), cy: tip0, r: f1(clamp(1.6 + 0.55 * Math.sqrt(v.t.days), 2.2, 4.5)), class: 'apex' }, tg);
      el('circle', { cx: f1(v.mid), cy: tip0, r: 7, class: 'apex-hit' }, tg);
      tipOn(tg, () => tripPhoto(v.t) + tripTip(v.t) + muted(`${num(Math.max(10, Math.round(v.km / 10) * 10))} km from ${esc(pname(v.t.baseId))} · click to see the photos`) + noteTip(`trip:${v.t.name}`));
      tg.addEventListener('click', () => showDrawer(tripSelection(v.t, state.path)));
    });
    // names on the arcs that have room: far and long trips first
    const placed = [];
    const weight = (v) => v.km * Math.sqrt(v.t.days);
    [...vis].filter((v) => v.on || !sel).sort((p, q) => q.on - p.on || weight(q) - weight(p)).forEach((v) => {
      const s = tripShort(v.t);
      const w = s.length * 6.2 + 6;
      const y = base - v.h - 7;
      const bx = [v.mid - w / 2, v.mid + w / 2, y - 11, y + 3];
      if (bx[0] < L || bx[1] > R || bx[2] < top - 26) return;
      if (placed.some((q) => bx[0] < q[1] && bx[1] > q[0] && bx[2] < q[3] && bx[3] > q[2])) return;
      placed.push(bx);
      txt(chart, s, { x: f1(v.mid), y: f1(y), 'text-anchor': 'middle', class: 'arc-label' });
    });

    // Lived: the step chart
    title('Lived', livedTop - 10);
    const yc = (id) => livedTop + homeIds.indexOf(id) * rowH + rowH / 2;
    homeIds.forEach((id) => {
      const dim = focus != null && id !== focus ? ' dim' : '';
      const t = fit(txt(chart, pname(id), { x: L - 12, y: yc(id), dy: '0.35em', 'text-anchor': 'end', class: `row-label link${dim}` }), L - 30);
      tipOn(t, () => `<b>${esc(pfull(id))}</b>${stayLines(id)}${muted(`${duration(daysLived(id))} in all · click to zoom in`)}`);
      t.addEventListener('click', () => tlPlace(id));
    });
    let line = '';
    D.periods.forEach((p, i) => {
      const y = yc(p.placeId);
      line += (i ? `V${y}` : `M${f1(X(ms(p.start)))},${y}`) + `H${f1(X(ms(p.end) + DAY))}`;
    });
    el('path', { d: line, class: `step${stays ? ' faded' : ''}` }, g);
    (stays || []).forEach((p) => el('path', { d: `M${f1(X(ms(p.start)))},${yc(p.placeId)}H${f1(X(ms(p.end) + DAY))}`, class: 'step on' }, g));
    D.periods.forEach((p) => {
      const a = Math.max(L, X(ms(p.start)));
      const b = Math.min(R, X(ms(p.end) + DAY));
      if (b < L || a > R) return;
      const label = shortLen(p.days);
      if (b - a >= label.length * 6 + 18) txt(g, label, { x: (a + b) / 2, y: yc(p.placeId) - 5, 'text-anchor': 'middle', class: `stretch-len${lit(p.id) ? '' : ' dim'}` });
      const r = el('rect', { class: 'hit', x: a, width: Math.max(6, b - a), y: yc(p.placeId) - rowH / 2, height: rowH, rx: 3 }, g);
      tipOn(r, () => periodTip(p, 'click to zoom in') + (noteTip(`stay:${p.id}`) || noteTip(`home:${p.placeId}`)));
      r.addEventListener('click', () => tlStay(p));
    });
    D.moves.forEach((mv) => {
      const x = X(ms(mv.date));
      if (x < L - 8 || x > R + 8) return;
      const near = focus == null || mv.from === focus || mv.to === focus;
      const b = el('g', { class: `badge${near ? '' : ' dim'}`, transform: `translate(${f1(x)},${yc(mv.to)})` }, g);
      el('circle', { r: 7.5 }, b);
      txt(b, mv.n, { dy: '0.35em' });
      tipOn(b, () => `<b>Move ${mv.n}</b><br>${esc(pname(mv.from))} → ${esc(pname(mv.to))}${muted(`${dayStr(mv.date)} · click to zoom in`)}`);
      b.addEventListener('click', () => { const p = periodById.get(mv.n); if (p) tlStay(p); });
    });

    // Compare: two selections, a tick for every day with photos of each (Claude's "2019 vs 2023", "Anna or Lena?")
    if (state.cmp) {
      const C = tlCmp();
      const t = title('Compare', cmpTop - 10);
      txt(chart, C ? `${plural(C.rows[0].days.length, 'day')} vs ${plural(C.rows[1].days.length, 'day')}` : 'counting photos…',
        { x: 18 + t.getComputedTextLength() + 8, y: cmpTop - 10, class: 'lane-note' });
      (C ? C.rows : []).forEach((row, r) => {
        const y = cmpTop + r * cmpRow;
        const name = row.path.length ? row.path.map(labelOf).join(' › ') : 'Everything';
        const lbl = fit(txt(chart, name, { x: L - 12, y: y + cmpRow / 2, dy: '0.35em', 'text-anchor': 'end', class: `row-label small cmp-${r ? 'b' : 'a'}` }), L - 30);
        tipOn(lbl, () => `<b>${esc(name)}</b><br>${plural(row.photos, 'photo')} on ${plural(row.days.length, 'day')}`
          + (row.days.length ? ` · ${span(row.days[0][2], row.days[row.days.length - 1][2])}` : ''));
        let d = '';
        for (let i = firstDay(row.days, tA - DAY); i < row.days.length && row.days[i][0] <= tB; i++) {
          const x0 = X(row.days[i][0]);
          const x1 = X(row.days[i][0] + DAY);
          const w = Math.max(1.6, x1 - x0 - (x1 - x0 > 5 ? 1 : 0));
          d += `M${f1(x0)},${y + 2}h${f1(w)}v${cmpRow - 5}h${f1(-w)}z`;
        }
        if (d) el('path', { d, class: `ctick ${r ? 'b' : 'a'}` }, g);
        const band = el('rect', { x: L, y, width: PW, height: cmpRow, class: 'pband' }, g);
        const nearest = (e) => {
          const px = e.clientX - chart.getBoundingClientRect().left;
          const tt = S.t(TL.u0 + ((px - L) / PW) * vspan);
          const i = firstDay(row.days, tt - DAY);
          let best = null;
          for (const k of [i - 1, i, i + 1]) {
            const day = row.days[k];
            if (!day) continue;
            const dx = Math.abs((X(day[0]) + X(day[0] + DAY)) / 2 - px);
            if (dx <= 7 && (!best || dx < best.dx)) best = { dx, day };
          }
          return best && best.day;
        };
        band.addEventListener('mousemove', (e) => {
          const day = !dragging && nearest(e);
          band.classList.toggle('on', !!day);
          if (!day) { tip.hidden = true; return; }
          tip.innerHTML = `<b>${esc(name)}</b><br>${dayStr(day[2])} · ${plural(day[1], 'photo')}${muted('Click to see the photos')}`;
          tip.hidden = false;
          moveTipBox(e);
        });
        band.addEventListener('mouseleave', () => { tip.hidden = true; });
        band.addEventListener('click', (e) => { const day = nearest(e); if (day) showDrawer(dayPhotos(day[2], row.path)); });
      });
    }

    // People: a tick for every day someone is in your photos
    if (nP) {
      const t = title('People', peopleTop - 10);
      txt(chart, ranked.length ? 'most in view' : 'nobody in photos here', { x: 18 + t.getComputedTextLength() + 8, y: peopleTop - 10, class: 'lane-note' });
    }
    rows.forEach((pr, r) => {
      const y = peopleTop + r * pRow;
      const tag = `person:${pr.name}`;
      const chosen = state.path.includes(tag);
      const lbl = fit(txt(chart, pr.name, { x: L - 12, y: y + pRow / 2, dy: '0.35em', 'text-anchor': 'end', class: `row-label small link${chosen ? ' chosen' : ''}` }), L - 30);
      tipOn(lbl, () => `<b>${esc(pr.name)}</b><br>In photos on ${plural(pr.here.days, 'day')} in view`
        + (vspan < 0.999 ? `, ${num(pr.days.length)} in all` : '')
        + (pr.days.length ? ` · ${span(pr.days[0][2], pr.days[pr.days.length - 1][2])}` : '')
        + muted(chosen ? 'Click to take out of the selection' : 'Click to add to the selection'));
      lbl.addEventListener('click', () => tlPerson(pr.name));
      const litDays = sel ? sel.people.get(pr.name) : null;
      let on = '';
      let off = '';
      for (let i = firstDay(pr.days, tA - DAY); i < pr.days.length && pr.days[i][0] <= tB; i++) {
        const x0 = X(pr.days[i][0]);
        const x1 = X(pr.days[i][0] + DAY);
        const w = Math.max(1.6, x1 - x0 - (x1 - x0 > 5 ? 1 : 0));
        const rect = `M${f1(x0)},${y + 2}h${f1(w)}v${pRow - 5}h${f1(-w)}z`;
        if (!sel || (litDays && litDays.has(pr.days[i][2]))) on += rect; else off += rect;
      }
      if (off) el('path', { d: off, class: 'ptick dim' }, g);
      if (on) el('path', { d: on, class: 'ptick' }, g);
      const band = el('rect', { x: L, y, width: PW, height: pRow, class: 'pband' }, g);
      const nearest = (e) => {  // the day of theirs closest to the pointer, if it's close
        const px = e.clientX - chart.getBoundingClientRect().left;
        const t = S.t(TL.u0 + ((px - L) / PW) * vspan);
        const i = firstDay(pr.days, t - DAY);
        let best = null;
        for (const k of [i - 1, i, i + 1]) {
          const day = pr.days[k];
          if (!day) continue;
          const dx = Math.abs((X(day[0]) + X(day[0] + DAY)) / 2 - px);
          if (dx <= 7 && (!best || dx < best.dx)) best = { dx, day };
        }
        return best && best.day;
      };
      band.addEventListener('mousemove', (e) => {
        const day = !dragging && nearest(e);
        band.classList.toggle('on', !!day);
        if (!day) { tip.hidden = true; return; }
        let img = '';
        if (PH && serverOk === true) {
          const i = photosOfDay(day[2], [tag])[0];
          if (i != null) img = `<img class="tip-photo" src="${photoUrl(i, 'thumb')}" alt="" onerror="this.remove()">`;
        }
        tip.innerHTML = `${img}<b>${esc(pr.name)}</b><br>${dayStr(day[2])}${day[1] ? ` · ${plural(day[1], 'photo')}` : ''}${muted('Click to see the photos')}`;
        tip.hidden = false;
        moveTipBox(e);
      });
      band.addEventListener('mouseleave', () => { tip.hidden = true; });
      band.addEventListener('click', (e) => { const day = nearest(e); if (day) showDrawer(dayPhotos(day[2], [tag])); });
    });

    // Photos: a strip of them, and how many you took (the selection's in front)
    title('Photos', photosTop - 10);
    const histH = thumbs ? 16 : photosH;
    const histY = photosTop + photosH;
    const dayW = fullMonth / 30.44;
    const BIN = 3;
    const bins = dayW >= 4 ? null : { all: new Float64Array(Math.ceil(PW / BIN)), on: new Float64Array(Math.ceil(PW / BIN)) };
    const each = [];
    for (let i = firstDay(data.days, tA - DAY); i < data.days.length && data.days[i][0] <= tB; i++) {
      const [t, n, ds] = data.days[i];
      const s = sel ? sel.perDay.get(ds) || 0 : 0;
      if (!bins) { each.push([X(t), X(t + DAY), n, s]); continue; }
      const k = Math.floor((X(t + DAY / 2) - L) / BIN);
      if (k < 0 || k >= bins.all.length) continue;
      bins.all[k] += n;
      bins.on[k] += s;
    }
    if (bins) bins.all.forEach((v, k) => { if (v) each.push([L + k * BIN, L + (k + 1) * BIN - 0.8, v, bins.on[k]]); });
    const maxN = Math.max(1, ...each.map((b) => b[2]));
    const bar = (a, b, v) => { const h = Math.max(1.5, Math.sqrt(v / maxN) * (histH - 2)); return `M${f1(a)},${histY}H${f1(Math.max(b - (bins ? 0 : 1), a + 1))}v${f1(-h)}H${f1(a)}z`; };
    el('path', { d: each.map((b) => bar(b[0], b[1], b[2])).join(''), class: `photo-bars${sel ? ' faded' : ''}` }, g);
    if (sel) el('path', { d: each.filter((b) => b[3]).map((b) => bar(b[0], b[1], b[3])).join(''), class: 'photo-bars on' }, g);
    if (thumbs) {
      const tH = photosH - histH - 6;
      const tW = Math.round(tH * 1.3);
      const su = ((tW + 3) / PW) * vspan;  // slots are fixed in time, so panning doesn't reshuffle them
      const tg = el('g', { class: 'thumbs' }, g);
      const used = new Set();
      const quick = performance.now() - TL.input < 160;
      let missing = false;
      for (let k = Math.floor(TL.u0 / su); k < Math.ceil(TL.u1 / su); k++) {
        const i = pickPhoto(S.t(k * su), S.t((k + 1) * su), sel ? sel.ids : null);
        if (i == null) continue;
        const x = L + ((k * su - TL.u0) / vspan) * PW + 1.5;
        el('rect', { x, y: photosTop, width: tW, height: tH, rx: 4, class: 'thumb-bg' }, tg);
        let im = TL.thumbs.get(i);
        if (!im) {
          im = el('image', { preserveAspectRatio: 'xMidYMid slice' });
          tipOn(im, () => {
            const r = PH.photos[i];
            return `<img class="tip-photo" src="${photoUrl(i, 'thumb')}" alt=""><b>${dayStr(r[0])}</b>${PH.places[r[1]] ? ` · ${esc(PH.places[r[1]])}` : ''}${muted('Click to open')}`;
          });
          im.addEventListener('click', () => openPhotoAt(i));
          TL.thumbs.set(i, im);
        }
        if (!im.hasAttribute('href')) { if (quick) missing = true; else im.setAttribute('href', photoUrl(i, 'thumb')); }
        im.setAttribute('x', f1(x));
        im.setAttribute('y', photosTop);
        im.setAttribute('width', tW);
        im.setAttribute('height', tH);
        tg.appendChild(im);
        used.add(i);
      }
      if (TL.thumbs.size > 600) [...TL.thumbs.keys()].forEach((i) => { if (!used.has(i)) TL.thumbs.delete(i); });
      if (missing) { clearTimeout(TL.later); TL.later = setTimeout(tlDraw, 200); }  // load pictures once the zoom settles
    }

    // what's in view, and buttons to zoom
    const zc = document.createElement('div');
    zc.className = 'tl-zoom';
    zc.style.top = `${top - 32}px`;
    zc.style.right = `${W - R}px`;
    zc.innerHTML = `<span class="tl-range">${esc(rangeText(tA, tB))}</span>`
      + '<button type="button" data-z="out" title="Zoom out (−)" aria-label="Zoom out">−</button>'
      + '<button type="button" data-z="in" title="Zoom in (+)" aria-label="Zoom in">+</button>'
      + `<button type="button" data-z="all" title="See all the years (0)"${vspan > 0.999 ? ' disabled' : ''}>All years</button>`;
    host.appendChild(zc);
    zc.querySelectorAll('button').forEach((b) => b.addEventListener('click', () => {
      if (b.dataset.z === 'all') tlAnimate(0, 1); else tlZoomBy(b.dataset.z === 'in' ? 0.5 : 2);
    }));
  }

  // ------------------------------------------------------------ photo panel
  let serverOk = null;
  function checkServer() {
    if (serverOk != null) return Promise.resolve(serverOk);
    return fetch('api/ping', { cache: 'no-store' }).then((r) => (r.ok ? r.json() : null))
      .then((j) => { serverOk = !!(j && j.photos); return serverOk; }, () => { serverOk = false; return false; });
  }
  /** The photos of the current selection. */
  function openPhotos() {
    const path = [...state.path];
    if (!path.length) return;
    const t = path[path.length - 1];
    const about = pendingAbout;
    pendingAbout = null;
    showDrawer({
      mode: 'path', kind: kindOf(t), title: labelOf(t), tags: path,
      sub: path.slice(0, -1).map(phrase).join(' · ') || 'all your photos',
      ids: () => matching(path), about,
    });
  }
  /** A trip's photos, only those that also fit the current selection (country, person, ...), if any do. */
  function tripSelection(t, path = []) {
    const inTrip = (P, i) => P.photos[i][0] >= t.start && P.photos[i][0] <= t.end;
    const sel = path.filter((x) => !x.startsWith('trip:'));
    const out = {
      mode: 'trip', kind: 'trips', title: t.name, tags: [`trip:${t.name}`], sub: `${tripDates(t)} · from ${pname(t.baseId)}`, note: '',
      ids: (P) => {
        const all = P.photos.reduce((acc, r, i) => { if (inTrip(P, i)) acc.push(i); return acc; }, []);
        if (!sel.length) return all;
        const fit = matching(sel).filter((i) => inTrip(P, i));
        out.note = fit.length ? sel.map(phrase).join(' · ') : 'none fit the selection, so all of them';
        return fit.length ? fit : all;
      },
    };
    return out;
  }

  let drawerIds = [];
  let drawerMode = null;
  let drawerSel = null;
  let drawerToken = 0;
  let drawerReady = -1;  // drawerToken once the panel's photos are in
  let observer = null;
  let pane = null;  // the panel's list, loaded as you scroll: pane.more() adds the next part
  function showDrawer(sel) {
    const body = $('drawer-body');
    const wasHidden = $('drawer').hidden;
    $('drawer').hidden = false;
    document.body.classList.add('drawer-open');
    drawerMode = sel.mode;
    drawerSel = sel;
    drawerIds = [];
    drawerAll = [];
    drawerQ = sel.about ? sel.about.map(labelName).join(', ') : '';
    sel.emptyText0 = sel.emptyText;
    $('drawer-search').hidden = true;
    pane = null;
    $('drawer-dot').className = `dot ${sel.kind}`;
    $('drawer-name').textContent = sel.title;
    $('drawer-meta').textContent = sel.sub;
    openNoteBox(sel);
    if (sel.record || REC.want) { REC.want = false; recOpen(sel); } else if (REC.open) recOpen(sel, false);  // the writing box follows the selection
    body.innerHTML = '<p class="notice">Loading…</p>';
    if (observer) observer.disconnect();
    const token = ++drawerToken;
    if (wasHidden && (state.view === 'globe' || state.view === 'timeline')) relayout();
    if (wasHidden && fitted && state.view === 'map' && sim.nodes.length) fitView(sim.nodes, true);
    Promise.all([photoData(), checkServer()]).then(([P, ok]) => {
      if (token !== drawerToken) return;  // something else was clicked meanwhile
      const ids = sel.ids(P);
      drawerAll = ids;
      drawerIds = ids;
      drawerReady = token;
      NOTES.shown = notesFor(sel);
      renderNoteBar();
      if (!ok && ids.length) {
        const days = new Set(ids.map((i) => P.photos[i][0])).size;
        $('drawer-meta').textContent = `${plural(ids.length, 'photo')} on ${plural(days, 'day')} · ${sel.sub}${sel.note ? ` · ${sel.note}` : ''}`;
        body.innerHTML = '<p class="notice">To see the pictures, open Life Atlas with <code>python3 serve.py</code> '
          + '(it makes previews of your photos on this computer), then reload.</p>';
        return;
      }
      applyDrawerSearch(drawerQ);  // fills the panel
      if (sel.focus != null && ids.includes(sel.focus)) showLightbox(ids.indexOf(sel.focus));  // a photo clicked on the timeline
    }, () => {
      body.innerHTML = '<p class="notice">No photo index yet. Run <code>python3 pipeline/build.py</code> again, then reload.</p>';
    });
  }
  // Previews are cached by the browser for a day, so their address carries the build time:
  // after a rebuild, photo 12 may be a different picture.
  // A static copy of the page (the online demo) has no server and brings its own photos.
  const photoUrl = (i, size) => (window.LifeAtlasStatic ? window.LifeAtlasStatic.photo(i, size)
    : `photo/${i}/${size}?v=${encodeURIComponent(D.meta.generated)}`);

  /** The panel's photos and notes, by day: a day's notes come before its photos. All, only photos, or only notes. */
  function fillPane(keepScroll) {
    const body = $('drawer-body');
    const P = PH;
    if (!P || !drawerSel || drawerToken !== drawerReady) return;
    const mode = notesOn() ? NOTES.pane : 'photos';
    const ids = mode === 'notes' ? [] : drawerIds;
    const notes = mode === 'photos' ? [] : NOTES.shown;
    const top = body.scrollTop;
    if (observer) observer.disconnect();
    pane = null;
    body.replaceChildren();
    if (!ids.length && !notes.length) {
      const names = (drawerSel.tags || []).map(labelOf).join(', ');
      body.innerHTML = `<p class="notice">${mode === 'notes' ? `No memories here yet. <b>Record memories</b> writes one${names ? `, linked to ${esc(names)}` : ''}.`
        : mode === 'all' && notesOn() ? 'No photos or notes here.' : drawerSel.emptyText || 'No photos with an image file here.'}</p>`;
      return;
    }
    const sentinel = document.createElement('div');
    body.appendChild(sentinel);
    let pos = 0;
    let k = 0;
    let day = null;
    let sec = null;
    let grid = null;
    const section = (d) => {
      day = d;
      grid = null;
      sec = document.createElement('section');
      sec.className = 'day';
      sec.dataset.day = d;
      sec.innerHTML = `<h3>${dayStr(d)}</h3>`;
      body.insertBefore(sec, sentinel);
    };
    const more = () => {
      for (let budget = 240; budget > 0 && (pos < ids.length || k < notes.length); budget--) {
        const pd = pos < ids.length ? P.photos[ids[pos]][0] : null;
        const nd = k < notes.length ? NOTES.dateOf.get(notes[k].id) : null;
        if (nd != null && (pd == null || nd <= pd)) {
          if (nd !== day) section(nd);
          const card = noteCard(notes[k++]);
          sec.appendChild(card);
          sizeText(card.querySelector('.nc-text'));
          continue;
        }
        const r = P.photos[ids[pos]];
        if (r[0] !== day) section(r[0]);
        if (!grid) {
          const where = P.places[r[1]];
          if (where) sec.querySelector('h3').insertAdjacentHTML('beforeend', ` <span class="where">· ${esc(where)}</span>`);
          grid = document.createElement('div');
          grid.className = 'thumbs';
          sec.appendChild(grid);
        }
        const b = document.createElement('button');
        b.type = 'button';
        b.className = 'thumb';
        b.dataset.pos = pos;
        if (hiddenNow.has(ids[pos])) b.classList.add('gone');
        b.innerHTML = `<img loading="lazy" decoding="async" src="${photoUrl(ids[pos], 'thumb')}" alt="Photo from ${dayStr(r[0])}">`;
        grid.appendChild(b);
        pos++;
      }
      const done = pos >= ids.length && k >= notes.length;
      if (done) { observer.disconnect(); sentinel.remove(); }
      return !done;
    };
    pane = { more };
    observer = new IntersectionObserver((entries) => { if (entries.some((e) => e.isIntersecting)) more(); }, { root: body, rootMargin: '600px' });
    let going = more();
    if (keepScroll) while (going && body.scrollHeight < top + body.clientHeight * 2) going = more();
    body.scrollTop = keepScroll ? top : 0;
    if (going) observer.observe(sentinel);
    if (NOTES.reveal) {
      const id = NOTES.reveal;
      NOTES.reveal = null;
      if (NOTES.shown.some((n) => n.id === id)) {
        if (mode === 'photos') { setPane('all'); NOTES.reveal = null; revealNote(id); return; }
        revealNote(id);
      }
    }
  }
  // ---- what's in the photos: search the panel's photos by their on-device labels ("dog", "beach", "cake")
  let drawerAll = [];  // the panel's photos before a search
  let drawerQ = '';
  let pendingAbout = null;  // labels Claude picked for the next panel ("photos of dogs")
  const labelName = (ident) => ident.replace(/_/g, ' ');
  const LABEL_GENERIC = new Set(['outdoor', 'indoor', 'people', 'adult', 'sky', 'land', 'structure', 'material', 'textile', 'clothing',
    'wood_processed', 'machine', 'conveyance', 'vehicle', 'plant', 'interior_room', 'liquid', 'water_body', 'shelter', 'consumable', 'container']);
  const hasLabels = () => !!(PH && PH.labels && PH.labels.length);
  /** The labels a search word stands for: "dog" finds dog and hot dog, "cakes" finds birthday cake. */
  function labelsFor(word) {
    const w = word.toLowerCase().replace(/[^a-z0-9 -]/g, '').trim();
    if (!w) return null;
    const stem = w.length > 3 && w.endsWith('s') ? w.slice(0, -1) : w;
    const out = new Set();
    PH.labels.forEach((ident, k) => {
      const name = ident.toLowerCase();
      const parts = name.split('_');
      if (name === w.replace(/ /g, '_') || parts.includes(w) || parts.includes(stem) || (stem.length >= 4 && parts.some((p) => p.startsWith(stem)))) out.add(k);
    });
    return out;
  }
  /** The photos among ids that show every word of the search (only labeled photos can). */
  function searchPhotos(ids, q) {
    const words = q.split(/[,;]+|\s+and\s+/).map((x) => x.trim()).filter(Boolean);
    const sets = words.map(labelsFor).filter(Boolean);
    if (!sets.length) return { ids, words: [], none: [] };
    const none = words.filter((w, k) => !sets[k] || !sets[k].size);
    if (none.length) return { ids: [], words, none };
    return { ids: ids.filter((i) => { const ls = PH.photos[i][5]; return ls && sets.every((s) => ls.some((x) => s.has(x))); }), words, none };
  }
  /** The labels seen most in the panel's photos: one click to search for them. */
  function topLabels(ids, n = 8) {
    const cnt = new Map();
    for (const i of ids) { const ls = PH.photos[i][5]; if (ls) ls.forEach((k) => cnt.set(k, (cnt.get(k) || 0) + 1)); }
    return [...cnt].filter(([k]) => !LABEL_GENERIC.has(PH.labels[k])).sort((a, b) => b[1] - a[1]).slice(0, n).map(([k, c]) => ({ name: labelName(PH.labels[k]), c }));
  }
  function drawerSearchUI() {
    const form = $('drawer-search');
    form.hidden = !hasLabels() || drawerAll.length < 2;
    if (form.hidden) return;
    $('drawer-q').value = drawerQ;
    const labeled = drawerAll.filter((i) => PH.photos[i][5]).length;
    $('dq-chips').innerHTML = drawerQ ? '' : topLabels(drawerAll).map((x) => `<button type="button" class="dq-chip" data-q="${esc(x.name)}">${esc(x.name)}</button>`).join('');
    $('dq-note').textContent = drawerQ && labeled < drawerAll.length ? `Only ${num(labeled)} of these ${num(drawerAll.length)} photos have labels; build with --labels-per-day 0 to label all.` : '';
  }
  /** Search the panel (or clear the search): the grid and the count follow. */
  function applyDrawerSearch(q) {
    drawerQ = q.trim();
    const r = drawerQ ? searchPhotos(drawerAll, drawerQ) : { ids: drawerAll, none: [] };
    drawerIds = r.ids;
    const days = new Set(drawerIds.map((i) => PH.photos[i][0])).size;
    const sub = drawerSel ? drawerSel.sub : '';
    $('drawer-meta').textContent = drawerQ
      ? `${num(drawerIds.length)} of ${plural(drawerAll.length, 'photo')} show “${drawerQ}”${drawerIds.length ? ` · on ${plural(days, 'day')}` : ''} · ${sub}`
      : `${plural(drawerIds.length, 'photo')} on ${plural(days, 'day')} · ${sub}${drawerSel && drawerSel.note ? ` · ${drawerSel.note}` : ''}`;
    if (drawerSel) drawerSel.emptyText = r.none.length ? `No photo is labeled “${esc(r.none.join(', '))}”. Labels are English words like dog, beach, cake, mountain.`
      : drawerQ ? `None of these photos show “${esc(drawerQ)}”.` : drawerSel.emptyText0;
    drawerSearchUI();
    fillPane(false);
  }
  let dqTimer = 0;
  $('drawer-q').addEventListener('input', (e) => { clearTimeout(dqTimer); dqTimer = setTimeout(() => applyDrawerSearch(e.target.value), 180); });
  $('drawer-search').addEventListener('submit', (e) => { e.preventDefault(); clearTimeout(dqTimer); applyDrawerSearch($('drawer-q').value); });
  $('drawer-search').addEventListener('click', (e) => {
    const c = e.target.closest('[data-q]');
    if (c) { $('drawer-q').value = c.dataset.q; applyDrawerSearch(c.dataset.q); }
  });
  $('drawer-q').addEventListener('keydown', (e) => { if (e.key === 'Escape' && $('drawer-q').value) { e.stopPropagation(); $('drawer-q').value = ''; applyDrawerSearch(''); } });
  $('drawer-body').addEventListener('click', (e) => {
    const b = e.target.closest('.thumb');
    if (b) showLightbox(Number(b.dataset.pos));
  });
  function closeDrawer(refit) {
    const wasOpen = !$('drawer').hidden;
    recHide();
    closeNoteBox();
    $('drawer').hidden = true;
    document.body.classList.remove('drawer-open');
    drawerMode = null;
    drawerSel = null;
    pane = null;
    drawerToken++;
    closeLightbox();
    if (observer) observer.disconnect();
    if (wasOpen && (state.view === 'globe' || state.view === 'timeline')) relayout();
    if (refit && wasOpen && fitted && state.view === 'map' && sim.nodes.length) fitView(sim.nodes, true);
    if (wasOpen && PREFS.photoDue) { PREFS.photoDue = false; reloadSoon(); }
  }
  $('drawer-close').addEventListener('click', () => closeDrawer(true));

  let lbPos = 0;
  const hiddenNow = new Set();  // photos hidden from the viewer, until the rebuild leaves them out
  function nextShown(pos, d) {
    for (let p = pos + d; p >= 0 && p < drawerIds.length; p += d) if (!hiddenNow.has(drawerIds[p])) return p;
    return null;
  }
  function showLightbox(pos) {
    if (pos < 0 || pos >= drawerIds.length) return;
    if (hiddenNow.has(drawerIds[pos])) { pos = nextShown(pos, 1) ?? nextShown(pos, -1); if (pos == null) { closeLightbox(); return; } }
    lbPos = pos;
    const i = drawerIds[pos];
    const r = PH.photos[i];
    const img = $('lb-img');
    img.src = photoUrl(i, 'thumb');  // sharp version swaps in when it's loaded
    const big = new Image();
    big.onload = () => { if (lbPos === pos) img.src = big.src; };
    big.src = photoUrl(i, 'large');
    const after = nextShown(pos, 1);
    if (after != null) new Image().src = photoUrl(drawerIds[after], 'large');
    img.alt = `Photo from ${dayStr(r[0])}`;
    lbCaption();
    $('lb-prev').disabled = nextShown(pos, -1) == null;
    $('lb-next').disabled = after == null;
    $('lb-hide').hidden = serverOk !== true || !!D.meta.demo;
    $('lightbox').hidden = false;
    loadFaces(i);
  }
  function lbCaption(note = '') {
    const i = drawerIds[lbPos];
    const r = PH.photos[i];
    const who = PH.tags[i].filter((t) => t.startsWith('person:')).map((t) => t.slice(7));
    const what = r[3].map((k) => PH.activities[k]);
    $('lb-caption').innerHTML = `${dayStr(r[0])}${PH.places[r[1]] ? ` · ${esc(PH.places[r[1]])}` : ''}`
      + (who.length ? ` · with ${esc(who.join(', '))}` : '') + (what.length ? ` · ${esc(what.join(', '))}` : '')
      + `<br><span class="muted">${esc(r[4])} · ${lbCount()}</span>`
      + `<br><span class="face-note" id="lb-face-note">${esc(note)}</span>`;
  }
  function lbCount() {  // "3 of 40", without the photos hidden meanwhile
    if (!hiddenNow.size) return `${num(lbPos + 1)} of ${num(drawerIds.length)}`;
    let before = 0;
    let gone = 0;
    drawerIds.forEach((id, p) => { if (hiddenNow.has(id)) { gone++; if (p < lbPos) before++; } });
    return `${num(lbPos + 1 - before)} of ${num(drawerIds.length - gone)}`;
  }
  function stepLightbox(d) { const p = nextShown(lbPos, d); if (p != null) showLightbox(p); }
  function closeLightbox() { hideFaceForm(); $('lightbox').hidden = true; $('lb-img').removeAttribute('src'); faceToken++; }
  $('lb-prev').addEventListener('click', () => stepLightbox(-1));
  $('lb-next').addEventListener('click', () => stepLightbox(1));
  $('lb-close').addEventListener('click', closeLightbox);
  $('lightbox').addEventListener('click', (e) => {
    if (e.target !== $('lightbox')) return;
    if (!$('face-form').hidden) hideFaceForm(); else closeLightbox();
  });

  // ------------------------------------------------------------ people in photos: name a face
  /* serve.py finds the faces (pipeline/faces.py). Each gets a thin frame and its name, "Who?", or a
     suggestion ("Lukas?") to confirm. Naming one face tags every photo where the face model is sure
     it sees the same person; the counts everywhere update right away. */
  let showFaces = store.get('show-faces', true);
  let lbFaces = [];
  let faceToken = 0;
  let faceInfo = null;  // the last answer from serve.py: state and progress
  function setShowFaces(on) {
    showFaces = on;
    store.set('show-faces', on);
    $('lightbox').classList.toggle('no-faces', !on);
    $('lb-people').setAttribute('aria-pressed', String(on));
    if (!on) hideFaceForm();
  }
  setShowFaces(showFaces);
  $('lb-people').addEventListener('click', () => setShowFaces(!showFaces));
  const facePhoto = () => drawerIds[lbPos];
  function progressNote(j) {
    const p = j && j.progress;
    return p && p.running ? `Looking for faces in your photos: ${num(p.done)} of ${num(p.total)} (names reach more photos as it goes)` : '';
  }
  function loadFaces(i) {
    $('lb-faces').replaceChildren();
    lbFaces = [];
    hideFaceForm();
    $('lb-people').hidden = true;
    if (!serverOk) return;
    const token = ++faceToken;
    fetch(`api/faces/photo/${i}`, { cache: 'no-store' }).then((r) => (r.ok ? r.json() : null)).then((j) => {
      if (token !== faceToken || !j) return;
      faceInfo = j;
      if (j.state !== 'ok') return;
      if (j.version !== PH.faceVersion) loadFaceTags().then((changed) => { if (changed) { render(); if (token === faceToken) lbCaption(progressNote(j)); } });
      lbFaces = j.faces || [];
      $('lb-people').hidden = !lbFaces.length;
      drawFaces(i);
      $('lb-face-note').textContent = progressNote(j);
    }, () => {});
  }
  function allPeople() {
    const names = new Set(PH.people);
    Object.values(PH.faceTags).forEach((ns) => ns.forEach((n) => names.add(n)));
    return [...names].sort((a, b) => a.localeCompare(b));
  }
  function drawFaces(i) {
    const box = $('lb-faces');
    box.replaceChildren();
    const google = PH.photos[i][2].map((k) => PH.people[k]);
    // one face, and one person tagged in Google Photos: probably them (confirming makes it a named face)
    const only = lbFaces.length === 1 && google.length === 1 && !lbFaces[0].name && !lbFaces[0].maybe;
    lbFaces.forEach((f, n) => {
      const el = document.createElement('div');
      const maybe = f.maybe || (only && n === 0 ? google[0] : null);
      el.className = `face${f.name ? '' : ' unknown'}${f.small ? ' small' : ''}`;
      el.style.left = `${f.box[0] * 100}%`;
      el.style.top = `${f.box[1] * 100}%`;
      el.style.width = `${f.box[2] * 100}%`;
      el.style.height = `${f.box[3] * 100}%`;
      const tag = document.createElement('div');
      tag.className = 'face-tag';
      if (f.name) {
        tag.innerHTML = `<button type="button" class="nm" title="${f.how === 'model' ? 'Found by the face model · click to correct' : 'Named by you · click to change'}">${esc(f.name)}</button>`
          + (f.how === 'model' ? '<span class="by" aria-hidden="true">●</span>' : '');
      } else if (maybe) {
        tag.innerHTML = `<button type="button" class="maybe" title="Probably ${esc(maybe)} · click to name">${esc(maybe)}?</button>`
          + `<button type="button" class="yes" aria-label="Yes, this is ${esc(maybe)}" title="Yes, ${esc(maybe)}">✓</button>`
          + `<button type="button" class="no" aria-label="No, not ${esc(maybe)}" title="Not ${esc(maybe)}">✕</button>`;
      } else if (!f.small) {
        tag.innerHTML = '<button type="button" class="who">Who?</button>';
      }
      tag.querySelector('.nm, .maybe, .who')?.addEventListener('click', () => openFaceForm(f, el, i, maybe));
      tag.querySelector('.yes')?.addEventListener('click', () => nameFace(f.id, maybe, null, i));
      tag.querySelector('.no')?.addEventListener('click', () => nameFace(f.id, null, maybe, i));
      if (f.small && !f.name && !maybe) {  // too small for a label: click the frame itself
        el.style.pointerEvents = 'auto';
        el.style.cursor = 'pointer';
        el.title = 'Name this person';
        el.addEventListener('click', () => openFaceForm(f, el, i, null));
      }
      el.appendChild(tag);
      box.appendChild(el);
    });
  }
  let formFace = null;
  function openFaceForm(f, el, i, maybe) {
    const form = $('face-form');
    formFace = { f, el, i };
    document.querySelectorAll('.face.active').forEach((x) => x.classList.remove('active'));
    el.classList.add('active');
    // names from Google Photos on this photo that no face has yet: one click each
    const used = new Set(lbFaces.map((x) => x.name).filter(Boolean));
    const chips = [...new Set([maybe, ...PH.photos[i][2].map((k) => PH.people[k])].filter((n) => n && !used.has(n)))];
    $('face-chips').innerHTML = chips.map((n) => `<button type="button" data-name="${esc(n)}">${esc(n)}</button>`).join('');
    $('face-people').innerHTML = allPeople().map((n) => `<option value="${esc(n)}"></option>`).join('');
    $('face-name').value = f.name || '';
    const extra = $('face-extra');
    extra.hidden = !f.name;
    extra.textContent = f.how === 'model' ? `Not ${f.name}` : 'Remove name';
    form.hidden = false;
    const r = el.getBoundingClientRect();
    const fw = form.offsetWidth;
    const fh = form.offsetHeight;
    let x = r.left + r.width / 2 - fw / 2;
    let y = r.bottom + 34;  // below the name tag
    if (y + fh > innerHeight - 10) y = Math.max(10, r.top - fh - 10);
    x = clamp(x, 10, innerWidth - fw - 10);
    form.style.left = `${x}px`;
    form.style.top = `${y}px`;
    $('face-name').focus();
    $('face-name').select();
  }
  function hideFaceForm() {
    $('face-form').hidden = true;
    formFace = null;
    document.querySelectorAll('.face.active').forEach((x) => x.classList.remove('active'));
  }
  $('face-chips').addEventListener('click', (e) => {
    const b = e.target.closest('button');
    if (b && formFace) nameFace(formFace.f.id, b.dataset.name, null, formFace.i);
  });
  $('face-form').addEventListener('submit', (e) => {
    e.preventDefault();
    const name = $('face-name').value.replace(/\s+/g, ' ').trim();
    if (formFace && name && name !== formFace.f.name) nameFace(formFace.f.id, name, null, formFace.i);
    else hideFaceForm();
  });
  $('face-cancel').addEventListener('click', hideFaceForm);
  $('face-extra').addEventListener('click', () => {
    if (!formFace) return;
    const { f, i } = formFace;
    if (f.how === 'model') nameFace(f.id, null, f.name, i); else nameFace(f.id, null, null, i);
  });
  const photosWith = (name) => Object.values(PH.faceTags).reduce((n, ns) => n + (ns.includes(name) ? 1 : 0), 0);
  /** Name a face (name), forget its name (both null), or turn down a name for it (not). */
  function nameFace(fid, name, not, i) {
    hideFaceForm();
    const who = name || not;
    const before = who ? photosWith(who) : 0;
    const wasHere = !!who && (PH.faceTags[i] || []).includes(who);
    $('lb-face-note').textContent = name ? `Looking for ${name} in your other photos…` : 'Saving…';
    fetch('api/faces/name', {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ face: fid, name: name || null, not: not || null, photo: i }),
    }).then((r) => (r.ok ? r.json() : Promise.reject(new Error(String(r.status))))).then((j) => {
      faceInfo = j;
      if (applyFaceTags(j)) render();
      if (facePhoto() !== i) return;  // moved on meanwhile
      lbFaces = j.faces || lbFaces;
      drawFaces(i);
      let note = '';
      if (name) {
        const more = photosWith(name) - before - (wasHere ? 0 : 1);  // this photo has the name now anyway
        note = more > 0 ? `Named. The face model also found ${name} on ${plural(more, 'other photo')}.`
          : `Named. No other photos look enough like ${name} yet: naming ${name} on a few more makes the model surer.`;
      } else if (not) {
        note = `Not ${not}. ${not} stays off this face.`;
      }
      lbCaption(note + (progressNote(j) ? ` ${progressNote(j)}` : ''));
    }, () => { $('lb-face-note').textContent = 'Could not save the name (is serve.py still running?)'; });
  }

  // ------------------------------------------------------------ globe view
  /* The same dots as the graph, placed where they happened, on an abstract globe: meridians
     and parallels as a wireframe (the far side shows faintly through), and land as dots where
     towns are (web/world.js). Drag to turn it, scroll to zoom.
     Homes sit at their place. A trip, person, activity, country or year sits where most of
     its photos (within the current selection) were taken. Dots that share a place fan out
     around it, and lines between places are lifted great-circle arcs. */
  const gcan = $('globe-canvas');
  const gctx = gcan.getContext('2d');
  const gsvg = $('globe-svg');
  const gl = { links: $('globe-links'), badges: $('globe-badges'), nodes: $('globe-nodes') };
  // thin lines from a place to its dots, when dots of nearby places had to make room for each other
  const gLead = el('path', { class: 'leader' });
  const gAnchor = el('path', { class: 'anchor' });
  gsvg.insertBefore(gAnchor, gl.links);
  gsvg.insertBefore(gLead, gAnchor);
  const G = { lon: 10, lat: 35, k: 1, R0: 300, cx: innerWidth / 2, cy: innerHeight / 2, nodes: [], links: [], byId: new Map(),
    key: null, world: null, dotVec: null, grid: null, coast: [], raf: 0, anim: 0 };
  const RAD = Math.PI / 180;
  const clamp = (v, a, b) => Math.max(a, Math.min(b, v));
  const wrap = (lon) => ((((lon + 180) % 360) + 360) % 360) - 180;
  function vecOf(lat, lon) {
    const a = lat * RAD;
    const b = lon * RAD;
    return [Math.cos(a) * Math.cos(b), Math.cos(a) * Math.sin(b), Math.sin(a)];
  }
  let worldPromise = null;
  function worldData() {
    if (!worldPromise) {
      worldPromise = new Promise((resolve) => {
        const done = () => {
          G.world = window.LIFE_ATLAS_WORLD || { dots: [], lines: [] };
          const d = G.world.dots || [];
          G.dotVec = new Float32Array((d.length / 2) * 3);
          for (let i = 0, j = 0; i < d.length; i += 2, j += 3) G.dotVec.set(vecOf(d[i] / 10, d[i + 1] / 10), j);
          const fd = G.world.fine || [];
          G.fineVec = new Float32Array((fd.length / 2) * 3);
          for (let i = 0, j = 0; i < fd.length; i += 2, j += 3) G.fineVec.set(vecOf(fd[i] / 10, fd[i + 1] / 10), j);
          G.coast = (G.world.lines || []).map((ln) => {
            const out = [];
            for (let i = 0; i < ln.length; i += 2) out.push(vecOf(ln[i] / 10, ln[i + 1] / 10));
            return out;
          });
          resolve(G.world);
        };
        if (window.LIFE_ATLAS_WORLD) { done(); return; }
        const sc = document.createElement('script');
        sc.src = 'world.js';
        sc.onload = done;
        sc.onerror = done;  // no land dots, the wireframe still works
        document.head.appendChild(sc);
      });
    }
    return worldPromise;
  }
  G.grid = (() => {
    const lines = [];
    for (let lon = -180; lon < 180; lon += 15) { const l = []; for (let lat = -90; lat <= 90; lat += 3) l.push(vecOf(lat, lon)); lines.push(l); }
    for (let lat = -75; lat <= 75; lat += 15) { const l = []; for (let lon = -180; lon <= 180; lon += 3) l.push(vecOf(lat, lon)); lines.push(l); }
    return lines;
  })();

  /** The current turn of the globe, for projecting many points. */
  function rot() {
    const l = G.lon * RAD;
    const p = G.lat * RAD;
    return { cl: Math.cos(l), sl: Math.sin(l), cp: Math.cos(p), sp: Math.sin(p), R: G.R0 * G.k };
  }
  /** World vector -> [screen x, screen y, depth]; depth > 0 faces you. h > 1 lifts the point off the surface. */
  function proj(v, r, h = 1) {
    const x1 = v[0] * r.cl + v[1] * r.sl;
    const y1 = -v[0] * r.sl + v[1] * r.cl;
    const d = x1 * r.cp + v[2] * r.sp;
    const u = -x1 * r.sp + v[2] * r.cp;
    return [G.cx + r.R * h * y1, G.cy - r.R * h * u, d];
  }
  let gColors = null;
  function globeColors() {
    const cs = getComputedStyle($('root'));
    const v = (n) => cs.getPropertyValue(n).trim();
    gColors = { sea: v('--globe-sea'), sea2: v('--globe-sea-2'), grid: v('--globe-grid'), land: v('--globe-land'), limb: v('--globe-limb'), coast: v('--globe-coast') };
  }
  $('btn-theme').addEventListener('click', () => { gColors = null; if (state.view === 'globe') scheduleGlobe(); });

  /** The free area for the globe: left of the photo panel, above the replay bar and the chat. */
  function layoutGlobe() {
    const left = 0;
    const right = $('drawer').hidden ? 0 : $('drawer').offsetWidth;
    const top = 64;
    const bottom = Math.max($('replay').hidden ? 40 : 104, dockSpace() + 12);
    const w = innerWidth - left - right;
    const h = innerHeight - top - bottom;
    G.cx = left + w / 2;
    G.cy = top + h / 2 + (RP.on ? Math.min(110, h * 0.14) : 0);  // room for the photos above the spot
    G.R0 = Math.max(80, Math.min(w, h)) * 0.42;
  }
  function scheduleGlobe() { if (!G.raf) G.raf = requestAnimationFrame(drawGlobe); }

  function drawGlobe() {
    G.raf = 0;
    if (!gColors) globeColors();
    const dpr = devicePixelRatio || 1;
    const W = innerWidth;
    const H = innerHeight;
    if (gcan.width !== Math.round(W * dpr) || gcan.height !== Math.round(H * dpr)) {
      gcan.width = Math.round(W * dpr);
      gcan.height = Math.round(H * dpr);
    }
    const c = gctx;
    c.setTransform(dpr, 0, 0, dpr, 0, 0);
    c.clearRect(0, 0, W, H);
    const r = rot();
    const R = r.R;
    const sea = c.createRadialGradient(G.cx - R * 0.35, G.cy - R * 0.45, R * 0.05, G.cx, G.cy, R * 1.04);
    sea.addColorStop(0, gColors.sea2);
    sea.addColorStop(1, gColors.sea);
    c.beginPath();
    c.arc(G.cx, G.cy, R, 0, 2 * Math.PI);
    c.fillStyle = sea;
    c.fill();
    strokeLines(G.grid, r, gColors.grid, 0.8, 'back');
    const fine = G.k >= 2.2 && G.fineVec && G.fineVec.length;  // zoomed in: the denser dots
    const dv = fine ? G.fineVec : G.dotVec;
    if (dv) {
      const s = clamp(1.4 * G.k ** 0.55 * (fine ? 0.62 : 1), 1.2, 4);
      c.fillStyle = gColors.land;
      for (let j = 0; j < dv.length; j += 3) {
        const x1 = dv[j] * r.cl + dv[j + 1] * r.sl;
        const d = x1 * r.cp + dv[j + 2] * r.sp;
        if (d <= 0.03) continue;
        const x = G.cx + R * (-dv[j] * r.sl + dv[j + 1] * r.cl);
        const y = G.cy - R * (-x1 * r.sp + dv[j + 2] * r.cp);
        if (x < -5 || y < -5 || x > W + 5 || y > H + 5) continue;
        c.globalAlpha = 0.2 + 0.8 * d;  // fainter towards the rim: it reads as a sphere
        c.fillRect(x - s / 2, y - s / 2, s, s);
      }
      c.globalAlpha = 1;
    }
    if (G.coast.length) strokeLines(G.coast, r, gColors.coast, 1, 'front');
    strokeLines(G.grid, r, gColors.grid, 0.8, 'front');
    c.beginPath();
    c.arc(G.cx, G.cy, R, 0, 2 * Math.PI);
    c.strokeStyle = gColors.limb;
    c.lineWidth = 1.2;
    c.stroke();
    gsvg.dataset.zoom = G.k < 2.4 ? 'mid' : 'near';
    placeGlobe(r);
    if (RP.on) rpDraw(r);
  }
  function strokeLines(lines, r, color, width, side) {
    const c = gctx;
    c.beginPath();
    for (const ln of lines) {
      let pen = false;
      for (const v of ln) {
        const p = proj(v, r);
        if (side === 'back' ? p[2] < 0 : p[2] >= 0) {
          if (pen) c.lineTo(p[0], p[1]); else { c.moveTo(p[0], p[1]); pen = true; }
        } else pen = false;
      }
    }
    c.strokeStyle = color;
    c.globalAlpha = side === 'back' ? 0.3 : 1;
    c.lineWidth = width;
    c.stroke();
    c.globalAlpha = 1;
  }

  /** Move the dots and lines to the current turn of the globe. */
  function placeGlobe(r) {
    const R = r.R;
    const groups = new Set(G.nodes.map((n) => n.grp));
    groups.forEach((g) => {
      const p = proj(g.v, r);
      Object.assign(g, { x: p[0], y: p[1], d: p[2] });
    });
    for (const n of G.nodes) {
      const g = n.grp;
      n.tx = n.x = g.x + n.ox;
      n.ty = n.y = g.y + n.oy;
      n.vis = g.d > 0.02 && !n.rpOff;
    }
    const shown = G.nodes.filter((n) => n.vis);
    declutter(shown);
    let lead = '';
    const anchors = new Set();
    for (const n of G.nodes) {
      const g = n.grp;
      n.dx = n.x - g.x;
      n.dy = n.y - g.y;
      n.el.style.display = n.vis ? '' : 'none';
      if (!n.vis) continue;
      n.el.style.opacity = g.d < 0.25 ? String(clamp(g.d * 4, 0.15, 1)) : '';
      n.el.setAttribute('transform', `translate(${f1(n.x)},${f1(n.y)})`);
      const off = Math.hypot(n.dx, n.dy);
      if (Math.hypot(n.x - n.tx, n.y - n.ty) > 4 && off > rEff(n) + 3) {
        const e = towards({ x: n.x, y: n.y }, { x: g.x, y: g.y }, rEff(n) + 1);
        lead += `M${f1(g.x)},${f1(g.y)}L${f1(e.x)},${f1(e.y)}`;
        anchors.add(g);
      }
    }
    gLead.setAttribute('d', lead);
    gAnchor.setAttribute('d', [...anchors].map((g) => `M${f1(g.x - 2)},${f1(g.y)}a2,2 0 1,0 4,0a2,2 0 1,0 -4,0`).join(''));
    hideCrowdedLabels(shown);
    for (const l of G.links) {
      const a = l.s;
      const b = l.t;
      if (l.rpOff) {
        l.el.setAttribute('d', '');
        if (l.badge) l.badge.style.display = 'none';
        continue;
      }
      if (!l.samples) {  // two dots at one place: a short straight line
        l.el.setAttribute('d', a.vis ? `M${f1(a.x)},${f1(a.y)}L${f1(b.x)},${f1(b.y)}` : '');
        continue;
      }
      const runs = [];
      let run = null;
      let mid = null;
      const N = l.samples.length;
      l.samples.forEach((sm, i) => {
        const t = i / (N - 1);
        const p = proj(sm.v, r, sm.h);
        const vis = p[2] > 0 || Math.hypot(p[0] - G.cx, p[1] - G.cy) > R;  // lifted points can peek over the rim
        const pt = [p[0] + a.dx * (1 - t) + b.dx * t, p[1] + a.dy * (1 - t) + b.dy * t];
        if (vis) { if (!run) runs.push((run = [])); run.push(pt); } else run = null;
        if (i === N >> 1) mid = vis ? pt : null;
      });
      // stop short of the dots, so arrowheads show
      if (runs.length && a.vis) { const f = runs[0]; while (f.length > 2 && Math.hypot(f[1][0] - a.x, f[1][1] - a.y) < rEff(a) + 2) f.shift(); }
      if (runs.length && b.vis) {
        const e = runs[runs.length - 1];
        while (e.length > 2 && Math.hypot(e[e.length - 2][0] - b.x, e[e.length - 2][1] - b.y) < rEff(b) + 3) e.pop();
        const q = e[e.length - 2];
        const z = e[e.length - 1];
        if (q && Math.hypot(z[0] - b.x, z[1] - b.y) < rEff(b) + 3) { const w = towards({ x: b.x, y: b.y }, { x: q[0], y: q[1] }, rEff(b) + 3); e[e.length - 1] = [w.x, w.y]; }
      }
      l.el.setAttribute('d', runs.filter((x) => x.length > 1).map((x) => 'M' + x.map((p) => `${f1(p[0])},${f1(p[1])}`).join('L')).join(''));
      if (l.badge) {
        l.badge.style.display = mid ? '' : 'none';
        if (mid) l.badge.setAttribute('transform', `translate(${f1(mid[0])},${f1(mid[1])})`);
      }
    }
  }

  /** Dots of places that are close together on screen push each other apart until none overlap;
      a bigger dot gives way less, and the dot in the middle of a selection stays put. */
  function declutter(list) {
    const weight = (n) => (n.center ? 1e6 : rEff(n) ** 2);
    for (let it = 0; it < 12; it++) {
      let moved = false;
      for (let i = 0; i < list.length; i++) {
        const a = list[i];
        const ra = rEff(a) + 2.5;
        for (let j = i + 1; j < list.length; j++) {
          const b = list[j];
          const need = ra + rEff(b) + 2.5;
          let dx = b.x - a.x;
          let dy = b.y - a.y;
          if (Math.abs(dx) >= need || Math.abs(dy) >= need) continue;
          let d = Math.hypot(dx, dy);
          if (d >= need) continue;
          if (d < 1e-3) { dx = (i + j) % 2 ? 1 : -1; dy = 0.6; d = Math.hypot(dx, dy); }
          const wa = weight(a);
          const wb = weight(b);
          const push = (need - d) / d / (wa + wb);
          a.x -= dx * push * wb;
          a.y -= dy * push * wb;
          b.x += dx * push * wa;
          b.y += dy * push * wa;
          moved = true;
        }
      }
      if (!moved) break;
    }
  }
  /** Each label goes below its dot, or else to the right, left or above, wherever it doesn't run into
      a dot or a more important label; if nowhere fits it fades out (hovering still shows it). */
  const LABEL_SPOTS = ['below', 'right', 'left', 'above'];
  function hideCrowdedLabels(list) {
    const boxes = list.map((n) => { const r = rEff(n); return [n.x - r, n.y - r, n.x + r, n.y + r, n]; });
    const hit = (a, b) => a[0] < b[2] && a[2] > b[0] && a[1] < b[3] && a[3] > b[1];
    const placed = [];
    const far = G.k < 2.4;
    for (const n of G.order) {
      if (!n.vis) continue;
      if (RP.on && !n.rpOn && n.kind !== 'home') { n.el.classList.remove('nolabel'); continue; }  // faded, no name shown
      if (far && n.minor && !(RP.on && n.rpOn)) { n.el.classList.remove('nolabel'); continue; }  // hidden at this zoom anyway
      const r = rEff(n);
      const w = n.lw + 4;
      const key = n.center || n.trail || n.kind === 'home';  // these labels may sit over other dots, if nothing else fits
      const box = (at) => (at === 'below' ? [n.x - w / 2, n.y + n.ly - 11, n.x + w / 2, n.y + n.ly + 3]
        : at === 'above' ? [n.x - w / 2, n.y - r - 17, n.x + w / 2, n.y - r - 3]
          : at === 'right' ? [n.x + r + 3, n.y - 8, n.x + r + 3 + w, n.y + 6]
            : [n.x - r - 3 - w, n.y - 8, n.x - r - 3, n.y + 6]);
      const fits = (at, overDots) => { const b = box(at); return !placed.some((q) => hit(q, b)) && (overDots || !boxes.some((q) => q[4] !== n && hit(q, b))); };
      const spot = LABEL_SPOTS.find((at) => fits(at, false)) || (key ? LABEL_SPOTS.find((at) => fits(at, true)) : undefined);
      if (spot) placed.push(box(spot));
      n.el.classList.toggle('nolabel', !spot);
      if (spot && spot !== n.lspot) {
        n.lspot = spot;
        const side = spot === 'right' ? 1 : spot === 'left' ? -1 : 0;
        n.lt.setAttribute('x', f1(side * (r + 5)));
        n.lt.setAttribute('y', f1(side ? 4 : spot === 'above' ? -r - 6 : n.ly));
        n.lt.style.textAnchor = side > 0 ? 'start' : side < 0 ? 'end' : '';
      }
    }
  }

  /** Points along the great circle from a to b, lifted more the farther apart they are. */
  function arcSamples(a, b, bend) {
    const w = Math.acos(clamp(a[0] * b[0] + a[1] * b[1] + a[2] * b[2], -1, 1));
    const n = Math.max(3, Math.ceil(w / (2.5 * RAD)) + 1);
    const lift = (Math.min(0.32, (0.5 * w) / Math.PI) + 0.025) * (1 + bend);
    const sw = Math.sin(w) || 1;
    const out = [];
    for (let i = 0; i < n; i++) {
      const t = i / (n - 1);
      const A = w > 1e-6 ? Math.sin((1 - t) * w) / sw : 1 - t;
      const B = w > 1e-6 ? Math.sin(t * w) / sw : t;
      out.push({ v: [A * a[0] + B * b[0], A * a[1] + B * b[1], A * a[2] + B * b[2]], h: 1 + lift * Math.sin(Math.PI * t) });
    }
    return out;
  }

  function placeCoords(id) {
    const c = PH && PH.coords && PH.coords[id];
    if (c) return { lat: c[0], lon: c[1] };
    const p = placeById.get(id);
    return p ? { lat: p.lat, lon: p.lon } : null;
  }
  /** Where each dot goes: a home at its place; anything else where most of its photos in the selection are. */
  function geoFor(nodes) {
    const want = new Set();
    nodes.forEach((n) => {
      const [pre, v] = splitTag(n.id);
      n.geo = null;
      const h = pre === 'city' ? Number(v) : homeOfTag(n.id);  // homes and cities go to their own place
      if (h != null) { const c = placeCoords(h); if (c) n.geo = { place: h, ...c }; } else want.add(n.id);
    });
    if (!want.size || !PH) return;
    const counts = new Map();
    const tally = (ids) => {
      for (const i of ids) {
        const pl = PH.photos[i][1];
        if (pl < 0) continue;
        for (const t of PH.tags[i]) {
          if (!want.has(t)) continue;
          let m = counts.get(t);
          if (!m) counts.set(t, (m = new Map()));
          m.set(pl, (m.get(pl) || 0) + 1);
        }
      }
    };
    tally(matching(state.path));
    nodes.forEach((n) => {
      const m = counts.get(n.id);
      if (!m) return;
      let best = -1;
      let bn = 0;
      m.forEach((c, pl) => { if (c > bn) { bn = c; best = pl; } });
      const c = placeCoords(best);
      if (c) n.geo = { place: best, ...c };
    });
  }

  const rank = (n) => (n.center ? 0 : n.trail ? 1 : n.kind === 'home' ? 2 : 3);
  /** Dots at the same place fan out around it (a sunflower), the most important one in the middle. */
  function groupGlobe(nodes) {
    const groups = new Map();
    nodes.forEach((n) => {
      n.grp = null;
      if (!n.geo) return;
      let g = groups.get(n.geo.place);
      if (!g) groups.set(n.geo.place, (g = { v: vecOf(n.geo.lat, n.geo.lon), list: [] }));
      g.list.push(n);
      n.grp = g;
    });
    groups.forEach((g) => {
      g.list.sort((a, b) => rank(a) - rank(b) || b.value - a.value);
      const r0 = rEff(g.list[0]) + 9;
      g.list.forEach((n, i) => {
        if (i === 0) { n.ox = 0; n.oy = 0; return; }
        const rad = r0 + 10.5 * Math.sqrt(i - 1);
        const ang = (i - 1) * 2.39996 - Math.PI / 2;
        n.ox = Math.cos(ang) * rad;
        n.oy = Math.sin(ang) * rad;
      });
    });
  }

  function renderGlobe(key, spec) {
    rpRefresh();  // the replay bar first: it takes room at the bottom
    geoFor(spec.nodes);
    groupGlobe(spec.nodes);
    G.nodes = spec.nodes.filter((n) => n.grp);
    G.nodes.forEach((n) => { n.geo0 = n.geo; n.grp0 = n.grp; n.rpOff = false; n.rpOn = false; });
    G.order = [...G.nodes].sort((a, b) => rank(a) - rank(b) || b.value - a.value);
    G.byId = new Map(G.nodes.map((n) => [n.id, n]));
    const pairs = new Map();
    G.links = spec.links.filter((l) => G.byId.has(l.source) && G.byId.has(l.target) && l.source !== l.target).map((l) => {
      const s = G.byId.get(l.source);
      const t = G.byId.get(l.target);
      const k = [l.source, l.target].sort().join('|');
      const i = pairs.get(k) || 0;
      pairs.set(k, i + 1);
      return { ...l, s, t, samples: s.grp === t.grp ? null : arcSamples(s.grp.v, t.grp.v, 0.7 * i) };
    });
    // the DOM: same classes as the graph, so dots look the same
    Object.values(gl).forEach((g) => g.replaceChildren());
    gLead.setAttribute('d', '');
    gAnchor.setAttribute('d', '');
    gsvg.classList.remove('hl');
    G.links.forEach((l) => {
      l.el = el('path', { class: `link ${l.kind}${l.samples ? '' : ' lead'}` }, gl.links);
      if (l.kind !== 'move') return;
      const g = el('g', { class: 'badge', tabindex: 0, role: 'button', 'aria-label': l.aria }, gl.badges);
      el('circle', { r: 7.5 }, g);
      txt(g, l.n, { dy: '0.35em' });
      tipOn(g, l.tip);
      g.addEventListener('mouseenter', () => { if (!dragging) gHighlight(null, l); });
      g.addEventListener('mouseleave', () => { if (!dragging) gHighlight(null); });
      g.addEventListener('keydown', (e) => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); l.onClick(); } });
      g.dataset.link = l.id;
      l.badge = g;
    });
    [...G.order].reverse().forEach((n) => {  // the most important last, so it's drawn on top
      const r = rEff(n);
      const cls = ['node', n.kind, n.center && 'center', n.trail && 'trail', n.minor && 'minor', n.lead && 'lead'].filter(Boolean).join(' ');
      const g = el('g', { class: cls, 'data-node': n.id, tabindex: n.onClick ? 0 : null, role: n.onClick ? 'button' : null, 'aria-label': n.aria }, gl.nodes);
      el('circle', { class: 'hitc', r: Math.max(r + 5, 11) }, g);
      if (n.center) el('circle', { class: 'ring', r: r + 6 }, g);
      if (n.kind === 'countries') el('path', { class: 'dot', d: diamond(r) }, g);
      else if (n.kind === 'cities') el('path', { class: 'dot', d: triangle(r) }, g);
      else if (n.kind === 'years') el('rect', { class: 'dot', x: -r, y: -r, width: 2 * r, height: 2 * r, rx: r * 0.3 }, g);
      else el('circle', { class: 'dot', r }, g);
      n.ly = r + (n.center ? 24 : 14);
      n.lt = txt(g, n.label, { class: 'label', y: n.ly });
      n.lspot = 'below';
      n.lw = n.lt.getComputedTextLength() || n.label.length * 6.5;
      tipOn(g, () => n.tip() + noteTip(n.id));
      g.addEventListener('mouseenter', () => { if (!dragging) gHighlight(n); });
      g.addEventListener('mouseleave', () => { if (!dragging) gHighlight(null); });
      if (n.onClick) g.addEventListener('keydown', (e) => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); n.onClick(); } });
      n.el = g;
      noteMark(g, n);
    });
    const missing = spec.nodes.length - G.nodes.length;
    const empty = $('globe-empty');
    empty.textContent = spec.empty || (!G.nodes.length && missing ? 'These have no photo locations to put on the globe' : '');
    empty.hidden = !empty.textContent;
    layoutGlobe();
    const fitKey = `${key}|${state.path.join('\n')}`;
    if (fitKey !== G.key && !RP.on) fitGlobe(G.key != null);
    G.key = fitKey;
    if (RP.on) rpRebind();  // e.g. People switched on mid-replay: the new dots join in
    drawGlobe();
    worldData().then(scheduleGlobe);
  }

  function gHighlight(n, link) {
    gsvg.querySelectorAll('.on').forEach((e) => e.classList.remove('on'));
    gsvg.classList.toggle('hl', !!(n || link));
    const markL = (l) => { l.el.classList.add('on'); l.s.el.classList.add('on'); l.t.el.classList.add('on'); if (l.badge) l.badge.classList.add('on'); };
    if (link) { markL(link); return; }
    if (!n) return;
    n.el.classList.add('on');
    G.links.forEach((l) => { if (l.s === n || l.t === n) markL(l); });
  }

  /** Turn the globe to the middle of what's shown, and zoom in as far as it all still fits. */
  function fitGlobe(animate) {
    layoutGlobe();
    const pts = [...new Set(G.nodes.map((n) => n.grp))].map((g) => g.v);
    const goal = { lon: G.lon, lat: G.lat, k: 1 };
    if (pts.length) {
      const m = pts.reduce((s, v) => [s[0] + v[0], s[1] + v[1], s[2] + v[2]], [0, 0, 0]);
      const len = Math.hypot(...m);
      if (len > 1e-6) {
        const c = m.map((x) => x / len);
        goal.lat = clamp(Math.asin(c[2]) / RAD, -60, 70);
        goal.lon = Math.atan2(c[1], c[0]) / RAD;
        const cv = vecOf(goal.lat, goal.lon);
        const th = Math.max(...pts.map((v) => Math.acos(clamp(v[0] * cv[0] + v[1] * cv[1] + v[2] * cv[2], -1, 1))));
        if (th < 75 * RAD) goal.k = clamp(0.8 / Math.sin(Math.max(th, 12 * RAD)), 1, 4);  // a local selection gets room to spread out
      }
    }
    turnGlobe(goal, animate);
    G.fitted = true;
    syncFit();
  }
  /** You turned or zoomed the globe yourself (or the replay did): Fit can bring it back. */
  const unfitGlobe = () => { if (G.fitted) { G.fitted = false; syncFit(); } };
  function turnGlobe(goal, animate) {
    cancelAnimationFrame(G.anim);
    if (!animate) { Object.assign(G, goal); scheduleGlobe(); return; }
    const from = { lon: G.lon, lat: G.lat, k: G.k };
    const dLon = wrap(goal.lon - from.lon);
    const t0 = performance.now();
    const step = (now) => {
      const t = Math.min(1, (now - t0) / 750);
      const e = t < 0.5 ? 4 * t ** 3 : 1 - (-2 * t + 2) ** 3 / 2;
      G.lon = wrap(from.lon + dLon * e);
      G.lat = from.lat + (goal.lat - from.lat) * e;
      G.k = from.k + (goal.k - from.k) * e;
      drawGlobe();
      if (t < 1) G.anim = requestAnimationFrame(step);
    };
    G.anim = requestAnimationFrame(step);
  }

  // turning and zooming
  let gdrag = null;
  gsvg.addEventListener('pointerdown', (e) => {
    if (e.button !== 0) return;
    cancelAnimationFrame(G.anim);
    rpHold();
    tip.hidden = true;
    gsvg.setPointerCapture(e.pointerId);
    const now = performance.now();
    gdrag = { sx: e.clientX, sy: e.clientY, lon: G.lon, lat: G.lat, target: e.target.closest('.node, .badge'), moved: false, t: now, lx: e.clientX, ly: e.clientY, vx: 0, vy: 0 };
  });
  gsvg.addEventListener('pointermove', (e) => {
    if (!gdrag) return;
    const dx = e.clientX - gdrag.sx;
    const dy = e.clientY - gdrag.sy;
    if (!gdrag.moved) {
      if (Math.hypot(dx, dy) < 4) return;
      gdrag.moved = true;
      dragging = true;
      tip.hidden = true;
      unfitGlobe();
      gsvg.classList.add('panning');
      gHighlight(null);
    }
    const dpp = 1 / (G.R0 * G.k * RAD);  // degrees per pixel: the spot you grab stays under the pointer
    G.lon = wrap(gdrag.lon - dx * dpp);
    G.lat = clamp(gdrag.lat + dy * dpp, -85, 85);
    const now = performance.now();
    const dt = Math.max(8, now - gdrag.t);
    gdrag.vx = 0.7 * ((e.clientX - gdrag.lx) / dt) + 0.3 * gdrag.vx;  // smoothed: one jumpy event doesn't fling it
    gdrag.vy = 0.7 * ((e.clientY - gdrag.ly) / dt) + 0.3 * gdrag.vy;
    Object.assign(gdrag, { lx: e.clientX, ly: e.clientY, t: now });
    scheduleGlobe();
  });
  function gEnd(e, cancelled) {
    if (!gdrag) return;
    const d = gdrag;
    gdrag = null;
    dragging = false;
    gsvg.classList.remove('panning');
    if (!d.moved) {
      if (cancelled || !d.target) return;
      const n = G.byId.get(d.target.dataset.node);
      const l = d.target.dataset.link && G.links.find((x) => x.id === d.target.dataset.link);
      if (n && n.onClick) n.onClick(); else if (l && l.onClick) l.onClick();
      return;
    }
    if (performance.now() - d.t > 90) return;  // let go after stopping: no spin
    let vx = d.vx * 16;
    let vy = d.vy * 16;
    const speed = Math.hypot(vx, vy);
    if (speed > 24) { vx *= 24 / speed; vy *= 24 / speed; }  // a hard flick turns it a bit, not around the world
    const step = () => {  // a flick keeps the globe turning for a moment
      vx *= 0.92;
      vy *= 0.92;
      const dpp = 1 / (G.R0 * G.k * RAD);
      G.lon = wrap(G.lon - vx * dpp);
      G.lat = clamp(G.lat + vy * dpp, -85, 85);
      drawGlobe();
      if (Math.hypot(vx, vy) > 0.25) G.anim = requestAnimationFrame(step);
    };
    G.anim = requestAnimationFrame(step);
  }
  gsvg.addEventListener('pointerup', (e) => gEnd(e, false));
  gsvg.addEventListener('pointercancel', (e) => gEnd(e, true));
  gsvg.addEventListener('wheel', (e) => {
    e.preventDefault();
    tip.hidden = true;
    cancelAnimationFrame(G.anim);
    rpHold();
    const dy = e.deltaMode === 1 ? e.deltaY * 16 : e.deltaY;
    G.k = clamp(G.k * Math.exp(-dy * (e.ctrlKey ? 0.01 : 0.0018)), 0.6, 12);
    unfitGlobe();
    scheduleGlobe();
  }, { passive: false });
  gsvg.addEventListener('dblclick', (e) => { if (!e.target.closest('.node, .badge')) fitGlobe(true); });

  // ------------------------------------------------------------ replay: a year, day by day, on the globe
  /* Press play and the year runs forward on the globe. The camera flies to where that day's
     photos were taken (out for a long jump, back in once there), the dots of the current main
     nodes light up where they happened that day and stay faintly where they were last, and a
     few of the day's photos float above the spot. Only what matches the selection is replayed:
     select Jonas, press play, and you get the days with Jonas. Days without photos are skipped,
     and busy days last longer. */
  const RP = { on: false, playing: false, follow: true, year: null, short: false, want: false, days: [], i: 0, t: 0, speed: 1, raf: 0, last: 0, cardH: 0,
    start: '', end: '', cards: [], batch: -1, pre: new Set(), W: 300, xOf: () => 0 };
  const RP_BATCH = 0.85;  // seconds per group of photos, at 1x
  const RP_LEAD = 0.8;  // seconds to fly there when the day is somewhere else (longer for far-away places, up to 2.4)
  const RP_SPEEDS = [1, 2, 4, 0.5];
  const PLAY_ICON = '<svg viewBox="0 0 16 16" aria-hidden="true"><path d="M5 3.2v9.6l7.8-4.8z"></path></svg>';
  const PAUSE_ICON = '<svg viewBox="0 0 16 16" aria-hidden="true"><path d="M4.3 3.3h2.6v9.4H4.3zM9.1 3.3h2.6v9.4H9.1z"></path></svg>';
  const fmtW = new Intl.DateTimeFormat('en', { weekday: 'short', day: 'numeric', month: 'short', year: 'numeric', timeZone: 'UTC' });
  const angle = (a, b) => Math.acos(clamp(a[0] * b[0] + a[1] * b[1] + a[2] * b[2], -1, 1));
  const rpTrace = el('path', { class: 'rp-trace' });
  const rpTraceNow = el('path', { class: 'rp-trace now' });
  const rpLines = el('path', { class: 'rp-lines' });
  const rpHere = el('g', { class: 'rp-here' });
  el('circle', { class: 'rp-pulse', r: 6 }, rpHere);
  el('circle', { class: 'rp-core', r: 3.2 }, rpHere);
  [rpTrace, rpTraceNow, rpLines, rpHere].forEach((e) => gsvg.insertBefore(e, gl.links));
  const rpCardBox = $('rp-cards');
  const strip = $('rp-strip');

  /** Years with photos in the selection, newest first. */
  function rpYears() {
    const ys = new Set();
    for (const i of matching(state.path)) ys.add(PH.photos[i][0].slice(0, 4));
    return [...ys].sort().reverse();
  }
  /** The days to play: each with its photos, where the camera goes, and how long it lasts. */
  function rpBuild() {
    const y = RP.year;
    const ids = y ? matching(state.path).filter((i) => y === 'all' || PH.photos[i][0].startsWith(y)) : [];
    const days = [];
    let cur = null;
    for (const i of ids) {  // photos are in time order
      const d = PH.photos[i][0];
      if (!cur || cur.date !== d) days.push((cur = { date: d, ids: [] }));
      cur.ids.push(i);
    }
    const per = innerWidth < 1000 ? 2 : 3;  // big photos: fewer side by side when it's narrow
    let prev = null;
    days.forEach((day) => {
      const cnt = new Map();
      day.ids.forEach((i) => { const pl = PH.photos[i][1]; if (pl >= 0) cnt.set(pl, (cnt.get(pl) || 0) + 1); });
      day.place = cnt.size ? [...cnt].sort((a, b) => b[1] - a[1])[0][0] : null;
      const pts = [...cnt].map(([pl, n]) => { const c = placeCoords(pl); return c && { v: vecOf(c.lat, c.lon), n }; }).filter(Boolean);
      if (pts.length) {
        const m = pts.reduce((acc, q) => [acc[0] + q.v[0] * q.n, acc[1] + q.v[1] * q.n, acc[2] + q.v[2] * q.n], [0, 0, 0]);
        const len = Math.hypot(...m) || 1;
        const c = m.map((x) => x / len);
        const th = Math.max(...pts.map((q) => angle(q.v, c)));  // a day in two places zooms out to show both
        day.v = c;
        day.cam = { lat: Math.asin(c[2]) / RAD, lon: Math.atan2(c[1], c[0]) / RAD, k: clamp(0.75 / Math.sin(Math.max(th, 7 * RAD)), 1.2, 4.2) };
      } else {  // no location that day: stay where you were
        day.v = prev ? prev.v : null;
        day.cam = prev ? prev.cam : null;
      }
      // a usual day shows one group of photos, a busy one two or three, picked across the day
      const n = day.ids.length;
      const want = Math.min(n, per * (n <= 6 ? 1 : n <= 20 ? 2 : 3));
      const pick = n <= want ? day.ids : Array.from({ length: want }, (_, k) => day.ids[Math.floor(((k + 0.5) * n) / want)]);
      day.batches = [];
      for (let k = 0; k < pick.length; k += per) day.batches.push(pick.slice(k, k + per));
      const far = prev && prev.v && day.v ? angle(prev.v, day.v) : 0;
      day.lead = !prev ? RP_LEAD : far > 2 * RAD ? clamp(0.5 + far / RAD / 40, RP_LEAD, 2.4) : 0;
      day.dur = day.lead + RP_BATCH * day.batches.length;
      day.seg = far > 0.3 * RAD ? arcSamples(prev.v, day.v, 0) : null;  // the trace from the day before
      day.trip = null;
      for (const i of day.ids) { const t = PH.tags[i].find((x) => x.startsWith('trip:')); if (t) { day.trip = t; break; } }
      prev = day;
    });
    RP.days = days;
    RP.start = y === 'all' ? days[0]?.date || '' : `${y}-01-01`;
    RP.end = y === 'all' ? days[days.length - 1]?.date || '' : `${y}-12-31`;
    RP.i = 0;
    RP.t = 0;
  }
  /** Which dots on the globe have photos that day, and where (their most photographed place). */
  function rpTags(day) {
    if (day.tags) return day.tags;
    const per = new Map();
    day.ids.forEach((i) => {
      const pl = PH.photos[i][1] >= 0 ? PH.photos[i][1] : day.place;
      if (pl == null) return;
      PH.tags[i].forEach((t) => {
        if (!G.byId.has(t)) return;
        let m = per.get(t);
        if (!m) per.set(t, (m = new Map()));
        m.set(pl, (m.get(pl) || 0) + 1);
      });
    });
    day.tags = new Map([...per].map(([t, m]) => [t, [...m].sort((a, b) => b[1] - a[1])[0][0]]));
    return day.tags;
  }
  function rpMark(k) {
    rpTags(RP.days[k]).forEach((pl, t) => { const n = G.byId.get(t); n.rpLast = k; n.rpPlace = pl; });
  }
  /** Lit today, faint where it was last seen, or not there yet; homes stay at their place. */
  function rpPlaceNodes() {
    const live = [];
    G.nodes.forEach((n) => {
      n.rpOff = n.rpLast < 0;
      n.rpOn = n.rpLast === RP.i;
      n.el.classList.toggle('rp-on', n.rpOn);
      n.el.classList.toggle('rp-seen', !n.rpOff && !n.rpOn);
      if (n.rpOff) { n.grp = n.grp0; return; }
      if (n.kind === 'home') n.geo = n.geo0;
      else { const c = placeCoords(n.rpPlace); n.geo = c ? { place: n.rpPlace, ...c } : n.geo0; }
      live.push(n);
    });
    groupGlobe(live);
    const now = RP.days[RP.i].date;
    G.links.forEach((l) => { l.rpOff = !l.mv || l.mv.date < RP.start || l.mv.date > now; });  // moves so far, nothing else
  }
  function rpSeek(j) {
    if (!RP.days.length) return;
    RP.i = clamp(j, 0, RP.days.length - 1);
    RP.t = RP.playing ? 0 : RP.days[RP.i].lead;  // paused: show the photos right away
    RP.batch = -2;
    RP.follow = true;
    if (RP.on) {
      G.nodes.forEach((n) => { n.rpLast = -1; n.rpPlace = null; });
      for (let k = 0; k <= RP.i; k++) rpMark(k);
      rpPlaceNodes();
      rpPrefetch(RP.i);
      rpLoop();
    }
    rpUI();
  }
  function rpNext() {  // the next day, without recounting the days before
    RP.i++;
    RP.t = 0;
    RP.batch = -2;
    rpMark(RP.i);
    rpPlaceNodes();
    rpPrefetch(RP.i);
    rpUI();
  }
  function rpPrefetch(j) {
    if (!serverOk) return;
    for (let k = j; k <= Math.min(RP.days.length - 1, j + 2); k++) {
      RP.days[k].batches.flat().forEach((i) => {
        if (!RP.pre.has(i)) { RP.pre.add(i); new Image().src = photoUrl(i, 'thumb'); }
        if (k <= j + 1 && !RP.pre.has(-1 - i)) { RP.pre.add(-1 - i); new Image().src = photoUrl(i, 'large'); }  // the sharp ones for today and tomorrow
      });
    }
  }

  function rpStart(j = 0, play = true) {
    if (!PH || state.view !== 'globe') return;
    rpBuild();  // fresh: the dots on the globe may have changed since the bar was drawn
    if (!RP.days.length) return;
    cancelAnimationFrame(G.anim);
    closeDrawer(false);
    tip.hidden = true;
    gHighlight(null);
    RP.on = true;
    RP.playing = play;
    gsvg.classList.add('replaying');
    rpLinks();
    layoutGlobe();
    checkServer().then(() => { if (RP.on) { RP.batch = -2; rpPrefetch(RP.i); rpLoop(); } });
    rpSeek(j);
    rpStrip();
  }
  function rpLinks() {
    G.links.forEach((l) => { l.mv = l.kind === 'move' ? D.moves.find((m) => m.n === l.n) : null; });
    $('hint').textContent = 'Space plays or pauses · ← → step through the days · Drag the globe to look around · Esc ends the replay';
  }
  /** The globe was drawn again during a replay (a switch in the corner): pick up the new dots. */
  function rpRebind() {
    rpLinks();
    RP.days.forEach((d) => { d.tags = null; });
    const { playing, t } = RP;
    rpSeek(RP.i);
    RP.t = t;
    RP.playing = playing;
    rpUI();
  }
  function rpStop(rerender = true) {
    if (!RP.on) return;
    RP.on = false;
    RP.playing = false;
    cancelAnimationFrame(RP.raf);
    RP.raf = 0;
    rpCardBox.replaceChildren();
    RP.cards = [];
    [rpTrace, rpTraceNow, rpLines].forEach((e) => e.setAttribute('d', ''));
    gsvg.classList.remove('replaying');
    if (rerender) { render(); fitGlobe(true); }  // the dots go back to where they belong
  }
  function rpToggle() {
    if (!RP.on) { rpStart(RP.i, true); return; }
    const day = RP.days[RP.i];
    if (!RP.playing && RP.i === RP.days.length - 1 && RP.t >= day.dur) { RP.playing = true; rpSeek(0); return; }  // play again
    RP.playing = !RP.playing;
    if (RP.playing) RP.follow = true;
    rpUI();
    rpLoop();
  }
  function rpStep(d) { if (RP.on) rpSeek(RP.i + d); else rpStart(clamp(RP.i + d, 0, RP.days.length - 1), false); }
  /** You grabbed the globe: pause, and let the camera be. */
  function rpHold() {
    if (!RP.on) return;
    RP.follow = false;
    if (RP.playing) { RP.playing = false; rpUI(); }
  }

  function rpLoop() { if (RP.on && !RP.raf) { RP.last = performance.now(); RP.raf = requestAnimationFrame(rpFrame); } }
  function rpFrame(now) {
    RP.raf = 0;
    if (!RP.on) return;
    const dt = Math.min(0.1, (now - RP.last) / 1000);
    RP.last = now;
    if (RP.playing) {
      RP.t += dt * RP.speed;
      if (RP.t >= RP.days[RP.i].dur) {
        if (RP.i < RP.days.length - 1) rpNext();
        else { RP.t = RP.days[RP.i].dur; RP.playing = false; rpUI(); }
      }
    }
    const day = RP.days[RP.i];
    const b = RP.t < day.lead ? -1 : Math.min(day.batches.length - 1, Math.floor((RP.t - day.lead) / RP_BATCH));
    if (b !== RP.batch) rpShowBatch(b);
    let moving = false;
    if (RP.follow && day.cam) {  // fly there: zoomed out while far away, in once close
      unfitGlobe();
      const a = 1 - Math.exp(-dt * (day.lead ? 3.2 / day.lead : 4) * Math.max(1, RP.speed));  // there by the end of the flight
      const dist = angle(vecOf(G.lat, G.lon), day.v);
      const kGoal = day.cam.k / (1 + dist / (18 * RAD));
      const dLon = wrap(day.cam.lon - G.lon);
      const lat = clamp(day.cam.lat, -60, 72);
      G.lon = wrap(G.lon + dLon * a);
      G.lat += (lat - G.lat) * a;
      G.k *= (kGoal / G.k) ** a;
      moving = Math.abs(dLon) > 0.02 || Math.abs(lat - G.lat) > 0.02 || Math.abs(Math.log(kGoal / G.k)) > 0.003;
    }
    drawGlobe();
    if (RP.playing || moving) rpLoop();
  }
  /** A new group of the day's photos: the old cards drift off, the new ones pop up. */
  function rpShowBatch(b) {
    RP.batch = b;
    RP.cards.forEach((c) => { c.el.classList.add('out'); setTimeout(() => c.el.remove(), 450); });
    RP.cards = [];
    RP.cardH = 0;  // sized once per group, when its photos have loaded
    const day = RP.days[RP.i];
    if (b < 0 || !serverOk) return;  // previews come from serve.py
    day.batches[b].forEach((i) => {
      const pl = PH.photos[i][1];
      const c = pl >= 0 ? placeCoords(pl) : null;
      const btn = document.createElement('button');
      btn.type = 'button';
      btn.className = 'rp-card';
      btn.style.visibility = 'hidden';
      btn.innerHTML = `<img src="${photoUrl(i, 'thumb')}" alt="Photo from ${dayStr(day.date)}${PH.places[pl] ? ` in ${esc(PH.places[pl])}` : ''}">`;
      btn.addEventListener('click', () => {
        rpHold();
        drawerIds = day.ids;
        showLightbox(day.ids.indexOf(i));
      });
      rpCardBox.appendChild(btn);
      const card = { el: btn, v: c ? vecOf(c.lat, c.lon) : day.v, ar: 4 / 3, ready: false };
      const img = btn.querySelector('img');
      img.addEventListener('load', () => {  // now its shape is known: portrait stays portrait
        card.ar = clamp(img.naturalWidth / img.naturalHeight || 4 / 3, 0.56, 1.8);
        card.ready = true;
        btn.classList.add('shown');
        if (RP.on) drawGlobe();
        const big = new Image();  // the small preview shows at once, the sharp one replaces it when it's ready
        big.onload = () => { if (btn.isConnected) img.src = big.src; };
        big.src = photoUrl(i, 'large');
      }, { once: true });
      img.addEventListener('error', () => {  // the file is gone (moved since the build?): no empty card
        const k = RP.cards.indexOf(card);
        if (k >= 0) RP.cards.splice(k, 1);
        btn.remove();
        if (RP.on) drawGlobe();
      }, { once: true });
      RP.cards.push(card);
    });
  }
  function arcPath(samples, r, upto = samples.length) {
    let d = '';
    let pen = false;
    for (let k = 0; k < upto; k++) {
      const p = proj(samples[k].v, r, samples[k].h);
      if (p[2] > 0 || Math.hypot(p[0] - G.cx, p[1] - G.cy) > r.R) { d += `${pen ? 'L' : 'M'}${f1(p[0])},${f1(p[1])}`; pen = true; } else pen = false;
    }
    return d;
  }
  /** Each frame: the trace so far, the spot you're at, and the photo cards above it. */
  function rpDraw(r) {
    const day = RP.days[RP.i];
    let past = '';
    for (let k = 1; k < RP.i; k++) if (RP.days[k].seg) past += arcPath(RP.days[k].seg, r);
    rpTrace.setAttribute('d', past);
    let now = '';
    if (day.seg) {  // today's leg draws itself while the camera flies
      const f = day.lead ? clamp(RP.t / day.lead, 0, 1) : 1;
      now = arcPath(day.seg, r, Math.max(2, Math.ceil(f * day.seg.length)));
    }
    rpTraceNow.setAttribute('d', now);
    const here = day.v && proj(day.v, r);
    rpHere.style.display = here && here[2] > 0.02 ? '' : 'none';
    if (here) rpHere.setAttribute('transform', `translate(${f1(here[0])},${f1(here[1])})`);
    const cards = RP.cards.filter((c) => c.ready);
    if (!cards.length) { rpLines.setAttribute('d', ''); return; }
    const pts = cards.map((c) => (c.v ? proj(c.v, r) : null));
    const vis = pts.filter((p) => p && p[2] > 0.05);
    if (!vis.length) { cards.forEach((c) => { c.el.style.visibility = 'hidden'; }); rpLines.setAttribute('d', ''); return; }
    const mx = vis.reduce((acc, p) => acc + p[0], 0) / vis.length;
    const my = vis.reduce((acc, p) => acc + p[1], 0) / vis.length;
    const gap = 12;
    const near = 40;  // keep the spot itself and its dots in view
    const left = 16;
    const right = innerWidth - ($('drawer').hidden ? 0 : $('drawer').offsetWidth) - 16;
    const top = 64;
    const bottom = Math.min($('replay').getBoundingClientRect().top, innerHeight - dockSpace()) - 14;
    const above = my - near - top;
    const under = bottom - my - near;
    const ar = cards.reduce((acc, c) => acc + c.ar, 0);
    if (!RP.cardH) {  // once per group, so the photos don't change size while the camera settles
      let h = clamp((bottom - top) * 0.42, 110, 380);
      h = Math.min(h, (right - left - gap * (cards.length - 1)) / ar);  // the row has to fit across
      RP.cardH = Math.max(72, Math.min(h, Math.max(above, under)));
    }
    const H = RP.cardH;
    const below = above < H && under > above;
    const y = below ? clamp(my + near, top, bottom - H) : clamp(my - near - H, top, bottom - H);
    const rowW = cards.reduce((acc, c) => acc + H * c.ar, 0) + gap * (cards.length - 1);
    let x = clamp(mx - rowW / 2, left, Math.max(left, right - rowW));
    let lines = '';
    cards.forEach((c, k) => {
      const w = H * c.ar;
      Object.assign(c.el.style, { visibility: '', left: `${f1(x)}px`, top: `${f1(y)}px`, width: `${f1(w)}px`, height: `${f1(H)}px` });
      const p = pts[k] && pts[k][2] > 0.05 ? pts[k] : [mx, my];
      lines += `M${f1(x + w / 2)},${f1(below ? y : y + H)}L${f1(p[0])},${f1(p[1])}`;
      x += w + gap;
    });
    rpLines.setAttribute('d', lines);
  }

  /** The bar: play, today's date and place, the strip of photo days, year, speed. */
  function rpUI() {
    const day = RP.days[RP.i];
    $('rp-play').innerHTML = RP.playing ? PAUSE_ICON : PLAY_ICON;
    $('rp-play').setAttribute('aria-label', RP.playing ? 'Pause' : 'Play');
    $('rp-close').hidden = !RP.on;
    $('rp-speed').textContent = `${RP.speed}×`;
    if (RP.on && day) {
      $('rp-date').textContent = fmtW.format(ms(day.date));
      const where = day.place != null ? pname(day.place) : 'No location';
      const trip = day.trip ? labelOf(day.trip) : '';
      $('rp-where').innerHTML = `${esc(where)}${trip && !trip.includes(where) ? ` <span class="muted">· ${esc(trip)}</span>` : ''}`;
    } else {
      $('rp-date').textContent = RP.short ? `Replay ${state.path.map(labelOf).join(' · ')}` : RP.year === 'all' ? 'Replay all years' : `Replay ${RP.year || ''}`;
      $('rp-where').textContent = RP.days.length ? `${plural(RP.days.length, 'day')} with photos` : 'No photos to replay';
    }
    $('rp-play').disabled = !RP.days.length;
    strip.setAttribute('aria-valuemax', String(RP.days.length));
    strip.setAttribute('aria-valuenow', String(RP.i + 1));
    strip.setAttribute('aria-valuetext', day ? dayStr(day.date) : '');
    rpHead();
  }
  function rpStrip() {
    strip.replaceChildren();
    const W = strip.clientWidth || 300;
    const H = 34;
    strip.setAttribute('viewBox', `0 0 ${W} ${H}`);
    RP.W = W;
    if (!RP.days.length || !RP.start) return;
    const t0 = ms(RP.start);
    const span = ms(RP.end) - t0 + DAY;
    const xOf = (d) => 1 + ((ms(d) - t0 + DAY / 2) / span) * (W - 2);
    RP.xOf = xOf;
    const base = 22;
    let ticks = '';
    if (RP.year !== 'all') {
      'JFMAMJJASOND'.split('').forEach((m, k) => {
        const x = xOf(`${RP.year}-${String(k + 1).padStart(2, '0')}-01`) - ((W - 2) / span) * (DAY / 2);
        ticks += `M${f1(x)},${base + 1}V${base + 4}`;
        txt(strip, m, { x: f1(x + 2), y: H - 1 });
      });
    } else {
      const y0 = Number(RP.start.slice(0, 4));
      const y1 = Number(RP.end.slice(0, 4));
      const every = Math.ceil((y1 - y0 + 1) / Math.max(1, Math.floor(W / 34)));
      for (let y = y0; y <= y1; y++) {
        const x = Math.max(1, xOf(`${y}-01-01`));
        ticks += `M${f1(x)},${base + 1}V${base + 4}`;
        if ((y - y0) % every === 0) txt(strip, `’${String(y).slice(2)}`, { x: f1(x + 2), y: H - 1 });
      }
    }
    el('path', { class: 'tick', d: ticks }, strip);
    const max = Math.max(...RP.days.map((d) => d.ids.length));
    RP.days.forEach((d) => { d.x = xOf(d.date); d.h = 2 + 17 * Math.sqrt(d.ids.length / max); });
    el('path', { class: 'bars', d: RP.days.map((d) => `M${f1(d.x)},${base}V${f1(base - d.h)}`).join('') }, strip);
    RP.pastEl = el('path', { class: 'past' }, strip);
    RP.headEl = el('path', { class: 'head' }, strip);
    RP.headDot = el('circle', { class: 'head-dot', r: 2.5, cy: 2.5 }, strip);
    rpHead();
  }
  function rpHead() {
    if (!RP.headEl || !RP.days.length || RP.days[0].x == null) return;
    const shown = RP.on || RP.i > 0;
    const day = RP.days[RP.i];
    RP.pastEl.setAttribute('d', shown ? RP.days.slice(0, RP.i + 1).map((d) => `M${f1(d.x)},22V${f1(22 - d.h)}`).join('') : '');
    RP.headEl.setAttribute('d', shown ? `M${f1(day.x)},2.5V23` : '');
    RP.headDot.setAttribute('cx', f1(day.x));
    RP.headDot.style.display = shown ? '' : 'none';
  }
  /** Called with every globe render: the years for this selection, the strip. */
  function rpRefresh() {
    const bar = $('replay');
    if (RP.on) return;
    if (state.view !== 'globe' || !PH) { bar.hidden = true; return; }
    const years = rpYears();
    if (!years.length) { bar.hidden = true; return; }
    bar.hidden = false;
    const sel = $('rp-year');
    const ids = matching(state.path);
    const a = PH.photos[ids[0]][0];
    const b = PH.photos[ids[ids.length - 1]][0];
    RP.short = state.path.length > 0 && (ms(b) - ms(a)) / DAY <= 92;  // a trip or a summer: its own days, start to end
    if (RP.short) {
      RP.year = 'all';
      sel.innerHTML = `<option value="all">${a === b ? dayStr(a) : `${dayStr(a)} – ${dayStr(b)}`}</option>`;
    } else {
      const fromPath = state.path.find((t) => t.startsWith('year:'));
      if (RP.year !== 'all' && !years.includes(RP.year)) RP.year = fromPath ? fromPath.slice(5) : years[0];
      if (RP.year === 'all' && years.length < 2) RP.year = years[0];
      sel.innerHTML = years.map((y) => `<option value="${y}">${y}</option>`).join('') + (years.length > 1 ? '<option value="all">All years</option>' : '');
    }
    sel.value = RP.year;
    sel.disabled = RP.short;
    rpBuild();
    rpStrip();
    rpUI();
    if (RP.want) setTimeout(rpKick, 0);  // "Replay this trip": start once the globe is drawn
  }
  /** Open the globe on a selection and play it day by day ("Replay this trip"). */
  function replayOnGlobe(path) {
    RP.want = true;
    go({ view: 'globe', path });
    setTimeout(rpKick, 0);
  }
  function rpKick() {
    if (!RP.want || RP.on || state.view !== 'globe' || !PH || $('replay').hidden) return;
    RP.want = false;
    rpStart(0, true);
  }
  /** The day under the pointer on the strip (the nearest one with photos). */
  function rpDayAt(e) {
    const rect = strip.getBoundingClientRect();
    const x = ((e.clientX - rect.left) * RP.W) / Math.max(1, rect.width);
    let lo = 0;
    let hi = RP.days.length - 1;
    while (lo < hi) { const mid = (lo + hi) >> 1; if (RP.days[mid].x < x) lo = mid + 1; else hi = mid; }
    return lo > 0 && Math.abs(RP.days[lo - 1].x - x) < Math.abs(RP.days[lo].x - x) ? lo - 1 : lo;
  }
  let scrub = null;
  strip.addEventListener('pointerdown', (e) => {
    if (!RP.days.length) return;
    strip.setPointerCapture(e.pointerId);
    scrub = { wasPlaying: RP.playing };
    tip.hidden = true;
    const k = rpDayAt(e);
    if (!RP.on) rpStart(k, false);
    else { RP.playing = false; rpSeek(k); }
  });
  strip.addEventListener('pointermove', (e) => {
    if (!RP.days.length || RP.days[0].x == null) return;
    const k = rpDayAt(e);
    if (scrub) { if (k !== RP.i) rpSeek(k); return; }
    const d = RP.days[k];
    tip.innerHTML = `<b>${dayStr(d.date)}</b><br>${plural(d.ids.length, 'photo')}${d.place != null ? ` · ${esc(pname(d.place))}` : ''}`
      + muted(RP.on ? 'Click to go to this day' : 'Click to start the replay here');
    tip.hidden = false;
    moveTipBox(e);
  });
  const endScrub = () => {
    if (!scrub) return;
    if (scrub.wasPlaying) { RP.playing = true; RP.t = 0; rpUI(); rpLoop(); }
    scrub = null;
  };
  strip.addEventListener('pointerup', endScrub);
  strip.addEventListener('pointercancel', endScrub);
  strip.addEventListener('pointerleave', () => { if (!scrub) tip.hidden = true; });
  strip.addEventListener('keydown', (e) => {
    const go = { ArrowRight: RP.i + 1, ArrowLeft: RP.i - 1, Home: 0, End: RP.days.length - 1 }[e.key];
    if (go == null || !RP.days.length) return;
    e.preventDefault();
    if (RP.on) rpSeek(go); else rpStart(clamp(go, 0, RP.days.length - 1), false);
  });
  $('replay').addEventListener('keyup', (e) => { if (e.key === ' ' && e.target.closest('button')) e.preventDefault(); });  // no second press
  $('rp-play').addEventListener('click', rpToggle);
  $('rp-close').addEventListener('click', () => rpStop());
  $('rp-speed').addEventListener('click', () => {
    RP.speed = RP_SPEEDS[(RP_SPEEDS.indexOf(RP.speed) + 1) % RP_SPEEDS.length];
    rpUI();
  });
  $('rp-year').addEventListener('change', (e) => {
    RP.year = e.target.value;
    if (!RP.on) { rpBuild(); rpStrip(); rpUI(); return; }
    const playing = RP.playing;
    rpBuild();
    if (!RP.days.length) { rpStop(); return; }
    RP.playing = playing;
    rpStrip();
    rpSeek(0);
  });

  // ------------------------------------------------------------ chat: ask Claude, see it in the graph (or the timeline, globe, review)
  /* One chat, in two places: in the middle of Home (the start page), and as a dock at the bottom of the other views.
     Ask about your life ("trips with Anna", "what was I up to in 2019?"): Claude looks it up and shows it, selecting
     the dots in the graph and opening their photos (a "show" event), and you keep refining from the dock ("only the
     summers"). Or say what was grouped wrongly: it saves a correction and rebuilds. Messages go to serve.py
     (/api/chat), which runs the agent in chat.py; replies stream back as JSON lines. After a rebuild the page
     reloads with the new data; the conversation is kept for this tab (sessionStorage), so it carries on. */
  const CHAT_KEY = 'life-atlas:chat';
  const newConv = () => (crypto.randomUUID ? crypto.randomUUID() : `${Date.now()}-${Math.random().toString(36).slice(2)}`);
  const chat = { conv: newConv(), items: [], dock: true, folded: true,
    ...(() => { try { return JSON.parse(sessionStorage.getItem(CHAT_KEY)) || {}; } catch (e) { return {}; } })() };
  delete chat.open;  // the left panel of before
  let chatStatus;  // from /api/chat/status; null when serve.py isn't running
  let chatOff = false;  // Settings › AI & privacy › Chat is off
  let chatBusy = false;
  let chatNow = '';  // what the agent is doing right now
  let chatPending = '';  // a message waiting for "Start chatting"
  let chatNav = false;  // the view is changing because Claude showed something
  let chatView = state.view;  // the view the chat was last placed in
  let dockFit = 0;  // the dock's height when the graph was last fitted
  function saveChat() { try { sessionStorage.setItem(CHAT_KEY, JSON.stringify(chat)); } catch (e) { /* storage off */ } }
  /** The chat's model, in the page's words: "Qwen" (on this computer, the default), "Claude", "ChatGPT", ... */
  const aiName = () => (chatStatus && chatStatus.ai) || 'the AI';
  const AIName = () => aiName().replace(/^the AI$/, 'The AI');  // at the start of a sentence
  /** Nothing the chat sends leaves this computer (Ollama, or a server on this computer or the home network). */
  const aiLocal = () => !!chatStatus && !!chatStatus.onDevice;
  const consentKey = () => `chat-consent:${chatStatus?.engine === 'custom' ? chatStatus.company : chatStatus?.engine || ''}`;
  /** Name the model in the labels that are in the page from the start. */
  function nameAI() {
    const n = aiName();
    $('chat-title').textContent = aiLocal() ? `${n} · on this computer` : chatStatus ? n : 'Chat';
    $('chat').setAttribute('aria-label', `Chat with ${n}`);
    $('chat-input').setAttribute('aria-label', `Message to ${n}`);
    $('btn-chat').title = `Chat with ${n} at the bottom: ask about what you see, refine it, or fix what was grouped wrongly`;
    $('chat-new').title = `Start over: ${n} forgets this conversation`;
    const sub = document.querySelector('#hm-hero .hm-sub, .hm-sub');
    if (sub) sub.textContent = `Ask about the places, trips and people in your photos. ${AIName()} looks it up and shows it in the graph, the timeline, the globe or the review, and you can keep refining.`;
  }
  /** The local model downloading (Download model): progress every second, then the chat is ready. */
  function watchPull() {
    if (watchPull.t) return;
    watchPull.t = setTimeout(() => api('chat/pull').then((p) => {
      watchPull.t = 0;
      if (!chatStatus) return;
      chatStatus.pull = p;
      if (p.state === 'done') askStatus(true); else renderChat();
      if (PREFS.open && PREFS.sec === 'privacy') renderPrefs();
    }, () => { watchPull.t = 0; }), 1000);
  }
  function askStatus(force) {
    if (chatStatus !== undefined && !force) return;
    if (chatStatus === undefined) chatStatus = false;
    fetch('api/chat/status', { cache: 'no-store' }).then((r) => (r.ok ? r.json() : null), () => null).then((j) => {
      chatStatus = j;
      if (j && j.enabled === false) chatOff = true;
      nameAI();
      placeChat();
      if (state.view === 'home') homePromptsRender();
      if (REC.open) recRender();
      if (state.view === 'review' && state.path.length) renderReview();
      if (PREFS.sec === 'privacy' && !$('prefs').hidden) renderPrefs();
    });
  }
  /** How much of the bottom of the window the dock covers. */
  function dockSpace() {
    const el = $('chat');
    return el.hidden || !el.classList.contains('dock') ? 0 : Math.max(0, innerHeight - el.offsetTop);  // offsetTop: without the slide-in
  }
  /** Where the chat goes: the middle of Home, or the dock at the bottom of the other views. */
  function placeChat() {
    const el = $('chat');
    const home = state.view === 'home';
    const focused = document.activeElement === $('chat-input');
    const slot = home ? $('hm-chat-slot') : $('root');
    if (el.parentNode !== slot) slot.append(el);
    el.classList.toggle('hero', home);
    el.classList.toggle('dock', !home);
    el.classList.toggle('folded', !home && chat.folded);
    el.hidden = chatOff || (!home && !chat.dock);
    document.body.classList.toggle('dock-on', !home && !el.hidden);
    $('btn-chat').hidden = chatOff;
    $('btn-chat').setAttribute('aria-pressed', String(!home && !el.hidden));
    $('hm-hero').hidden = chatOff;
    if (!el.hidden) {
      renderChat();
      askStatus();
      if (focused) $('chat-input').focus({ preventScroll: true });
    }
    setDockVar();
  }
  const setDockVar = () => document.documentElement.style.setProperty('--dock-space', `${Math.round(dockSpace())}px`);
  // the hint line at the bottom (two lines in a narrow window) stays readable under the dock
  new ResizeObserver(() => {
    document.documentElement.style.setProperty('--hint-h', `${$('hint').offsetHeight}px`);
    setDockVar();
  }).observe($('hint'));
  new ResizeObserver(() => setDockVar()).observe($('chat'));  // the chat grows as you type or it answers: the pages above it follow
  function setFolded(folded) {
    if (chat.folded === folded) return;
    chat.folded = folded;
    saveChat();
    placeChat();
    relayout();
  }
  /** Plain text with **bold**, `code`, "- " lists and paragraphs; everything else escaped. */
  function md(s) {
    const inline = (t) => esc(t).replace(/`([^`]+)`/g, '<code>$1</code>').replace(/\*\*([^*]+)\*\*/g, '<b>$1</b>');
    return s.trim().split(/\n{2,}/).map((para) => {
      const lines = para.split('\n');
      if (lines.every((l) => /^\s*[-•*]\s/.test(l))) return `<ul>${lines.map((l) => `<li>${inline(l.replace(/^\s*[-•*]\s/, ''))}</li>`).join('')}</ul>`;
      return `<p>${lines.map(inline).join('<br>')}</p>`;
    }).join('');
  }
  const CHECK = '<svg viewBox="0 0 16 16" aria-hidden="true"><path d="M3.5 8.5l3 3 6-7"></path></svg>';
  const GRAPH_SVG = '<svg viewBox="0 0 16 16" aria-hidden="true"><circle cx="4" cy="11" r="2"></circle><circle cx="12" cy="4.5" r="2"></circle><circle cx="12" cy="12.5" r="1.5"></circle><path d="M5.6 9.8l4.8-4M6 11.3l4.5 1"></path></svg>';
  const PIN_SVG = '<svg viewBox="0 0 16 16" aria-hidden="true"><path d="M6 2.5h4l-.6 4 2.1 2.2H4.5l2.1-2.2zM8 8.7v4.8"></path></svg>';
  const NOTE_SVG = '<svg viewBox="0 0 12 14" aria-hidden="true"><path d="M2 1.2h5.4L10 3.8v9H2z"></path></svg>';
  // ---- pinned answers: what Claude showed, kept on Home to open again (in this browser)
  const pinKey = (it) => JSON.stringify([it.view, it.main || 'home', it.path || [], it.dots || null, it.stat || null, it.compare || null, it.zoom || null, it.replay || false, it.about || null]);
  const pins = () => (Array.isArray(store.get('pins', [])) ? store.get('pins', []) : []);
  const isPinned = (it) => pins().some((x) => pinKey(x) === pinKey(it));
  function togglePin(it) {
    const key = pinKey(it);
    const have = pins();
    const next = have.some((x) => pinKey(x) === key) ? have.filter((x) => pinKey(x) !== key)
      : [{ view: it.view, main: it.main, path: it.path, dots: it.dots, stat: it.stat, compare: it.compare, zoom: it.zoom, answer: it.answer, replay: it.replay, about: it.about,
        ask: it.ask || '', pinned: localDay() }, ...have].slice(0, 24);
    store.set('pins', next);
  }
  const VIEW_WORD = { map: 'in the graph', timeline: 'in the timeline', globe: 'on the globe', stats: 'in Review', review: 'as a review' };  // stats: the old Stats page, now your life's review
  const STAT_WORD = { records: 'your records', 'photos-year': 'photos per year', 'away-year': 'days away per year', 'trip-month': 'when your trips start', weekday: 'photos by weekday', lived: 'time in each place you lived', countries: 'countries', continents: 'how much of each continent you have seen', people: 'people', 'people-chapters': 'people over your chapters', activities: 'activities' };  // = chat.py's STAT_PARTS
  const KIND_WORD = { home: 'places lived', cities: 'cities', trips: 'trips', people: 'people', activities: 'activities', countries: 'countries', years: 'years' };  // = chat.py's
  const kindList = (ks) => ks.map((k) => KIND_WORD[k]).join(', ').replace(/, ([^,]*)$/, ' and $1');
  const dotsOf = (it) => (Array.isArray(it.dots) ? it.dots.filter((k) => KINDS.includes(k)) : null);
  /** "trips around Lena › 2024 in the graph": what a show from Claude selected, in the graph's own words. */
  function showLabel(it) {
    if (it.view === 'stats') return `${STAT_WORD[it.stat] || 'your numbers'} in Review`;
    const path = (it.path || []).filter(validTag);
    const cmp = (it.compare || []).filter(validTag);
    if (cmp.length) return `${path.map(labelOf).join(' › ') || 'everything'} vs ${cmp.map(labelOf).join(' › ')} ${VIEW_WORD.timeline}`;
    if (it.zoom && !path.length) return `${span(it.zoom[0], it.zoom[1])} ${VIEW_WORD.timeline}`;
    if (it.replay && path.length) return `${path.map(labelOf).join(' › ')}, replayed on the globe`;
    if (it.about && it.about.length) return `photos of ${it.about.map(labelName).join(', ')}${path.length ? ` ${path.map(phrase).join(', ')}` : ''}`;
    if (it.view === 'review') return path.length ? `${path.map(labelOf).join(' › ')} ${VIEW_WORD.review}` : 'years and chapters to review';
    const dots = dotsOf(it);
    let what;
    if (path.length) {
      const sel = path.map(labelOf).join(' › ');
      what = dots && dots.length ? `${kindList(dots)} around ${sel}` : sel;
    } else {
      const main = it.main && it.main !== 'home' ? `all ${MAIN_LABEL[it.main].toLowerCase()}` : 'your places lived';
      what = dots && dots.length ? `${main}, with ${kindList(dots)}` : main === 'your places lived' && !dots ? 'the overview' : main;
    }
    return `${what} ${VIEW_WORD[it.view] || VIEW_WORD.map}`;
  }
  function itemHtml(it, k) {
    if (it.role === 'user') return `<div class="msg user">${esc(it.text)}</div>`;
    if (it.role === 'assistant') return `<div class="msg bot">${md(it.text) || '<p>…</p>'}</div>`;
    if (it.role === 'action') return `<div class="msg action">${CHECK}<span>${esc(it.text)}</span></div>`;
    if (it.role === 'show') {  // the view is the answer; a number asked for is said in one line above it
      const pinned = isPinned(it);
      return `<div class="showit">${it.answer ? `<p class="answer-text">${esc(it.answer)}</p>` : ''}<div class="showit-row">`
        + `<button type="button" class="msg show" data-show="${k}" title="Show it again">${GRAPH_SVG}<span>Showing ${esc(showLabel(it))}</span></button>`
        + `<button type="button" class="pin-btn" data-pin="${k}" aria-pressed="${pinned}" title="${pinned ? 'Unpin from Home' : 'Pin to Home: keep this to open again'}">${PIN_SVG}</button>`
        + (it.note && it.zoom ? `<button type="button" class="chat-link note-time" data-note-day="${esc(it.zoom[0])}">${NOTE_SVG}Write a note about this time</button>` : '')
        + '</div></div>';
    }
    if (it.role === 'error') return `<div class="msg error">${md(it.text)}</div>`;
    return `<div class="msg note">${esc(it.text)}</div>`;
  }
  /** Claude showed something: select it (and open its photos) in the graph, the timeline or the globe, or open
   *  the review of your whole life at the part that answers (view "stats", from when that was its own page). */
  function showFromChat(it) {
    const path = (it.path || []).filter(validTag);
    const view = VIEW_WORD[it.view] ? it.view : 'map';
    const main = MAINS.includes(it.main) ? it.main : 'home';
    chatNav = true;  // until the next render: this view change keeps the conversation open
    chat.folded = false;
    saveChat();
    if (view === 'stats') {
      STATS.focus = STAT_WORD[it.stat] ? it.stat : 'top';
      if (state.view === 'review' && !state.path.length) { chatNav = false; placeChat(); statsFocus(); } else go({ view: 'review', path: [] });
      return;
    }
    if (it.replay && path.length) { replayOnGlobe(path); return; }
    const about = Array.isArray(it.about) ? it.about.filter((x) => typeof x === 'string').slice(0, 4) : [];
    pendingAbout = about.length ? about : null;
    if (about.length && !path.length) {  // "photos of dogs": all of them, in the panel
      pendingAbout = null;
      nextDrawer = { mode: 'about', kind: 'act', title: about.map(labelName).join(', '), sub: 'all your photos', ids: (P) => P.photos.map((_, i) => i), about };
      go({ view: VIEW_WORD[view] && view !== 'stats' && view !== 'review' ? view : 'map', main, path: [], dots: dotsOf(it) });
      return;
    }
    const cmp = (it.compare || []).filter(validTag);
    if (it.zoom && view === 'timeline') TL.want = [ms(it.zoom[0]), ms(it.zoom[1]) + DAY];
    go({ view, main, path, dots: dotsOf(it), cmp: cmp.length && view === 'timeline' ? cmp : null }, !!it.photos && path.length > 0 && view !== 'review');
    if (view === 'review') $('stats-view').scrollTop = 0;
  }
  /** Five things to ask on Home, made from your own data: a person, a year, a country, a place, and one check. */
  function homePrompts() {
    const out = [];
    const person = D.people.find((p) => p.name !== ME);
    if (person) out.push(`Show me the trips I took with ${person.name}`);
    const now = D.range[1].slice(0, 4);
    const perYear = new Map();
    D.trips.forEach((t) => { const y = t.start.slice(0, 4); if (y !== now) perYear.set(y, (perYear.get(y) || 0) + t.days); });
    const year = [...perYear].sort((a, b) => b[1] - a[1])[0];
    if (year) out.push(`What was I up to in ${year[0]}?`);
    const last = D.periods[D.periods.length - 1];
    const homeLand = last && placeById.get(last.placeId)?.country;
    const abroad = new Map();
    D.trips.forEach((t) => (t.countries || []).forEach((c) => { if (c !== homeLand) abroad.set(c, (abroad.get(c) || 0) + t.days); }));
    const country = [...abroad].sort((a, b) => b[1] - a[1])[0];
    if (country) out.push(`Show my trips to ${country[0]}`);
    const visited = D.places.filter((p) => !staysOf.has(p.id) && !/^near /.test(p.name)).sort((a, b) => b.photoDays - a.photoDays)[0];
    if (visited) out.push(`When was I in ${visited.name}, and who was with me?`);
    out.push('Which of my homes look doubtful?');
    ['Where did I travel the most?', 'Who is in most of my photos?', 'Which countries have I been to?'].forEach((s) => { if (out.length < 5) out.push(s); });
    return out.slice(0, 5);
  }
  function homePromptsRender() {
    const box = $('hm-prompts');
    const ok = !chatOff && chatStatus !== null;
    box.hidden = !ok;
    box.innerHTML = ok ? homePrompts().map((s) => `<button type="button" class="hm-prompt" data-say="${esc(s)}">${esc(s)}</button>`).join('') : '';
  }
  $('hm-prompts').addEventListener('click', (e) => {
    const b = e.target.closest('[data-say]');
    if (b) sendChat(b.dataset.say);
  });
  function renderChat() {
    const el = $('chat');
    if (el.hidden) return;
    const consent = store.get(consentKey(), false);
    let html = '';
    const st = chatStatus;
    const loc = st && st.engine === 'local' ? st.local || {} : null;
    const pull = (st && st.pull) || {};
    const toPrefs = '<button type="button" class="chat-link" data-chat="prefs">Settings › AI &amp; privacy</button>';
    if (st === null) {
      html += '<div class="chat-card">The chat needs Life Atlas running on this computer. Start it with the start script in its folder (or restart it, if it was running before this update), then reload.</div>';
    } else if (loc && !loc.installed) {
      const how = { darwin: 'brew install ollama', win32: 'winget install Ollama.Ollama' }[st.platform] || 'curl -fsSL https://ollama.com/install.sh | sh';
      html += `<div class="chat-card"><b>One-time setup.</b> The chat runs on this computer with Ollama, a free app for AI models. Install it from <a href="https://ollama.com/download" target="_blank" rel="noopener">ollama.com/download</a> (or <code>${esc(how)}</code>), then <button type="button" class="chat-link" data-chat="recheck">check again</button>.`
        + ` Or chat with Claude or ChatGPT instead: ${toPrefs}.</div>`;
    } else if (loc && !loc.hasModel) {
      if (pull.state === 'running') {
        const pct = pull.total ? Math.round(100 * pull.done / pull.total) : 0;
        html += `<div class="chat-card"><b>Downloading ${esc(pull.model || st.localModel || '')}…</b> ${pull.total ? `${pct}% of ${(pull.total / 1e9).toFixed(1)} GB` : esc(pull.step || '')}`
          + `<div class="chat-progress"><i style="width:${pct}%"></i></div>You can keep using Life Atlas meanwhile.</div>`;
      } else {
        html += `<div class="chat-card"><b>One more step.</b> Download the model the chat runs on (${esc(st.localModel || '')}, a few GB, once).`
          + (pull.state === 'failed' ? `<p class="bad">${esc(pull.error || 'The download stopped.')}</p>` : '')
          + `<div class="chat-card-acts"><button type="button" class="primary" data-chat="pull">Download model</button><button type="button" class="chat-link" data-chat="prefs">Use another model</button></div></div>`;
      }
    } else if (st && st.problem) {
      html += `<div class="chat-card"><b>One more step.</b> ${esc(st.problem).replace(/Settings › AI &amp; privacy/, toPrefs)}</div>`;
    }
    html += chat.items.map(itemHtml).join('');
    if (chatPending && !consent && !aiLocal()) {  // a model on this computer sends nothing anywhere: nothing to agree to
      const co = esc((st && st.company) || 'its provider');
      html += `<div class="chat-card consent"><b>Before you start</b><p>The chat uses ${esc(aiName())}, an AI model at ${co}, over the internet. `
        + `What you type, and what it looks up to answer (place names, dates, trip names and people's names, unless you turn names off in Settings › AI &amp; privacy), is sent to ${co}. `
        + 'Your photos and notes are not. Everything else in Life Atlas stays on this computer.</p>'
        + '<p>If you ask for a fix, it\'s saved in <code>overrides.json</code>, and you can ask for any fix to be undone.</p>'
        + '<div class="chat-card-acts"><button type="button" class="primary" id="chat-consent">Start chatting</button><button type="button" class="chat-link" id="chat-later">Not now</button></div></div>';
    }
    if (chatBusy) html += `<div class="msg status" id="chat-status"><i></i><i></i><i></i><span>${esc(chatNow)}</span></div>`;
    const body = $('chat-body');
    body.innerHTML = html;
    body.scrollTop = body.scrollHeight;
    el.classList.toggle('has-items', !!html);
    $('hm-greet').hidden = chat.items.length > 0;
    $('chat-unfold').hidden = !html;
    $('chat-send').disabled = chatBusy || chatStatus === null || !!(chatStatus && !chatStatus.sdk);
    if (pull.state === 'running') watchPull();
    $('chat-input').placeholder = el.classList.contains('dock') && state.path.length
      ? 'Refine it: only 2019, with someone, without the trips…' : 'Ask about your life in photos…';
  }
  $('chat-body').addEventListener('click', (e) => {
    const b = e.target.closest('button');
    if (!b) return;
    if (b.dataset.chat === 'prefs') openPrefs('privacy');
    else if (b.dataset.chat === 'recheck') askStatus(true);
    else if (b.dataset.chat === 'pull') {
      api('chat/pull', {}).then((p) => { chatStatus.pull = p; renderChat(); },
        (err) => { chatStatus.pull = { state: 'failed', error: err.message }; renderChat(); });
    } else if (b.id === 'chat-consent') {
      store.set(consentKey(), true);
      const t = chatPending;
      chatPending = '';
      sendChat(t);
    } else if (b.id === 'chat-later') {
      $('chat-input').value = chatPending;
      chatPending = '';
      renderChat();
    } else if (b.dataset.show != null) {
      const it = chat.items[Number(b.dataset.show)];
      if (it) showFromChat(it);
    } else if (b.dataset.pin != null) {
      const it = chat.items[Number(b.dataset.pin)];
      if (!it) return;
      togglePin(it);
      const on = isPinned(it);
      b.setAttribute('aria-pressed', String(on));
      b.title = on ? 'Unpin from Home' : 'Pin to Home: keep this to open again';
    } else if (b.dataset.noteDay) {  // a quiet time: write down what happened, on its first day
      const d = b.dataset.noteDay;
      photoData().then(() => showDrawer({ ...dayPhotos(d), record: true }), () => {});
    }
  });
  function setChatNow(t) {
    chatNow = t;
    const s = document.querySelector('#chat-status span');
    if (s) s.textContent = t;
  }
  /** What the user is looking at, in the words of Claude's show tool, so "this", "here" and "only 2019" mean something. */
  function pageContext() {
    const view = { map: 'graph', home: 'home page (the chat, then the chapters of their life)', timeline: 'timeline', globe: 'globe', review: state.path.length ? 'review page (the story of the selection)' : 'review of their whole life (what the stats view shows, then their chapters and years)' }[state.view];
    const say = (t) => {
      const [p, v] = splitTag(t);
      if (p === 'home') return `lived ${pname(Number(v))}`;
      if (p === 'stay') { const s = periodById.get(Number(v)); return s ? `lived ${pname(s.placeId)} (when ${s.start}, the stay ${s.start} to ${s.end})` : t; }
      if (p === 'city') return `place ${cname(Number(v))}`;
      return `${{ trip: 'trip', person: 'person', act: 'activity', country: 'country', year: 'year' }[p]} ${v}`;
    };
    const sel = state.path.map(say).join(' > ');
    return `Viewing the ${view}${state.main !== 'home' && state.view !== 'home' ? ` (main dots: ${MAIN_LABEL[state.main].toLowerCase()})` : ''}. `
      + (sel ? `Selected: ${sel}${PH ? ` (${selectionSummary()})` : ''}.` : 'Nothing selected.')
      + (state.dots ? ` Dots around it: ${state.dots.length ? state.dots.map((k) => KIND_WORD[k]).join(', ') : 'none'}.` : '')
      + (!$('drawer').hidden ? ` Photo panel open: ${$('drawer-name').textContent}, ${$('drawer-meta').textContent}.` : '');
  }
  async function sendChat(text) {
    text = (text || '').trim();
    if (!text || chatBusy) return;
    chat.folded = false;
    if (!store.get(consentKey(), false) && !aiLocal()) {  // the first message to Claude waits for "Start chatting"
      chatPending = text;
      placeChat();
      return;
    }
    chat.items.push({ role: 'user', text });
    const turnStart = chat.items.length;
    chatBusy = true;
    chatNow = 'Thinking…';
    let cur = null;
    let rebuilt = false;
    placeChat();
    const add = (it) => { cur = null; chat.items.push(it); renderChat(); };
    const handle = (ev) => {
      if (ev.type === 'text') {
        if (!cur) { cur = { role: 'assistant', text: '' }; chat.items.push(cur); renderChat(); }
        cur.text += ev.text;
        const last = [...$('chat-body').querySelectorAll('.msg.bot')].pop();
        if (last) last.innerHTML = md(cur.text) || '<p>…</p>';
        $('chat-body').scrollTop = $('chat-body').scrollHeight;
        setChatNow('');
      } else if (ev.type === 'reset') {
        if (cur) cur.text = '';
      } else if (ev.type === 'look') setChatNow('Looking at your data…');
      else if (ev.type === 'show') {  // the graph is the answer: it replaces whatever Claude wrote on the way
        chat.items = [...chat.items.slice(0, turnStart).filter(Boolean), ...chat.items.slice(turnStart).filter((x) => x.role !== 'assistant')];
        const here = ['map', 'timeline', 'globe', 'review'].includes(state.view) ? state.view : 'map';  // no view from Claude: stay where you are
        const it = { role: 'show', view: VIEW_WORD[ev.view] ? ev.view : here, main: ev.main, path: Array.isArray(ev.path) ? ev.path : [], dots: Array.isArray(ev.dots) ? ev.dots : null, photos: !!ev.photos, stat: ev.stat || null, answer: typeof ev.answer === 'string' ? ev.answer.slice(0, 160) : null,
          compare: Array.isArray(ev.compare) && ev.compare.length ? ev.compare : null,
          zoom: Array.isArray(ev.zoom) && ev.zoom.length === 2 && ev.zoom.every((d) => /^\d{4}-\d{2}-\d{2}$/.test(d)) ? ev.zoom : null,
          note: !!ev.note, replay: !!ev.replay, about: Array.isArray(ev.about) ? ev.about.filter((x) => typeof x === 'string').slice(0, 4) : null, ask: text.slice(0, 200) };
        add(it);
        showFromChat(it);
      } else if (ev.type === 'action') add({ role: 'action', text: ev.text });
      else if (ev.type === 'progress') setChatNow(`Rebuilding: ${ev.text}`);
      else if (ev.type === 'rebuild') {
        if (ev.state === 'start') setChatNow('Rebuilding…');
        if (ev.state === 'done') { rebuilt = true; setChatNow('Rebuilt. Writing the answer…'); }
      } else if (ev.type === 'error') add({ role: 'error', text: ev.text });
      else if (ev.type === 'done' && ev.rebuilt) rebuilt = true;
      saveChat();
    };
    try {
      const res = await fetch('api/chat', {
        method: 'POST', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ conv: chat.conv, text, page: pageContext() }),
      });
      if (!res.ok || !res.body) throw new Error(res.status === 404 || res.status === 501 ? 'restart' : `error ${res.status}`);
      const reader = res.body.getReader();
      const dec = new TextDecoder();
      let buf = '';
      for (;;) {
        const { done, value } = await reader.read();
        if (done) break;
        buf += dec.decode(value, { stream: true });
        let i;
        while ((i = buf.indexOf('\n')) >= 0) {
          const line = buf.slice(0, i);
          buf = buf.slice(i + 1);
          if (line.trim()) handle(JSON.parse(line));
        }
      }
    } catch (err) {
      chat.items.push({ role: 'error', text: err.message === 'restart'
        ? 'The chat needs the newest `serve.py`: stop it (Ctrl+C) and start `python3 serve.py` again.'
        : `Lost the connection to serve.py (${err.message}).` });
    }
    chatBusy = false;
    if (rebuilt) chat.items.push({ role: 'note', text: 'Map updated with the new data' });
    saveChat();
    renderChat();
    setDockVar();
    if (Math.abs(dockSpace() - dockFit) > 40) relayout();  // the conversation grew over the graph: make room
    if (rebuilt) {
      // place ids and trip names can change in a rebuild: keep the view, drop those parts of the selection
      const q = new URLSearchParams(location.hash.slice(1));
      const keep = q.getAll('f').filter((t) => !/^(home|stay|trip):/.test(t));
      q.delete('f');
      keep.forEach((t) => q.append('f', t));
      history.replaceState(null, '', '#' + q.toString());
      setTimeout(() => location.reload(), 700);
    }
  }
  $('btn-chat').addEventListener('click', () => {
    if (state.view === 'home') {  // on Home the chat is right there
      $('home-view').scrollTo({ top: 0, behavior: 'smooth' });
      $('chat-input').focus({ preventScroll: true });
      return;
    }
    chat.dock = $('chat').hidden;
    saveChat();
    placeChat();
    relayout();
    if (chat.dock) $('chat-input').focus();
  });
  $('chat-close').addEventListener('click', () => { chat.dock = false; saveChat(); placeChat(); relayout(); });
  $('chat-fold').addEventListener('click', () => setFolded(true));
  $('chat-unfold').addEventListener('click', () => setFolded(false));
  $('chat-new').addEventListener('click', () => {
    if (chatBusy) return;
    chat.conv = newConv();
    chat.items = [];
    chatPending = '';
    saveChat();
    placeChat();
    if (state.view === 'home') $('chat-input').focus();
  });
  $('chat-form').addEventListener('submit', (e) => {
    e.preventDefault();
    if ($('chat-send').disabled) return;
    const v = $('chat-input').value;
    $('chat-input').value = '';
    sendChat(v);
  });
  $('chat-input').addEventListener('keydown', (e) => {
    if (e.key === 'Enter' && !e.shiftKey && !e.isComposing) { e.preventDefault(); $('chat-form').requestSubmit(); }
  });
  /** The chat dock or the photo panel opened, closed or grew: give the view the space that's left. */
  function relayout() {
    if (state.view === 'timeline') renderTimeline();
    else if (state.view === 'review') renderReview();
    else if (state.view === 'globe') { layoutGlobe(); scheduleGlobe(); }
    else if (fitted && sim.nodes.length) fitView(sim.nodes, true);
  }

  // ------------------------------------------------------------ settings
  // What the data says (people, photos, places, detection, chat) is saved by serve.py in overrides.json, the same
  // file the chat writes, and applied by a rebuild (a few seconds); the page then reloads. Display options stay in
  // this browser.
  const PREFS = {
    open: false, sec: store.get('prefs-sec', 'people'), data: null, down: false, q: '', qPlace: '', edit: null,
    timer: 0, poll: 0, due: false, running: false, step: '', done: false, failed: '', note: '', photoDue: false,
  };
  const SECTIONS = ['people', 'photos', 'places', 'notes', 'display', 'privacy'];
  const TUNING_LABEL = {
    radius_km: ['Size of a place', 'km', 'Photos within this distance count as one place, and leaving it counts as travelling.'],
    max_trip_gap: ['Quiet days inside a trip', 'days', 'Days without photos that still count as the same trip.'],
    min_home_days: ['Photo days to be a home', 'days', 'A place needs this many days with photos before it can be a home.'],
    move_cost: ['Days away before a move', 'days', 'Higher: long stays stay trips. Lower: long stays become homes.'],
  };
  function api(path, body) {
    return fetch(`api/${path}`, body === undefined ? { cache: 'no-store' }
      : { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) })
      .then((r) => r.json().catch(() => ({})).then((j) => { if (!r.ok) throw new Error(j.error || `${r.status}`); return j; }));
  }
  function openPrefs(sec) {
    if (sec) PREFS.sec = sec;
    PREFS.open = true;
    $('prefs').hidden = false;
    $('btn-prefs').setAttribute('aria-expanded', 'true');
    tip.hidden = true;
    renderPrefs();
    api('settings').then((j) => { PREFS.data = j; PREFS.down = false; if (j.rebuild?.state === 'running') watchRebuild(); renderPrefs(); },
      (e) => { PREFS.down = e.message === '404' ? 'old' : true; renderPrefs(); });  // 404: serve.py from before Settings
    if (!PH) photoData().then(() => { if (PREFS.open) renderPrefs(); }, () => {});
    setTimeout(() => $('prefs-nav').querySelector('[aria-current="true"]')?.focus(), 0);
  }
  function closePrefs() {
    if (!PREFS.open) return;
    PREFS.open = false;
    PREFS.edit = null;
    $('prefs').hidden = true;
    $('btn-prefs').setAttribute('aria-expanded', 'false');
    $('btn-prefs').focus();
    if (PREFS.due || PREFS.running || PREFS.done) applyAndReload();
  }
  /** One change: saved right away; changes to the data are applied together a moment later. */
  function change(op, body = {}, rebuild = true) {
    PREFS.note = '';
    return api('settings', { op, ...body }).then((j) => {
      if (PREFS.data) PREFS.data.overrides = j.overrides;
      if (rebuild) dueRebuild();
      renderPrefs();
      return j;
    }, (e) => { PREFS.note = `Not saved: ${e.message}`; renderPrefs(); throw e; });
  }
  function dueRebuild() {
    PREFS.due = true;
    PREFS.done = false;
    PREFS.failed = '';
    clearTimeout(PREFS.timer);
    PREFS.timer = setTimeout(startRebuild, 1500);  // a few clicks in a row: one rebuild
  }
  function startRebuild() {
    clearTimeout(PREFS.timer);
    if (!PREFS.due) return Promise.resolve();
    PREFS.due = false;
    PREFS.running = true;
    PREFS.step = 'Starting';
    renderFoot();
    return api('rebuild', {}).then(() => watchRebuild(), (e) => { PREFS.running = false; PREFS.failed = e.message; renderFoot(); toastDone(); });
  }
  function watchRebuild() {
    PREFS.running = true;
    clearTimeout(PREFS.poll);
    const tick = () => api('rebuild').then((s) => {
      if (s.state === 'running') {
        PREFS.step = s.step || '';
        renderFoot();
        if (!$('toast').hidden) $('toast').textContent = `Applying your settings… ${PREFS.step}`;
        PREFS.poll = setTimeout(tick, 600);
        return;
      }
      PREFS.running = false;
      if (s.state === 'failed') PREFS.failed = s.error || 'The build stopped with an error.';
      else if (!PREFS.due) PREFS.done = true;
      renderFoot();
      toastDone();
    }, () => { PREFS.poll = setTimeout(tick, 1500); });
    tick();
  }
  /** Settings closed (or a photo hidden and the photos closed): apply what's left, then load the new data. */
  function applyAndReload() {
    const t = $('toast');
    t.hidden = false;
    t.className = 'toast';
    t.textContent = 'Applying your settings…';
    if (PREFS.due) startRebuild(); else toastDone();
  }
  function toastDone() {
    const t = $('toast');
    if (t.hidden || PREFS.open || PREFS.running || PREFS.due) return;
    if (PREFS.failed) {
      t.className = 'toast bad';
      t.innerHTML = 'Couldn’t apply your settings: the rebuild failed. <button type="button" id="toast-open">Details</button>';
      $('toast-open').addEventListener('click', () => { t.hidden = true; openPrefs(); });
      return;
    }
    if (PREFS.done) { t.textContent = 'Loading the new data…'; location.reload(); }
  }
  const reloadSoon = () => { if (!PREFS.open && $('lightbox').hidden && $('drawer').hidden) applyAndReload(); };

  // ---- the panel
  const sw = (on, act, extra = '', disabled = false) => `<span class="switch-btn"><button type="button" class="toggle" role="switch" aria-checked="${on}" data-act="${act}" ${extra}${disabled ? ' disabled' : ''}><span class="switch"></span></button></span>`;
  const segBtns = (cur, act, opts) => `<div class="seg pref-seg">${opts.map(([v, l]) => `<button type="button" data-act="${act}" data-v="${esc(v)}" aria-pressed="${v === cur}">${esc(l)}</button>`).join('')}</div>`;
  const needServer = () => (PREFS.down === 'old'
    ? '<p class="notice">Life Atlas was started before Settings existed: close its window and start it again with the start script, then reload this page.</p>'
    : '<p class="notice">These settings change your data, so they need Life Atlas running: start it with the start script in its folder (start.command, start.bat or start.sh).</p>');
  function renderPrefs() {
    if (!PREFS.open) return;
    if (!SECTIONS.includes(PREFS.sec)) PREFS.sec = 'people';
    $('prefs-nav').querySelectorAll('button').forEach((b) => b.setAttribute('aria-current', String(b.dataset.sec === PREFS.sec)));
    const body = $('prefs-body');
    const keep = body.querySelector('input:focus');  // typing in a search box: don't lose it
    const focusId = keep && keep.id;
    const caret = keep && keep.selectionStart;
    const o = PREFS.data?.overrides || {};
    const server = PREFS.data && !PREFS.down;
    const html = {
      people: () => (server ? secPeople(o) : needServer()),
      photos: () => (server ? secPhotos(o) : needServer()),
      places: () => (server ? secPlaces(o) : needServer()),
      notes: secNotes,
      display: secDisplay,
      privacy: () => (server ? secPrivacy(o) : needServer()),
    }[PREFS.sec]();
    body.innerHTML = (PREFS.note ? `<p class="pref-note bad">${esc(PREFS.note)}</p>` : '') + html;
    if (focusId && $(focusId)) { const i = $(focusId); i.focus(); try { i.setSelectionRange(caret, caret); } catch (e) { /* not a text field */ } }
    renderFoot();
  }
  function renderFoot() {
    const f = $('prefs-foot');
    if (!PREFS.open) return;
    const d = PREFS.data;
    let h;
    if (PREFS.down) h = PREFS.down === 'old' ? 'Display settings only, until serve.py is restarted.' : 'Display settings only: open Life Atlas with <code>python3 serve.py</code> for the rest.';
    else if (!d) h = 'Loading…';
    else if (!d.canRebuild) h = 'Changes are saved. To apply them, run <code>python3 pipeline/build.py</code> once in Terminal, then they apply from here.';
    else if (PREFS.running) h = `<span class="spin" aria-hidden="true"></span>Applying… ${esc(PREFS.step)}`;
    else if (PREFS.due) h = '<span class="spin" aria-hidden="true"></span>Saved. Applying in a moment…';
    else if (PREFS.failed) h = `<span class="bad">The rebuild failed.</span> <details><summary>Details</summary><pre>${esc(PREFS.failed)}</pre></details>`;
    else if (PREFS.done) h = 'Applied. You’ll see the changes when you close Settings. <button type="button" class="pref-btn" data-act="reload-now">Show now</button>';
    else h = 'Changes to your data apply a few seconds after you make them (a rebuild). Display settings apply right away.';
    f.innerHTML = h;
  }

  function personRows(list, o) {
    const me = o.me || null;
    return list.map((p) => {
      const key = `person:${p.name}`;
      if (PREFS.edit === key) {
        return `<div class="pref-row editing"><span class="pr-name">${esc(p.name)}</span>`
          + `<form class="pr-edit" data-act="person-rename" data-name="${esc(p.name)}"><input id="pe-${esc(key)}" list="pref-people" placeholder="New name, or someone to merge with" maxlength="80" aria-label="New name for ${esc(p.name)}" value="">`
          + '<button type="submit" class="pref-btn primary">Save</button><button type="button" class="pref-btn" data-act="edit-cancel">Cancel</button></form></div>';
      }
      return `<div class="pref-row"><span class="pr-name">${esc(p.name)}${p.name === me ? ' <em class="pr-badge">you</em>' : ''}</span>`
        + `<span class="pr-meta">${p.days ? plural(p.days, 'day') : ''}</span><span class="pr-acts">`
        + `<button type="button" class="pref-btn" data-act="person-me" data-name="${esc(p.name)}" aria-pressed="${p.name === me}" title="${p.name === me ? 'Not you after all' : 'Leave yourself out of the people lists; your photos still count'}">${p.name === me ? 'This is me ✓' : 'This is me'}</button>`
        + `<button type="button" class="pref-btn" data-act="edit" data-key="${esc(key)}">Rename or merge</button>`
        + `<button type="button" class="pref-btn" data-act="person-hide" data-name="${esc(p.name)}">Hide</button></span></div>`;
    }).join('');
  }
  function secPeople(o) {
    const hidden = o.hide_people || [];
    const rename = Object.entries(o.rename_people || {});
    const all = tlData().people.map((p) => ({ name: p.name, days: p.days.length }));
    const q = PREFS.q.trim().toLowerCase();
    const shown = all.filter((p) => !hidden.includes(p.name) && (!q || p.name.toLowerCase().includes(q)));
    const strict = PREFS.data.strictness;
    return '<h3>People</h3>'
      + `<datalist id="pref-people">${all.map((p) => `<option value="${esc(p.name)}">`).join('')}</datalist>`
      + `<input class="pref-search" id="pref-q" type="search" placeholder="Find a person" value="${esc(PREFS.q)}" aria-label="Find a person">`
      + `<div class="pref-list">${personRows(shown, o) || '<p class="notice">Nobody by that name.</p>'}</div>`
      + '<p class="pref-help"><b>Hide</b> leaves someone out everywhere: the graph, the Timeline, the globe, captions and face naming. '
      + '<b>Rename or merge</b>: type a new name, or the name of someone already in the list to make them one person. '
      + '<b>This is me</b> keeps you out of the people lists, but your photos still count.</p>'
      + (hidden.length ? `<h4>Hidden</h4><div class="pref-list">${hidden.map((n) => `<div class="pref-row"><span class="pr-name">${esc(n)}</span><span class="pr-acts"><button type="button" class="pref-btn" data-act="person-show" data-name="${esc(n)}">Show again</button></span></div>`).join('')}</div>` : '')
      + (rename.length ? `<h4>Renamed and merged</h4><div class="pref-list">${rename.map(([a, b]) => `<div class="pref-row"><span class="pr-name">${esc(a)} → ${esc(b)}</span><span class="pr-acts"><button type="button" class="pref-btn" data-act="person-unrename" data-name="${esc(a)}">Undo</button></span></div>`).join('')}</div>` : '')
      + '<h4>Face model</h4>'
      + (PREFS.data.faces
        ? segBtns(strict, 'strictness', [['strict', 'Strict'], ['normal', 'Normal'], ['loose', 'Loose']])
          + '<p class="pref-help">How sure the model has to be before it tags a photo with someone you named. Strict: fewer photos, almost never a stranger. Loose: finds more, and now and then someone who only looks alike.</p>'
        : '<p class="pref-help">Face naming is off (it needs OpenCV and the face models, see the README).</p>');
  }
  function secPhotos(o) {
    const opt = o.photos || {};
    const left = D.meta.leftOut || {};
    let png = null;
    let byYear = null;
    if (PH) {
      png = PH.photos.filter((r) => /\.png$|screenshot|screen shot|bildschirmfoto|capture d|schermafbeelding|captura de pantalla/i.test(r[4] || '')).length;
      byYear = new Map();
      PH.photos.forEach((r) => { const y = Number(r[0].slice(0, 4)); byYear.set(y, (byYear.get(y) || 0) + 1); });
    }
    const first = Number(D.range[0].slice(0, 4));
    const last = Number(D.range[1].slice(0, 4));
    const cur = opt.before ? Number(opt.before.slice(0, 4)) : null;
    const years = [];
    let before = 0;
    for (let y = first; y <= last; y++) {
      if (y > first) years.push([y, before]);
      before += byYear ? byYear.get(y) || 0 : 0;
    }
    const was = (k, what) => (left[k] ? ` <span class="pr-meta">· ${num(left[k])} left out at the last rebuild</span>` : what);
    const src = D.meta.demo ? 'You’re looking at the demo: made-up photos of a made-up person.' : 'The folders, Photos library and Takeout exports Life Atlas reads.';
    return '<h3>Photos</h3>'
      + `<div class="pref-line"><div><b>Where your photos are</b><p class="pref-help">${src} Add or remove some, or turn on recognizing activities: it builds again.</p></div><button type="button" class="pref-btn${D.meta.demo ? ' primary' : ''}" data-act="photos-sources">${D.meta.demo ? 'Use my photos…' : 'Change photos…'}</button></div>`
      + `<div class="pref-line"><div><b>Leave out screenshots</b>${was('screenshots', png != null && !opt.screenshots ? ` <span class="pr-meta">· ${plural(png, 'photo')} now</span>` : '')}<p class="pref-help">PNG files, and files named like screenshots.</p></div>${sw(!!opt.screenshots, 'photos-screenshots')}</div>`
      + `<div class="pref-line"><div><b>Leave out documents and whiteboards</b>${was('documents', '')}<p class="pref-help">Photos the on-device labels recognized as documents, whiteboards, handwriting, receipts or screenshots. Labels exist for a sample of each day’s photos (about 4 in 10), so some will stay.</p></div>${sw(!!opt.documents, 'photos-documents')}</div>`
      + `<div class="pref-line"><div><b>Ignore photos dated before</b>${was('before', '')}<p class="pref-help">For cameras with a wrong date (a photo from 1 January 2000 makes it look like you lived somewhere since then).</p></div>`
      + `<select class="pref-select" data-act="photos-before" aria-label="Ignore photos dated before"><option value="">Keep every photo</option>${years.map(([y, n]) => `<option value="${y}-01-01"${cur === y ? ' selected' : ''}>${y}${byYear ? ` (${plural(n, 'photo')} before)` : ''}</option>`).join('')}</select></div>`
      + `<div class="pref-line"><div><b>Photos you hid</b> <span class="pr-meta">· ${num((o.hide_photos || []).length)}</span><p class="pref-help">Hide a single photo with <b>Hide photo</b> in the photo viewer.</p></div>`
      + `<button type="button" class="pref-btn" data-act="photos-unhide"${(o.hide_photos || []).length ? '' : ' disabled'}>Show them all again</button></div>`;
  }
  function placeRow(id, o, home) {
    const p = placeById.get(id);
    if (!p) return '';
    const key = `place:${id}`;
    const notHome = (o.not_home || []).some((e) => e && e.place === p.name && !e.from && !e.to);
    if (PREFS.edit === key || PREFS.edit === `merge:${id}`) {
      const merge = PREFS.edit !== key;
      return `<div class="pref-row editing"><span class="pr-name">${esc(p.name)}</span>`
        + `<form class="pr-edit" data-act="${merge ? 'place-merge' : 'place-rename'}" data-name="${esc(p.name)}"><input id="pe-${esc(PREFS.edit)}" ${merge ? 'list="pref-places" placeholder="Merge into which place?"' : 'placeholder="New name"'} maxlength="80" aria-label="${merge ? 'Place to merge into' : 'New name'}">`
        + '<button type="submit" class="pref-btn primary">Save</button><button type="button" class="pref-btn" data-act="edit-cancel">Cancel</button></form></div>';
    }
    const meta = home ? `${plural(staysOf.get(id).length, 'stay')} · ${duration(daysLived(id))}` : plural(p.photoDays, 'photo day');
    return `<div class="pref-row"><span class="pr-name">${esc(pfull(id))}</span><span class="pr-meta">${meta}</span><span class="pr-acts">`
      + (home || notHome ? `<button type="button" class="pref-btn" data-act="place-not-home" data-name="${esc(p.name)}" aria-pressed="${notHome}" title="${notHome ? 'Let it be a home again' : 'Your days there become trips from the home around them'}">${notHome ? 'Not a home ✓' : 'Not a home'}</button>` : '')
      + `<button type="button" class="pref-btn" data-act="edit" data-key="${key}">Rename</button>`
      + `<button type="button" class="pref-btn" data-act="edit" data-key="merge:${id}">Merge into…</button></span></div>`;
  }
  function corrections(o) {
    const out = [];
    const span2 = (e) => (e.from || e.to ? ` (${e.from || 'start'} – ${e.to || 'end'})` : '');
    (o.not_home || []).forEach((e, i) => out.push(['not_home', i, `${e.place} is not a home${span2(e)}`]));
    (o.homes || []).forEach((e, i) => out.push(['homes', i, `Lived in ${e.place}${span2(e)}`]));
    (o.merge_places || []).forEach((g, i) => out.push(['merge_places', i, `${(g.from || []).map((r) => r.place || r).join(', ')} merged into ${g.into?.place || g.into}`]));
    Object.entries(o.rename_places || {}).forEach(([a, b]) => out.push(['rename_places', a, `${a} is called ${b}`]));
    return out;
  }
  function secPlaces(o) {
    const q = PREFS.qPlace.trim().toLowerCase();
    const others = D.places.filter((p) => !staysOf.has(p.id) && (!q || p.name.toLowerCase().includes(q)))
      .sort((a, b) => b.photoDays - a.photoDays).slice(0, q ? 30 : 10);
    const T = PREFS.data.tuning;
    const set = o.settings || {};
    const fixes = corrections(o);
    return '<h3>Places &amp; trips</h3>'
      + `<datalist id="pref-places">${D.places.map((p) => `<option value="${esc(p.name)}">`).join('')}</datalist>`
      + `<h4>Places you lived</h4><div class="pref-list">${homeIds.map((id) => placeRow(id, o, true)).join('')}</div>`
      + `<h4>Other places</h4><input class="pref-search" id="pref-qplace" type="search" placeholder="Find a place" value="${esc(PREFS.qPlace)}" aria-label="Find a place">`
      + `<div class="pref-list">${others.map((p) => placeRow(p.id, o, false)).join('') || '<p class="notice">No place by that name.</p>'}</div>`
      + '<h4>Add a stay the photos missed</h4>'
      + '<form class="pref-add" data-act="home-add"><input name="place" list="pref-places" placeholder="Place" aria-label="Place" required>'
      + '<label>from <input name="from" type="date" required></label><label>to <input name="to" type="date" required></label>'
      + '<button type="submit" class="pref-btn primary">Add</button></form>'
      + (fixes.length ? `<h4>Corrections</h4><div class="pref-list">${fixes.map(([sect, k, text]) => `<div class="pref-row"><span class="pr-name">${esc(text)}</span><span class="pr-acts"><button type="button" class="pref-btn" data-act="fix-remove" data-sect="${sect}" data-key="${esc(String(k))}" data-num="${typeof k === 'number'}">Remove</button></span></div>`).join('')}</div><p class="pref-help">These include the ones the chat made.</p>` : '')
      + '<h4>Detecting homes and trips</h4><div class="pref-tune">'
      + Object.entries(TUNING_LABEL).map(([k, [label, unit, help]]) => {
        const t = T[k];
        const v = set[k] ?? t.default;
        return `<label class="pref-num"><span><b>${label}</b><span class="pref-help">${help}</span></span>`
          + `<span class="pref-num-in"><input type="number" data-act="tune" data-key="${k}" min="${t.min}" max="${t.max}" step="${k === 'radius_km' || k === 'move_cost' ? 0.5 : 1}" value="${v}" aria-label="${label}"><span class="unit">${unit}</span>`
          + `<span class="tail">${set[k] != null ? `<button type="button" class="pref-btn" data-act="tune-reset" data-key="${k}" title="Back to ${t.default}">Reset</button>` : '<span class="pr-meta">default</span>'}</span></span></label>`;
      }).join('') + '</div>';
  }
  function secDisplay() {
    const theme = document.documentElement.dataset.theme === 'light' ? 'light' : 'dark';
    return '<h3>Display</h3>'
      + `<div class="pref-line"><div><b>Start in</b><p class="pref-help">What opens when you open Life Atlas without a link.</p></div>${segBtns(store.get('start-view', 'home').replace(/^stats$/, 'review'), 'start-view', [['home', 'Home'], ['map', 'Graph'], ['timeline', 'Timeline'], ['globe', 'Globe'], ['review', 'Review']])}</div>`
      + `<div class="pref-line"><div><b>Theme</b></div>${segBtns(theme, 'theme', [['dark', 'Dark'], ['light', 'Light']])}</div>`
      + `<div class="pref-line"><div><b>People rows on the Timeline</b><p class="pref-help">The people on the most days in the time you’re looking at.</p></div>${segBtns(String(store.get('tl-people', 5)), 'tl-people', [['3', '3'], ['5', '5'], ['8', '8'], ['10', '10']])}</div>`
      + '<p class="pref-help">These are kept in this browser. The graph’s own settings (forces, labels) are under the sliders button on the graph.</p>';
  }
  function secPrivacy(o) {
    const c = o.chat || {};
    const on = c.enabled !== false;
    const names = c.names !== false;
    const st = chatStatus || {};
    const engine = c.engine || 'local';
    const runsHere = aiLocal();  // what serve.py says
    const co = esc(st.company || 'the provider');
    const keyBox = (who, page, label) => {
      const k = (st.keys || {})[who] || {};
      const saved = k.set ? (k.from === 'env' ? `From <code>${esc(k.var)}</code> (…${esc(k.end)}).` : `Saved on this computer (…${esc(k.end)}). <button type="button" class="pref-btn" data-act="chat-key-remove" data-for="${who}">Remove</button>`) : '';
      return `<div class="pref-line"><div><b>${label}</b><p class="pref-help">${saved || (page ? `Create one at <a href="${esc(page)}" target="_blank" rel="noopener">${esc(page.replace(/^https:\/\//, '').replace(/\/.*$/, ''))}</a>, then paste it here.` : 'Only if the server asks for one.')}`
        + ' It’s kept in your user folder, outside Life Atlas, and only sent to that service.</p>'
        + `<form class="pref-add" data-act="chat-key" data-for="${who}"><input name="key" type="password" autocomplete="off" spellcheck="false" placeholder="${k.set ? 'Paste a new key to replace it' : 'Paste the key'}" aria-label="${label}"><button type="submit" class="pref-btn">Save</button></form></div></div>`;
    };
    const modelBox = (who, help) => {
      const cur = (c.models || {})[who] || '';
      const def = (st.defaults || {})[who] || '';
      return `<div class="pref-line"><div><b>Model</b><p class="pref-help">${help}</p>`
        + `<form class="pref-add" data-act="chat-model" data-for="${who}"><input name="model" value="${esc(cur)}" spellcheck="false" placeholder="${esc(def || 'model name')}" aria-label="Model name"><button type="submit" class="pref-btn">Save</button></form></div></div>`;
    };
    let detail = '';
    if (engine === 'local') {
      const loc = st.local || {};
      const pull = st.pull || {};
      const pct = pull.total ? Math.round(100 * pull.done / pull.total) : 0;
      const state = st.engine !== 'local' ? ''
        : !loc.installed ? 'Ollama isn’t installed yet: get it from <a href="https://ollama.com/download" target="_blank" rel="noopener">ollama.com/download</a>.'
        : pull.state === 'running' ? `Downloading the model: ${pull.total ? `${pct}%` : esc(pull.step || '')}…`
        : !loc.hasModel ? `The model isn’t downloaded yet. <button type="button" class="pref-btn" data-act="chat-pull">Download model</button>${pull.state === 'failed' ? ` <span class="bad">${esc(pull.error || '')}</span>` : ''}`
        : 'Ready.';
      detail = `<p class="pref-help">Runs in <a href="https://ollama.com" target="_blank" rel="noopener">Ollama</a>, a free app for AI models, on this computer. ${state}</p>`
        + modelBox('local', 'Any model from <a href="https://ollama.com/search" target="_blank" rel="noopener">ollama.com/search</a> that can use tools. Bigger ones answer better but need more memory: the default fits in 8 GB.');
    } else if (engine === 'claude') {
      detail = keyBox('claude', st.keyPages?.claude, 'Anthropic API key')
        + (st.antProfile ? '<p class="pref-help">Or without a key: you’re signed in with <code>ant auth login</code>.</p>' : '<p class="pref-help">Or, without a key: sign in with <code>ant auth login</code> (Anthropic’s command-line tool), then restart Life Atlas.</p>')
        + modelBox('claude', 'Leave empty for the default.');
    } else if (engine === 'openai') {
      detail = keyBox('openai', st.keyPages?.openai, 'OpenAI API key') + modelBox('openai', 'Leave empty for the default.');
    } else {
      detail = `<div class="pref-line"><div><b>Server address</b><p class="pref-help">Any server that speaks the OpenAI API: LM Studio (<code>http://localhost:1234/v1</code>), llama.cpp (<code>http://localhost:8080/v1</code>), Ollama (<code>http://localhost:11434/v1</code>), vLLM, OpenRouter (<code>https://openrouter.ai/api/v1</code>)…</p>`
        + `<form class="pref-add" data-act="chat-url"><input name="url" value="${esc(c.url || '')}" spellcheck="false" placeholder="http://localhost:1234/v1" aria-label="Server address"><button type="submit" class="pref-btn">Save</button></form></div></div>`
        + modelBox('custom', 'The model’s name on that server. It has to support tools (function calling).')
        + keyBox('custom', '', 'API key (optional)');
    }
    return '<h3>AI &amp; privacy</h3>'
      + (runsHere ? `<p class="pref-help">Everything in Life Atlas runs on this computer, the chat too: your messages and what it looks up never leave ${engine === 'custom' ? 'your network' : 'it'}.</p>`
        : `<p class="pref-help">Everything in Life Atlas runs on this computer, except the chat: it sends your messages to ${esc(aiName())} (${co}), with the facts it looks up to answer them: place names, dates, trip names and, unless you turn it off below, people’s names. Photos and files are never sent.</p>`)
      + `<div class="pref-line"><div><b>Chat model</b><p class="pref-help">On this computer: private, free and offline, but slower and more often wrong. Claude or ChatGPT: sharper, over the internet, needs an API key (paid by use). Switching starts a new conversation.</p></div></div>`
      + segBtns(engine, 'chat-engine', [['local', 'On this computer'], ['claude', 'Claude'], ['openai', 'ChatGPT'], ['custom', 'Other server']]).replace('pref-seg', 'pref-seg engines')
      + detail
      + (st.problem && st.engine === engine && engine !== 'local' ? `<p class="pref-help bad">${esc(st.problem)}</p>` : '')
      + `<div class="pref-line"><div><b>Chat</b><p class="pref-help">Off: the chat goes away from Home and the other views${runsHere ? '' : ', and nothing is sent anywhere'}.</p></div>${sw(on, 'chat-enabled')}</div>`
      + (runsHere ? '' : `<div class="pref-line"><div><b>Send people’s names</b><p class="pref-help">Off: ${esc(aiName())} sees “Person 1”, “Person 2”… instead, and you still see the real names. Turning this on or off starts a new conversation.</p></div>${sw(names, 'chat-names', '', !on)}</div>`);
  }

  // ---- what the panel's buttons do
  const prefsBody = $('prefs-body');
  prefsBody.addEventListener('click', (e) => {
    const b = e.target.closest('[data-act]');
    if (!b || b.tagName === 'FORM' || b.tagName === 'SELECT' || b.tagName === 'INPUT' || b.disabled) return;
    const a = b.dataset.act;
    const name = b.dataset.name;
    const o = PREFS.data?.overrides || {};
    const acts = {
      edit: () => { PREFS.edit = b.dataset.key; renderPrefs(); setTimeout(() => prefsBody.querySelector('.pr-edit input')?.focus(), 0); },
      'edit-cancel': () => { PREFS.edit = null; renderPrefs(); },
      'person-hide': () => change('person.hide', { name, hidden: true }),
      'person-show': () => change('person.hide', { name, hidden: false }),
      'person-me': () => change('person.me', { name: o.me === name ? null : name }),
      'person-unrename': () => change('person.rename', { name, to: '' }),
      strictness: () => change('faces.strictness', { level: b.dataset.v }).then(() => { PREFS.data.strictness = b.dataset.v; renderPrefs(); }),
      'photos-screenshots': () => change('photos.set', { screenshots: !(o.photos || {}).screenshots }),
      'photos-documents': () => change('photos.set', { documents: !(o.photos || {}).documents }),
      'photos-unhide': () => change('photos.unhide_all'),
      'photos-sources': () => { closePrefs(); window.LifeAtlasSetup?.open(); },
      'place-not-home': () => change('place.not_home', { place: name, on: b.getAttribute('aria-pressed') !== 'true' }),
      'fix-remove': () => change('correction.remove', { section: b.dataset.sect, key: b.dataset.num === 'true' ? Number(b.dataset.key) : b.dataset.key }),
      'tune-reset': () => change('tuning.set', { key: b.dataset.key, value: null }),
      'chat-enabled': () => change('chat.set', { enabled: !((o.chat || {}).enabled !== false) }, false).then(chatButton),
      'chat-names': () => change('chat.set', { names: !((o.chat || {}).names !== false) }, false).then(() => { chatStatus = undefined; }),
      'chat-engine': () => change('chat.set', { engine: b.dataset.v }, false).then(() => {
        // follow-up questions you allowed for a model on this computer may go over the internet now: ask again first
        if (b.dataset.v !== 'local' && STORY.data?.memoir.claude === true) storyOp({ op: 'memoir', claude: false }).catch(() => {});
        askStatus(true);
      }),
      'chat-key-remove': () => change('chat.key', { for: b.dataset.for, key: '' }, false).then(() => askStatus(true)),
      'chat-pull': () => api('chat/pull', {}).then((p) => { if (chatStatus) chatStatus.pull = p; renderPrefs(); watchPull(); },
        (err) => { PREFS.note = err.message; renderPrefs(); }),
      'start-view': () => { store.set('start-view', b.dataset.v); renderPrefs(); },
      theme: () => { document.documentElement.dataset.theme = b.dataset.v; store.set('theme', b.dataset.v); renderPrefs(); },
      'tl-people': () => { store.set('tl-people', Number(b.dataset.v)); renderPrefs(); if (state.view === 'timeline') renderTimeline(); },
      'reload-now': () => { sessionStorage.setItem('life-atlas:prefs', PREFS.sec); location.reload(); },
      'note-open': () => { closePrefs(); openNote(b.dataset.id); },
      'note-del': () => deleteNote(b.dataset.id),
    };
    if (acts[a]) acts[a]();
  });
  prefsBody.addEventListener('submit', (e) => {
    const f = e.target.closest('form[data-act]');
    if (!f) return;
    e.preventDefault();
    const val = (n) => (f.elements[n] ? f.elements[n].value.trim() : '');
    const text = f.querySelector('input').value.trim();
    const done = () => { PREFS.edit = null; renderPrefs(); };
    const a = f.dataset.act;
    if (a === 'person-rename' && text) change('person.rename', { name: f.dataset.name, to: text }).then(() => { moveNote(`person:${f.dataset.name}`, `person:${text}`); done(); }, () => {});
    else if (a === 'place-rename' && text) change('place.rename', { place: f.dataset.name, to: text }).then(done, () => {});
    else if (a === 'place-merge' && text) change('place.merge', { place: f.dataset.name, into: text }).then(done, () => {});
    else if (a === 'home-add') change('home.add', { place: val('place'), from: val('from'), to: val('to') }).then(done, () => {});
    else if (a === 'chat-key' && text) change('chat.key', { for: f.dataset.for, key: text }, false).then(() => askStatus(true), () => {});
    else if (a === 'chat-model') change('chat.set', { model: text, for: f.dataset.for }, false).then(() => askStatus(true), () => {});
    else if (a === 'chat-url') change('chat.set', { url: text }, false).then(() => askStatus(true), () => {});
  });
  prefsBody.addEventListener('change', (e) => {
    const t = e.target;
    if (t.dataset.act === 'photos-before') change('photos.set', { before: t.value || null });
    else if (t.dataset.act === 'tune' && t.value !== '') change('tuning.set', { key: t.dataset.key, value: Number(t.value) }).catch(() => {});
  });
  prefsBody.addEventListener('input', (e) => {
    if (e.target.id === 'pref-q') { PREFS.q = e.target.value; renderPrefs(); }
    else if (e.target.id === 'pref-qplace') { PREFS.qPlace = e.target.value; renderPrefs(); }
  });
  $('prefs-nav').addEventListener('click', (e) => {
    const b = e.target.closest('button[data-sec]');
    if (!b) return;
    PREFS.sec = b.dataset.sec;
    PREFS.edit = null;
    store.set('prefs-sec', PREFS.sec);
    renderPrefs();
  });
  $('prefs-foot').addEventListener('click', (e) => {
    if (e.target.closest('[data-act="reload-now"]')) { sessionStorage.setItem('life-atlas:prefs', PREFS.sec); location.reload(); }
  });
  $('btn-prefs').addEventListener('click', () => (PREFS.open ? closePrefs() : openPrefs()));
  $('prefs-close').addEventListener('click', closePrefs);
  $('prefs').addEventListener('mousedown', (e) => { if (e.target === $('prefs')) closePrefs(); });

  // Hide photo, in the photo viewer: gone from the panel now, from the data once the photos are closed
  $('lb-hide').addEventListener('click', () => {
    const pos = lbPos;
    const i = drawerIds[pos];
    // after a rebuild, photo numbers point at other files until the page reloads
    if (PREFS.running || PREFS.done) { lbCaption('Your settings are being applied: hide it after the page reloads.'); return; }
    api('settings', { op: 'photo.hide', pos: i, hidden: true }).then(() => {
      hiddenNow.add(i);
      PREFS.due = true;
      PREFS.photoDue = true;
      $('drawer-body').querySelector(`.thumb[data-pos="${pos}"]`)?.classList.add('gone');
      const next = nextShown(pos, 1) ?? nextShown(pos, -1);
      if (next == null) closeLightbox(); else showLightbox(next);
      if (next != null) lbCaption('Hidden. Settings › Photos brings it back.');
    }, (e) => lbCaption(e.message === '404' ? 'Couldn’t hide it: restart serve.py (it’s from before Settings), then reload.' : `Couldn’t hide it: ${e.message}`));
  });
  /** Chat off in Settings: no chat on Home, no dock, no Chat button. */
  function chatButton() {
    chatOff = PREFS.data?.overrides?.chat?.enabled === false;
    chatStatus = undefined;
    placeChat();
    if (state.view === 'home') homePromptsRender();
  }
  if (sessionStorage.getItem('life-atlas:prefs')) {  // "Show now": back to where you were
    const sec = sessionStorage.getItem('life-atlas:prefs');
    sessionStorage.removeItem('life-atlas:prefs');
    setTimeout(() => openPrefs(sec), 0);
  }

  // ------------------------------------------------------------ stats view
  /* Records and numbers from data.js (and photos.js, once it's in): one hero figure, a row of tiles, records you
     can click to see their photos, and charts, each with a table of the same numbers. One series per chart, in the
     colour of what it counts (trips orange, people aqua, activities violet, the rest neutral), so no legends. */
  const STATS = { data: null, table: new Set(), tips: [], focus: null };  // focus: the card Claude's answer scrolls to, once
  const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
  const MONTHS_LONG = ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December'];
  const WEEKDAYS = ['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun'];
  const WEEKDAYS_LONG = ['Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday', 'Sunday'];
  const yearOf = (d) => Number(d.slice(0, 4));
  function statsData() {
    if (STATS.data) return STATS.data;
    const days = [...D.days].sort((a, b) => a.d.localeCompare(b.d));
    const y0 = yearOf(D.range[0]);
    const y1 = yearOf(D.range[1]);
    const perYear = new Map();
    for (let y = y0; y <= y1; y++) perYear.set(y, { year: y, photos: 0, days: 0, away: 0, trips: 0, countries: new Set() });
    let photos = 0;
    let busiest = days[0];
    const weekday = Array(7).fill(0);
    days.forEach((d) => {
      photos += d.n;
      const r = perYear.get(yearOf(d.d));
      if (r) { r.photos += d.n; r.days++; }
      if (d.n > busiest.n) busiest = d;
      weekday[(new Date(ms(d.d)).getUTCDay() + 6) % 7] += d.n;  // Monday first
    });
    // the longest run of days with photos, and the longest stretch without
    let streak = { n: 1, start: days[0].d, end: days[0].d };
    let run = { n: 1, start: days[0].d };
    let gap = { n: 0, after: days[0].d, before: days[0].d };
    for (let i = 1; i < days.length; i++) {
      const diff = Math.round((ms(days[i].d) - ms(days[i - 1].d)) / DAY);
      if (diff === 1) run.n++;
      else {
        if (diff - 1 > gap.n) gap = { n: diff - 1, after: days[i - 1].d, before: days[i].d };
        run = { n: 1, start: days[i].d };
      }
      if (run.n > streak.n) streak = { n: run.n, start: run.start, end: days[i].d };
    }
    const byMonth = Array(12).fill(0);
    const visits = new Map();  // place -> trips that went there
    let awayDays = 0;
    let km = 0;
    D.trips.forEach((t) => {
      byMonth[Number(t.start.slice(5, 7)) - 1]++;
      const r = perYear.get(yearOf(t.start));
      if (r) { r.trips++; (t.countries || []).forEach((c) => r.countries.add(c)); }
      for (let x = ms(t.start); x <= ms(t.end); x += DAY) {
        const ry = perYear.get(new Date(x).getUTCFullYear());
        if (ry) ry.away++;
        awayDays++;
      }
      new Set(t.placeIds).forEach((id) => visits.set(id, (visits.get(id) || 0) + 1));
      km += 2 * (tripFar.get(t.id)?.km || 0);  // there and back to the farthest place: a lower bound
    });
    const longest = D.trips.reduce((a, t) => (t.days > a.days ? t : a), D.trips[0]);
    const farthest = D.trips.reduce((a, t) => ((tripFar.get(t.id)?.km || 0) > (tripFar.get(a.id)?.km || 0) ? t : a), D.trips[0]);
    const [visitId, visitN] = [...visits].sort((a, b) => b[1] - a[1])[0] || [];
    const stay = D.periods.reduce((a, p) => (p.days > a.days ? p : a), D.periods[0]);
    const people = D.people.filter((p) => p.name !== ME);
    const topPerson = people[0];
    const known = people.filter((p) => p.days >= 5).sort((a, b) => (ms(b.last) - ms(b.first)) - (ms(a.last) - ms(a.first)))[0];
    const years = [...perYear.values()];
    const awayYear = years.reduce((a, r) => (r.away > a.away ? r : a), years[0]);
    const countryYear = years.reduce((a, r) => (r.countries.size > a.countries.size ? r : a), years[0]);
    const topMonth = byMonth.indexOf(Math.max(...byMonth));
    const where = (d) => {  // a trip on that day, else the place you lived
      const t = D.trips.find((x) => x.start <= d && x.end >= d);
      if (t) return { text: `on a trip: ${t.name}`, tag: `trip:${t.name}` };
      const p = D.periods.find((x) => x.start <= d && x.end >= d);
      return p ? { text: `at home in ${pname(p.placeId)}`, tag: null } : { text: '', tag: null };
    };
    const lived = homeIds.map((id) => ({ id, days: daysLived(id) })).sort((a, b) => b.days - a.days);
    const total = Math.round((ms(D.range[1]) - ms(D.range[0])) / DAY) + 1;
    STATS.data = {
      days, photos, total, perYear: years, busiest, busyWhere: where(busiest.d), streak, gap, weekday, byMonth, awayDays, km,
      longest, farthest, visitId, visitN, stay, people, topPerson, known, awayYear, countryYear, topMonth, lived,
    };
    return STATS.data;
  }

  // ---- marks: columns and ranked bars, drawn to the stats-view's width
  /** A column chart: thin columns from one baseline, 4px round tops, the tallest labeled, the rest in the tooltip. */
  function colChart(items, { color, w, h = 150, tipOf, label = (it) => it.label, every = 1, unit = '' }) {
    const L = 40;
    const B = 22;
    const pw = Math.max(80, w - L - 6);
    const ph = h - B - 14;
    const max = Math.max(1, ...items.map((it) => it.value));
    const step = niceStep(max / 3);
    const top = Math.ceil(max / step) * step;
    const slot = pw / items.length;
    const bw = Math.max(3, Math.min(24, slot - 4));
    const y = (v) => 14 + ph - (v / top) * ph;
    let g = '';
    for (let v = 0; v <= top + 1e-9; v += step) {
      g += `<line class="st-grid" x1="${L}" x2="${L + pw}" y1="${y(v)}" y2="${y(v)}"></line>`
        + `<text class="st-tick" x="${L - 6}" y="${y(v) + 3.5}" text-anchor="end">${compact(v)}</text>`;
    }
    const iMax = items.findIndex((it) => it.value === max);
    items.forEach((it, i) => {
      const x = L + i * slot + (slot - bw) / 2;
      const yt = y(it.value);
      const bh = 14 + ph - yt;
      const id = STATS.tips.push(tipOf(it)) - 1;
      if (bh > 0.5) g += `<path class="st-col" style="fill:${color}" d="${roundTop(x, yt, bw, bh, 4)}"></path>`;
      g += `<rect class="st-hit${it.tag ? ' link' : ''}" data-tip="${id}"${it.tag ? ` data-tag="${esc(it.tag)}"` : ''} x="${L + i * slot}" y="14" width="${slot}" height="${ph + 2}"></rect>`;
      if (i % every === 0) g += `<text class="st-xlabel" x="${x + bw / 2}" y="${h - 6}" text-anchor="middle">${esc(label(it))}</text>`;
      if (i === iMax) g += `<text class="st-value" x="${x + bw / 2}" y="${yt - 5}" text-anchor="middle">${num(it.value)}${unit}</text>`;
    });
    g += `<line class="st-base" x1="${L}" x2="${L + pw}" y1="${y(0)}" y2="${y(0)}"></line>`;
    return `<svg class="st-chart" width="${w}" height="${h}" viewBox="0 0 ${w} ${h}" role="img">${g}</svg>`;
  }
  function roundTop(x, y, w, h, r) {
    r = Math.min(r, h, w / 2);
    return `M${x},${y + h}V${y + r}Q${x},${y} ${x + r},${y}H${x + w - r}Q${x + w},${y} ${x + w},${y + r}V${y + h}Z`;
  }
  function niceStep(raw) {
    const p = 10 ** Math.floor(Math.log10(Math.max(raw, 1e-9)));
    const m = raw / p;
    return (m <= 1 ? 1 : m <= 2 ? 2 : m <= 2.5 ? 2.5 : m <= 5 ? 5 : 10) * p;
  }
  const compact = (v) => (v >= 10000 ? `${Math.round(v / 1000)}K` : v >= 1000 && v % 1000 ? `${(v / 1000).toFixed(1)}K` : v >= 1000 ? `${v / 1000}K` : num(v));
  /** Ranked bars: name, a thin bar from the left, the value at its tip. Rows are buttons when they lead somewhere. */
  function barList(items, { color, tipOf, fmt = num }) {
    const max = Math.max(1, ...items.map((it) => it.value));
    return `<div class="st-bars">${items.map((it) => {
      const id = STATS.tips.push(tipOf(it)) - 1;
      const tag = it.tag ? ` data-tag="${esc(it.tag)}"` : '';
      const el = it.tag ? 'button type="button"' : 'div';
      return `<${el} class="st-bar-row${it.tag ? ' link' : ''}" data-tip="${id}"${tag}><span class="st-bar-name">${esc(it.label)}</span>`
        + `<span class="st-bar-track"><span class="st-bar" style="width:${Math.max(0.8, (100 * it.value) / max)}%;background:${color}"></span>`
        + `<span class="st-bar-val">${fmt(it.value)}</span></span></${it.tag ? 'button' : 'div'}>`;
    }).join('')}</div>`;
  }
  const tipHtml = (value, label, more = '') => `<b>${value}</b><br><span class="muted">${label}</span>${more ? `<br>${more}` : ''}`;
  function tableHtml(head, rows) {
    return `<table class="st-table"><thead><tr>${head.map((x, i) => `<th${i ? ' class="num"' : ''}>${esc(x)}</th>`).join('')}</tr></thead>`
      + `<tbody>${rows.map((r) => `<tr>${r.map((x, i) => `<td${i ? ' class="num"' : ''}>${esc(String(x))}</td>`).join('')}</tr>`).join('')}</tbody></table>`;
  }
  /** A chart card with a Table button: the same numbers without hovering. */
  function card(id, title, sub, chart, table, wide = false) {
    const on = STATS.table.has(id);
    return `<section class="st-card${wide ? ' wide' : ''}" data-card="${id}"><header class="st-card-head"><div><h3>${esc(title)}</h3>${sub ? `<p>${sub}</p>` : ''}</div>`
      + `<button type="button" class="st-switch" data-table="${id}" aria-pressed="${on}">${on ? 'Chart' : 'Table'}</button></header>`
      + `<div class="st-card-body">${on ? table() : chart()}</div></section>`;
  }

  // ---- coverage and people over time (Stats cards)
  const CONTINENT_OF = window.LIFE_ATLAS_COUNTRIES || null;  // web/countries.js, from GeoNames
  /** Per continent: how many of its countries (and territories) you have photos in, and which. */
  function continentData() {
    if (!CONTINENT_OF) return null;
    const total = new Map();
    Object.values(CONTINENT_OF).forEach((c) => total.set(c, (total.get(c) || 0) + 1));
    const seen = new Map();
    D.countries.forEach(([c, n]) => {
      const k = CONTINENT_OF[c];
      if (!k) return;
      let a = seen.get(k);
      if (!a) seen.set(k, (a = []));
      a.push([c, Number(n)]);
    });
    if (!seen.size) return null;
    return [...total].filter(([k]) => k !== 'Antarctica' || seen.has(k))
      .map(([k, t]) => ({ label: k, total: t, list: seen.get(k) || [], value: (seen.get(k) || []).length }))
      .sort((a, b) => b.value / b.total - a.value / a.total || b.total - a.total);
  }
  function continentChart(rows) {
    return `<div class="st-cov">${rows.map((r) => {
      const id = STATS.tips.push(tipHtml(`${r.value} of ${r.total}`, `countries and territories in ${esc(r.label)}`,
        r.list.length ? esc(r.list.map((x) => x[0]).join(', ')) : 'none yet')) - 1;
      return `<div class="st-cov-row" data-tip="${id}"><span class="st-bar-name">${esc(r.label)}</span>`
        + `<span class="st-cov-track"><span class="st-cov-fill" style="width:${Math.max(r.value ? 1.5 : 0, (100 * r.value) / r.total)}%"></span></span>`
        + `<span class="st-cov-val">${r.value}<span class="muted"> / ${r.total}</span></span>`
        + `${r.list.length ? `<span class="st-cov-list">${r.list.map(([c]) => `<button type="button" class="rv-link" data-tag="country:${esc(c)}">${esc(c)}</button>`).join(', ')}</span>` : ''}</div>`;
    }).join('')}</div>`;
  }
  /** Your most photographed people, chapter by chapter: who was there in which part of your life. */
  function peopleChapters(S) {
    const ch = chapters();
    const top = S.people.slice(0, 10).filter((p) => p.periods);
    if (!top.length || ch.length < 2) return null;
    const rows = top.map((p) => { const m = new Map(p.periods); return { p, cells: ch.map((c) => m.get(c.id) || 0) }; });
    const max = Math.max(1, ...rows.flatMap((r) => r.cells));
    return { ch, rows, max };
  }
  const HEAT = [18, 36, 56, 78, 100];  // percent of the people colour, fewer days to more
  function peopleChaptersChart(M) {
    const bin = (v) => (v ? HEAT[Math.min(HEAT.length - 1, Math.floor((Math.sqrt(v / M.max)) * HEAT.length - 1e-9))] : 0);
    const cols = `minmax(76px, 132px) repeat(${M.ch.length}, minmax(0, 1fr))`;
    const head = `<div class="st-heat-row head" style="grid-template-columns:${cols}"><span></span>${M.ch.map((c, k) => `<span class="st-heat-ch" title="${esc(`${k + 1}. ${pname(c.placeId)}, ${span(c.start, c.end)}`)}"><b>${k + 1}</b> ${esc(pname(c.placeId))}</span>`).join('')}</div>`;
    const body = M.rows.map((r) => `<div class="st-heat-row" style="grid-template-columns:${cols}"><span class="st-bar-name">${esc(r.p.name)}</span>${r.cells.map((v, k) => {
      const c = M.ch[k];
      const id = STATS.tips.push(tipHtml(plural(v, 'day'), `with ${esc(r.p.name)} in ${esc(pname(c.placeId))}`, `${esc(span(c.start, c.end))}${v ? ' · click for the review' : ''}`)) - 1;
      const pct = bin(v);
      return v ? `<button type="button" class="st-heat-cell" data-tip="${id}" data-rv-path="${esc(`${chapterTag(c)}|person:${r.p.name}`)}" style="background:color-mix(in oklab, var(--people) ${pct}%, transparent)" aria-label="${esc(`${r.p.name} in ${pname(c.placeId)}: ${plural(v, 'day')}`)}"></button>`
        : `<span class="st-heat-cell empty" data-tip="${id}"></span>`;
    }).join('')}</div>`).join('');
    const legend = `<div class="st-heat-legend"><span>Fewer days</span>${HEAT.map((p) => `<i style="background:color-mix(in oklab, var(--people) ${p}%, transparent)"></i>`).join('')}<span>More</span></div>`;
    return `<div class="st-heat">${head}${body}</div>${legend}`;
  }
  /** Where a page (Stats, a review) starts: below the title and the toolbar, or the title alone when the toolbar is at the bottom (narrow windows). */
  function hudTop() {
    const bar = $('hud-right').querySelector('.toolbar').getBoundingClientRect();
    return Math.max(document.querySelector('.hud-left').getBoundingClientRect().bottom, bar.top < innerHeight / 2 ? bar.bottom : 0);
  }
  /** Nothing selected: the review of your whole life. Your numbers and records, your chapters and years, and charts;
   *  a record, a bar, a chapter or a year opens its own review. */
  function lifeReviewHtml(inner, data, pics) {
    const S = statsData();
    const two = inner >= 760;
    const cw = (wide) => Math.floor((wide || !two ? inner : (inner - 16) / 2) - 34);  // a card's plot width
    const years = (ymd) => (ymd / 365.25).toFixed(1).replace(/\.0$/, '');
    const pct = (a, b) => `${Math.round((100 * a) / Math.max(1, b))}%`;
    const tripsTotal = D.trips.length;
    const dayTrips = D.trips.filter((t) => t.days === 1).length;
    const tiles = [
      ['Places lived', num(homeIds.length), `${plural(D.moves.length, 'move')}`],
      ['Trips', num(tripsTotal - dayTrips), `+ ${plural(dayTrips, 'day trip')}`],
      ['Countries', num(D.countries.length), D.countries[0] ? `most days: ${esc(D.countries[0][0])}` : ''],
      ['Days away', num(S.awayDays), `${pct(S.awayDays, S.total)} of all days`],
      ['People', num(S.people.length), 'in your photos'],
      ['Days with photos', num(S.days.length), `${pct(S.days.length, S.total)} of all days`],
    ];
    const rec = [];
    const R = (label, value, detail, tag, act) => rec.push({ label, value, detail, tag, act });
    if (S.longest) R('Longest trip', duration(S.longest.days), `${esc(S.longest.name)} · ${tripDates(S.longest)}`, `trip:${S.longest.name}`);
    if (S.farthest) {
      const f = tripFar.get(S.farthest.id);
      R('Farthest from home', `${num(Math.round(f.km))} km`, `${esc(pfull(f.id))} · from ${esc(pname(S.farthest.baseId))} · ${month(S.farthest.start)}`, `trip:${S.farthest.name}`);
    }
    if (S.visitId != null) R('Most visited', esc(pname(S.visitId)), `${plural(S.visitN, 'trip')} went there`, `city:${S.visitId}`);
    if (S.stay) R('Longest at one home', duration(S.stay.days), `${esc(pfull(S.stay.placeId))} · ${span(S.stay.start, S.stay.end)}`, staysOf.get(S.stay.placeId).length > 1 ? `stay:${S.stay.id}` : `home:${S.stay.placeId}`);
    R('Busiest photo day', plural(S.busiest.n, 'photo'), `${dayStr(S.busiest.d)}${S.busyWhere.text ? ` · ${esc(S.busyWhere.text)}` : ''}`, null, `day:${S.busiest.d}`);
    R('Longest photo streak', plural(S.streak.n, 'day'), `in a row · ${dayStr(S.streak.start)} – ${dayStr(S.streak.end)}`);
    if (S.gap.n > 0) {
      const odd = S.gap.after === S.days[0].d && S.gap.n > 365;  // a lone early photo: often a camera with a wrong date
      R('Quietest stretch', plural(S.gap.n, 'day'), `without a photo · after ${dayStr(S.gap.after)}${odd ? '. A camera with a wrong date? Settings › Photos can ignore photos before a year.' : ''}`, null, odd ? 'prefs:photos' : null);
    }
    if (S.awayYear && S.awayYear.away) R('Most time away', String(S.awayYear.year), `${plural(S.awayYear.away, 'day')} away on ${plural(S.awayYear.trips, 'trip')}`, `year:${S.awayYear.year}`);
    if (S.countryYear && S.countryYear.countries.size) R('Most countries in a year', String(S.countryYear.year), `${plural(S.countryYear.countries.size, 'country', 'countries')} on trips`, `year:${S.countryYear.year}`);
    if (S.topPerson) R('Most days together', esc(S.topPerson.name), `in your photos on ${plural(S.topPerson.days, 'day')}`, `person:${S.topPerson.name}`);
    if (S.known && S.known !== S.topPerson) R('Longest in your photos', esc(S.known.name), `${duration(Math.round((ms(S.known.last) - ms(S.known.first)) / DAY))}, since ${month(S.known.first)}`, `person:${S.known.name}`);
    if (S.byMonth[S.topMonth]) R('Favourite month to travel', MONTHS_LONG[S.topMonth], `${plural(S.byMonth[S.topMonth], 'trip')} started then`);
    if (S.km) R('Distance on trips', `${num(Math.round(S.km / 1000) * 1000)}+ km`, `${(S.km / 40075).toFixed(1)}× around the Earth, counting each trip there and back`);

    const y = S.perYear;
    const every = Math.max(1, Math.ceil(36 / ((cw(false) - 46) / y.length)));
    const yLabel = (it) => (every > 1 ? `’${String(it.label).slice(2)}` : String(it.label));
    const cont = continentData();
    const heat = peopleChapters(S);
    const cards = [
      card('photos-year', 'Photos per year', `${num(S.photos)} photos on ${plural(S.days.length, 'day')}`,
        () => colChart(y.map((r) => ({ label: r.year, value: r.photos, tag: `year:${r.year}`, r })), {
          color: 'var(--home)', w: cw(false), every, label: yLabel,
          tipOf: (it) => tipHtml(plural(it.value, 'photo'), String(it.label), `${plural(it.r.days, 'day')} with photos · click for its review`) }),
        () => tableHtml(['Year', 'Photos', 'Days with photos'], y.map((r) => [r.year, num(r.photos), num(r.days)]))),
      card('away-year', 'Days away per year', 'On trips, from wherever you lived then',
        () => colChart(y.map((r) => ({ label: r.year, value: r.away, tag: `year:${r.year}`, r })), {
          color: 'var(--trips)', w: cw(false), every, label: yLabel,
          tipOf: (it) => tipHtml(plural(it.value, 'day'), `away in ${it.label}`, `${plural(it.r.trips, 'trip')} · ${pct(it.value, 365)} of the year · click for its review`) }),
        () => tableHtml(['Year', 'Days away', 'Trips', 'Countries'], y.map((r) => [r.year, num(r.away), num(r.trips), num(r.countries.size)]))),
      card('trip-month', 'When your trips start', 'Trips by the month they began',
        () => colChart(S.byMonth.map((v, i) => ({ label: MONTHS[i], value: v, i })), {
          color: 'var(--trips)', w: cw(false), label: (it) => it.label[0] + (cw(false) > 380 ? it.label.slice(1) : ''),
          tipOf: (it) => tipHtml(plural(it.value, 'trip'), `started in ${MONTHS_LONG[it.i]}`) }),
        () => tableHtml(['Month', 'Trips'], S.byMonth.map((v, i) => [MONTHS_LONG[i], num(v)]))),
      card('weekday', 'Photos by weekday', `Most on ${WEEKDAYS_LONG[S.weekday.indexOf(Math.max(...S.weekday))]}s`,
        () => colChart(S.weekday.map((v, i) => ({ label: WEEKDAYS[i], value: v })), {
          color: 'var(--home)', w: cw(false), tipOf: (it) => tipHtml(plural(it.value, 'photo'), `on ${it.label}s`) }),
        () => tableHtml(['Weekday', 'Photos'], S.weekday.map((v, i) => [WEEKDAYS[i], num(v)]))),
      card('lived', 'Time in each place you lived', 'All stays together, trips included',
        () => barList(S.lived.map((l) => ({ label: pname(l.id), value: l.days, tag: `home:${l.id}`, id: l.id })), {
          color: 'var(--home)', fmt: (v) => duration(v),
          tipOf: (it) => tipHtml(duration(it.value), esc(pfull(it.id)), `${plural(staysOf.get(it.id).length, 'stay')} · click for its review`) }),
        () => tableHtml(['Place', 'Days', 'Stays'], S.lived.map((l) => [pfull(l.id), num(l.days), staysOf.get(l.id).length]))),
      card('countries', 'Countries', `Days with photos, top ${Math.min(10, D.countries.length)} of ${D.countries.length}`,
        () => barList(D.countries.slice(0, 10).map(([c, n]) => ({ label: c, value: Number(n), tag: `country:${c}` })), {
          color: 'var(--home)', tipOf: (it) => tipHtml(plural(it.value, 'day'), esc(it.label), 'click for its review') }),
        () => tableHtml(['Country', 'Days'], D.countries.map(([c, n]) => [c, num(Number(n))]))),
      cont && card('continents', 'How much of each continent', `Countries and territories with your photos, of all in GeoNames`,
        () => continentChart(cont),
        () => tableHtml(['Continent', 'Visited', 'Of', 'Countries'], cont.map((r) => [r.label, r.value, r.total, r.list.map((x) => x[0]).join(', ') || '–']))),
      card('people', 'People', `Days in your photos, top ${Math.min(10, S.people.length)}${ME ? ', without you' : ''}`,
        () => barList(S.people.slice(0, 10).map((p) => ({ label: p.name, value: p.days, tag: `person:${p.name}`, p })), {
          color: 'var(--people)', tipOf: (it) => tipHtml(plural(it.value, 'day'), `with ${esc(it.label)}`, `${span(it.p.first, it.p.last)} · click for its review`) }),
        () => tableHtml(['Person', 'Days', 'Photos', 'First', 'Last'], S.people.map((p) => [p.name, num(p.days), num(p.photos), month(p.first), month(p.last)]))),
      heat && card('people-chapters', 'People over the chapters', 'Days in your photos with each person, in each place you lived',
        () => peopleChaptersChart(heat),
        () => tableHtml(['Person', ...heat.ch.map((c, k) => `${k + 1}. ${pname(c.placeId)}`)], heat.rows.map((r) => [r.p.name, ...r.cells.map(num)])), true),
      card('activities', 'Activities', activitiesNote(),
        () => barList(D.activities.slice(0, 10).map(([a, n]) => ({ label: a, value: Number(n), tag: `act:${a}` })), {
          color: 'var(--activities)', tipOf: (it) => tipHtml(plural(it.value, 'day'), esc(it.label), 'click for its review') }),
        () => tableHtml(['Activity', 'Days'], D.activities.map(([a, n]) => [a, num(Number(n))]))),
    ];
    return `<div class="st-hero"><div class="st-kicker">Your life in review</div><div class="st-hero-num">${years(S.total)} years</div>`
      + `<p>${span(D.range[0], D.range[1])} · ${num(S.photos)} photos on ${plural(S.days.length, 'day')}. A record, a bar, a chapter or a year opens its own review.</p>`
      + '<p class="rv-hero-acts"><button type="button" class="hm-poster" data-book title="Your chapters with their names and words, and all your memories, by date: to print or save as a PDF">Print your story as a book</button></p></div>'
      + `<div class="st-tiles">${tiles.map(([l, v, d]) => `<div class="st-tile"><span class="st-tile-label">${l}</span><span class="st-tile-value">${v}</span><span class="st-tile-sub">${d}</span></div>`).join('')}</div>`
      + `<h2 class="st-h">Records</h2><div class="st-records" data-card="records">${rec.map((r) => {
        const go2 = r.tag || r.act;
        const attrs = r.tag ? ` data-tag="${esc(r.tag)}"` : r.act ? ` data-act="${esc(r.act)}"` : '';
        return `<${go2 ? 'button type="button"' : 'div'} class="st-rec${go2 ? ' link' : ''}"${attrs}><span class="st-rec-label">${r.label}</span>`
          + `<span class="st-rec-value">${r.value}</span><span class="st-rec-detail">${r.detail}</span></${go2 ? 'button' : 'div'}>`;
      }).join('')}</div>`
      + lifeOverview((html) => STATS.tips.push(html) - 1, data, pics)
      + `<h2 class="st-h">Over time and by kind</h2><div class="st-cards${two ? ' two' : ''}">${cards.filter(Boolean).join('')}</div>`
      + '<p class="st-foot">Days away count every day of a trip, from its first photo to its last. Distances are straight lines from the place you lived then. '
      + 'Click a record, a bar, a chapter or a year for its own review, or select anything in the graph, the timeline or the globe and click <b>Review</b>.</p>';
  }
  /** Scroll your life's review to the card that answers what you asked Claude, and light it up for a moment. */
  function statsFocus() {
    const id = STATS.focus;
    STATS.focus = null;
    if (!id || state.view !== 'review' || state.path.length) return;
    const host = $('stats-view');
    const el = id === 'top' ? null : host.querySelector(`[data-card="${id}"]`);
    const calm = matchMedia('(prefers-reduced-motion: reduce)').matches;
    if (!el) { host.scrollTo({ top: 0, behavior: calm ? 'auto' : 'smooth' }); return; }
    const top = el.getBoundingClientRect().top - host.getBoundingClientRect().top + host.scrollTop - (id === 'records' ? 52 : 16);
    host.scrollTo({ top: Math.max(0, top), behavior: calm ? 'auto' : 'smooth' });
    el.classList.remove('st-flash');
    void el.offsetWidth;  // restart the animation when it's the same card again
    el.classList.add('st-flash');
    setTimeout(() => el.classList.remove('st-flash'), 2000);
  }
  // ------------------------------------------------------------ review: the story of a selection
  // A page about what you selected: a year, a chapter (a place you lived), a trip, a person, or a mix ("2023 with
  // Anna"). The numbers first, then where you lived and were, the trips, who was there and who was new, firsts,
  // month by month, a few moments and photos. With nothing selected it is the review of your whole life (lifeReviewHtml).
  const REVIEW = { firsts: null };
  const LIFE_BACK = '<button type="button" class="rv-link rv-back" data-rv-life>← Your life in review</button>';
  /** The first day of every country, place and person in your photos (for "new this year"). */
  function reviewFirsts() {
    if (REVIEW.firsts && REVIEW.firsts.v === PH.faceVersion) return REVIEW.firsts;
    const first = new Map();
    PH.photos.forEach((r, i) => {
      for (const t of PH.tags[i]) {
        if ((t.startsWith('country:') || t.startsWith('city:') || t.startsWith('person:')) && !first.has(t)) first.set(t, r[0]);
      }
    });
    REVIEW.firsts = { v: PH.faceVersion, first };
    return REVIEW.firsts;
  }
  function renderReview() {
    const host = $('stats-view');
    STATS.tips = [];
    const hudBottom = hudTop();
    host.style.top = `${Math.round(hudBottom + 6)}px`;
    const inner = Math.min(980, host.clientWidth - 44);
    const wrap = (html) => `<div class="st-wrap rv" style="width:${inner}px">${html}</div>`;
    // what you were typing (a chapter's name or words) keeps its place when the page is drawn again
    const act = document.activeElement;
    const keep = act && host.contains(act) && act.dataset.rvField ? [act.dataset.rvField, act.dataset.ch, act.selectionStart, act.selectionEnd] : null;
    const refocus = () => {
      const f = keep && host.querySelector(`[data-rv-field="${keep[0]}"][data-ch="${keep[1]}"]`);
      if (f) { f.focus({ preventScroll: true }); try { f.setSelectionRange(keep[2], keep[3]); } catch (e) { /* fine */ } }
      host.querySelectorAll('textarea[data-rv-field]').forEach(sizeText);
    };
    const later = () => {  // the photo index, whether serve.py makes previews, and the chapters' names come in a moment later
      const want = location.hash;
      Promise.all([photoData(), checkServer(), loadStory()]).then(() => { if (location.hash === want && state.view === 'review') renderReview(); }, () => {});
    };
    if (!state.path.length) {  // your whole life: the numbers, records and charts, and the same chapters and years as on Home
      const data = PH ? homeData() : null;
      const pics = PH ? (serverOk ? 'yes' : serverOk === false ? 'no' : 'wait') : 'wait';
      const w = Math.min(1120, host.clientWidth - 44);
      host.innerHTML = `<div class="st-wrap rv life" style="width:${w}px">${lifeReviewHtml(w, data, pics)}</div>`;
      fitStrip(host);
      if (!PH || serverOk == null || !STORY.loaded) later();
      if (STATS.focus) (viewMove ? viewMove.finished.catch(() => {}) : Promise.resolve()).then(() => requestAnimationFrame(statsFocus));  // a scroll during the switch gets lost
      return;
    }
    if (!PH || serverOk == null) {  // the photo index, and whether serve.py makes previews
      if (!PH) host.innerHTML = wrap('<p class="rv-wait">Counting photos…</p>');
      const want = location.hash;
      Promise.all([photoData(), checkServer()]).then(() => { if (location.hash === want && state.view === 'review') renderReview(); }, () => {});
      if (!PH) return;
    }
    const path = state.path;
    const ids = matching(path);
    const title = path.map(labelOf).join(' · ');
    const chapter = path.length === 1 ? chapterOfTag(path[0]) : null;
    if (!ids.length) { host.innerHTML = wrap(`<div class="st-hero">${LIFE_BACK}<div class="st-hero-num rv-title">${esc(title)}</div><p>No photos fit this selection.</p></div>`); return; }
    const a = PH.photos[ids[0]][0];
    const b = PH.photos[ids[ids.length - 1]][0];
    const days = new Map();
    const at = new Map();  // city -> days
    const who = new Map();
    const acts = new Map();
    const lands = new Map();
    const tripN = new Map();  // trip id -> photos
    const inPath = new Set(path);
    const addDay = (m, k, d) => { let s = m.get(k); if (!s) m.set(k, (s = new Set())); s.add(d); };
    for (const i of ids) {
      const d = PH.photos[i][0];
      days.set(d, (days.get(d) || 0) + 1);
      for (const t of PH.tags[i]) {
        if (inPath.has(t)) continue;  // what you selected is in every photo
        if (t.startsWith('city:')) addDay(at, t, d);
        else if (t.startsWith('person:') && t !== meTag) addDay(who, t, d);
        else if (t.startsWith('act:')) addDay(acts, t, d);
        else if (t.startsWith('country:')) addDay(lands, t, d);
      }
      const u = PH.units[i];
      if (u.startsWith('trip#')) tripN.set(Number(u.slice(5)), (tripN.get(Number(u.slice(5))) || 0) + 1);
    }
    const ranked = (m) => [...m].map(([tag, s]) => ({ tag, label: labelOf(tag), value: s.size })).sort((x, y) => y.value - x.value || x.label.localeCompare(y.label));
    const trips = [...tripN.keys()].map((id) => tripById.get(id)).filter(Boolean).sort((x, y) => x.start.localeCompare(y.start));
    const awayDays = [...days.keys()].filter((d) => trips.some((t) => t.start <= d && d <= t.end)).length;
    const { first } = reviewFirsts();
    // new here: the first day you were there (or with them) is one of this selection's days
    const isNew = (tag, m) => m.get(tag)?.has(first.get(tag));
    const newLands = ranked(lands).filter((x) => isNew(x.tag, lands));
    const newPlacesAll = ranked(at).filter((x) => isNew(x.tag, at));
    const newPlaces = newPlacesAll.filter((x) => !newLands.some((l) => placeById.get(Number(x.tag.slice(5)))?.country === l.label));  // the rest are in the new countries
    const newPeople = ranked(who).filter((x) => isNew(x.tag, who));
    const lived = D.periods.filter((p) => p.start <= b && p.end >= a);
    const spanDays = Math.round((ms(b) - ms(a)) / DAY) + 1;

    // the numbers
    const tiles = [
      ['Photos', num(ids.length), `on ${plural(days.size, 'day')}`],
      ['Days away', num(awayDays), `${plural(trips.length, 'trip')}`],
      ['Places', num(at.size), newPlacesAll.length ? `${num(newPlacesAll.length)} new` : 'none new'],
      ['Countries', num(lands.size), newLands.length ? `${num(newLands.length)} new` : 'none new'],
      ['People', num(who.size), newPeople.length ? `${num(newPeople.length)} new` : 'none new'],
    ];
    const tileHtml = `<div class="st-tiles">${tiles.map(([l, v, d]) => `<div class="st-tile"><span class="st-tile-label">${l}</span><span class="st-tile-value">${v}</span><span class="st-tile-sub">${d}</span></div>`).join('')}</div>`;
    // ranked lists whose rows narrow the review ("2023 › Anna")
    const bars = (items, color, unit = 'day') => `<div class="st-bars">${items.map((it) => {
      const id = STATS.tips.push(tipHtml(plural(it.value, unit), esc(it.label), 'click for its own review')) - 1;
      return `<button type="button" class="st-bar-row link" data-tip="${id}" data-rv="add:${esc(it.tag)}"><span class="st-bar-name">${esc(it.label)}</span>`
        + `<span class="st-bar-track"><span class="st-bar" style="width:${Math.max(0.8, (100 * it.value) / Math.max(1, items[0].value))}%;background:${color}"></span>`
        + `<span class="st-bar-val">${num(it.value)}</span></span></button>`;
    }).join('')}</div>`;
    const sec = (h, body) => (body ? `<h2 class="st-h">${h}</h2>${body}` : '');
    const livedHtml = lived.length && !(lived.length === 1 && path.length === 1 && homeOfTag(path[0]) != null)
      ? `<p class="rv-lived">${lived.map((p) => `Lived in <button type="button" class="rv-link" data-rv="set:${staysOf.get(p.placeId).length > 1 ? `stay:${p.id}` : `home:${p.placeId}`}">${esc(pname(p.placeId))}</button> ${esc(span(p.start, p.end))}`).join(' · ')}</p>` : '';
    // trips, each with a photo
    const pics = serverOk === true;
    const tripCards = trips.slice(0, 12).map((t) => {
      const mine = ids.filter((i) => PH.units[i] === `trip#${t.id}`);
      const ph = pics && mine.length ? mine[mine.length >> 1] : null;
      const far = tripFar.get(t.id);
      return `<button type="button" class="rv-trip" data-rv-trip="${t.id}">${ph != null ? `<img src="${photoUrl(ph, 'thumb')}" alt="" loading="lazy">` : '<span class="rv-trip-noimg"></span>'}`
        + `<span class="rv-trip-txt"><b>${esc(tripShort(t))}</b><span>${esc(tripDates(t))} · ${plural(t.days, 'day')}${far && far.km >= 50 ? ` · ${num(Math.round(far.km))} km` : ''}</span>`
        + `${t.people.length ? `<span>with ${esc(t.people.slice(0, 2).map((x) => x[0]).join(', '))}</span>` : ''}</span></button>`;
    }).join('');
    // month by month (or year by year, for a long selection)
    const months = Math.round(spanDays / 30.44);
    const byYear = months > 48;
    const keyOf = (d) => (byYear ? d.slice(0, 4) : d.slice(0, 7));
    const per = new Map();
    for (let t = Date.UTC(Number(a.slice(0, 4)), byYear ? 0 : Number(a.slice(5, 7)) - 1, 1); t <= ms(b); ) {
      const dt = new Date(t);
      per.set(byYear ? String(dt.getUTCFullYear()) : `${dt.getUTCFullYear()}-${String(dt.getUTCMonth() + 1).padStart(2, '0')}`, 0);
      t = byYear ? Date.UTC(dt.getUTCFullYear() + 1, 0, 1) : Date.UTC(dt.getUTCFullYear(), dt.getUTCMonth() + 1, 1);
    }
    days.forEach((n, d) => per.set(keyOf(d), (per.get(keyOf(d)) || 0) + 1));
    const maxM = Math.max(1, ...per.values());
    const rhythm = per.size > 1 ? `<div class="rv-months">${[...per].map(([k, n]) => {
      const id = STATS.tips.push(tipHtml(plural(n, 'photo-day'), byYear ? k : month(`${k}-01`))) - 1;
      return `<span class="rv-m" data-tip="${id}"><i style="height:${Math.max(n ? 6 : 1, (100 * n) / maxM)}%"></i><em>${byYear ? k.slice(2) : MONTHS[Number(k.slice(5)) - 1][0]}</em></span>`;
    }).join('')}</div>` : '';
    // moments
    const busiest = [...days].sort((x, y) => y[1] - x[1])[0];
    const longest = trips.reduce((x, t) => (!x || t.days > x.days ? t : x), null);
    const farthest = trips.reduce((x, t) => (!x || (tripFar.get(t.id)?.km || 0) > (tripFar.get(x.id)?.km || 0) ? t : x), null);
    const sorted = [...days.keys()].sort();
    let quiet = null;
    for (let k = 1; k < sorted.length; k++) {
      const gap = Math.round((ms(sorted[k]) - ms(sorted[k - 1])) / DAY) - 1;
      if (gap >= 14 && (!quiet || gap > quiet.gap)) quiet = { gap, from: sorted[k - 1], to: sorted[k] };
    }
    const moments = [
      busiest && { label: 'Busiest photo day', value: plural(busiest[1], 'photo'), detail: dayStr(busiest[0]), act: `day:${busiest[0]}` },
      longest && { label: 'Longest trip', value: plural(longest.days, 'day'), detail: `${esc(tripShort(longest))} · ${month(longest.start)}`, trip: longest.id },
      farthest && (tripFar.get(farthest.id)?.km || 0) >= 50 && { label: 'Farthest from home', value: `${num(Math.round(tripFar.get(farthest.id).km))} km`, detail: `${esc(pname(tripFar.get(farthest.id).id))} · ${month(farthest.start)}`, trip: farthest.id },
      quiet && { label: 'Quietest stretch', value: plural(quiet.gap, 'day'), detail: `without photos, after ${dayStr(quiet.from)}` },
    ].filter(Boolean);
    const momentHtml = moments.length ? `<div class="st-records">${moments.map((r) => {
      const attr = r.act ? ` data-act="${r.act}"` : r.trip != null ? ` data-rv-trip="${r.trip}"` : '';
      const tagName = attr ? 'button type="button"' : 'div';
      return `<${tagName} class="st-rec${attr ? ' link' : ''}"${attr}><span class="st-rec-label">${r.label}</span><span class="st-rec-value">${r.value}</span><span class="st-rec-detail">${r.detail}</span></${attr ? 'button' : 'div'}>`;
    }).join('')}</div>` : '';
    // firsts
    const firsts = [
      newLands.length && `First time in ${newLands.slice(0, 8).map((x) => `<button type="button" class="rv-link" data-rv="add:${esc(x.tag)}">${esc(x.label)}</button>`).join(', ')}`,
      newPlaces.length && `First photos in ${newPlaces.slice(0, 8).map((x) => `<button type="button" class="rv-link" data-rv="add:${esc(x.tag)}">${esc(x.label)}</button>`).join(', ')}${newPlaces.length > 8 ? ` and ${plural(newPlaces.length - 8, 'more place')}` : ''}`,
      newPeople.length && `First photos with ${newPeople.slice(0, 8).map((x) => `<button type="button" class="rv-link" data-rv="add:${esc(x.tag)}">${esc(x.label)}</button>`).join(', ')}${newPeople.length > 8 ? ` and ${plural(newPeople.length - 8, 'more person', 'more people')}` : ''}`,
    ].filter(Boolean);
    // photos, spread over the time
    const nPics = Math.min(12, ids.length);
    const picks = pics ? [...new Set(Array.from({ length: nPics }, (_, k) => ids[Math.floor(((k + 0.5) * ids.length) / nPics)]))] : [];
    const photoHtml = picks.length ? `<div class="rv-photos">${picks.map((i) => `<button type="button" class="rv-photo" data-photo="${i}"><img src="${photoUrl(i, 'thumb')}" alt="" loading="lazy"></button>`).join('')}</div>` : '';

    host.innerHTML = wrap(`<div class="st-hero">${LIFE_BACK}<div class="st-hero-num rv-title">${esc(title)}</div>`
      + `<p>${esc(span(a, b))} · ${duration(spanDays)} · ${num(ids.length)} photos on ${plural(days.size, 'day')}</p>${livedHtml}</div>`
      + (chapter ? reviewWords(chapter) : '')
      + tileHtml
      + `<h2 class="st-h rv-mem-h">Your memories <button type="button" class="hm-poster rv-rec" data-rec title="Write down what you remember about this: a few questions made from its photos help you start">✎ Record memories</button></h2>${reviewMemories(path)}`
      + sec('Photos', photoHtml)
      + sec(byYear ? 'Year by year' : 'Month by month', rhythm ? `${rhythm}<p class="rv-note">Days with photos${byYear ? ' per year' : ' per month'}</p>` : '')
      + sec(`Trips${trips.length > 12 ? ` (12 of ${trips.length})` : ''}`, tripCards && `<div class="rv-trips">${tripCards}</div>`)
      + `<div class="rv-cols">`
      + `<div>${sec('Where', at.size ? bars(ranked(at).slice(0, 8), 'var(--home)') : '')}</div>`
      + `<div>${sec('Who was there', who.size ? bars(ranked(who).slice(0, 8), 'var(--people)') : '')}</div>`
      + `</div>`
      + sec('Firsts', firsts.length ? `<ul class="rv-firsts">${firsts.map((f) => `<li>${f}</li>`).join('')}</ul>` : '')
      + sec('Moments', momentHtml)
      + sec('What you did', acts.size ? bars(ranked(acts).slice(0, 6), 'var(--activities)') : '')
      + `<div class="rv-open">See it <button type="button" class="rv-link" data-rv-view="map">in the graph</button> · <button type="button" class="rv-link" data-rv-view="timeline">in the timeline</button> · <button type="button" class="rv-link" data-rv-view="globe">on the globe</button>`
      + `${spanDays <= 92 ? ' · <button type="button" class="rv-link" data-rv-replay>▶ replay it on the globe, day by day</button>' : ''}</div>`);
    refocus();
    if (!STORY.loaded) later();
  }
  const statsHost = $('stats-view');
  statsHost.addEventListener('mouseover', (e) => {
    const c = e.target.closest('[data-ch]');  // a chapter in the strip and its card light up together
    statsHost.querySelectorAll('.hl').forEach((x) => { if (!c || x.dataset.ch !== c.dataset.ch) x.classList.remove('hl'); });
    if (c && c.closest('.hm-cards, .hm-strip')) statsHost.querySelectorAll(`.hm-cards [data-ch="${c.dataset.ch}"], .hm-strip [data-ch="${c.dataset.ch}"]`).forEach((x) => x.classList.add('hl'));
    const t = e.target.closest('[data-tip]');
    if (!t) return;
    tip.innerHTML = STATS.tips[Number(t.dataset.tip)] || '';
    tip.hidden = false;
    moveTipBox(e);
    t.classList.add('hover');
  });
  statsHost.addEventListener('mousemove', (e) => { if (!tip.hidden && e.target.closest('[data-tip]')) moveTipBox(e); });
  statsHost.addEventListener('input', (e) => {  // a chapter's name and words: saved a moment after you stop typing
    if (!e.target.dataset?.rvField) return;
    if (e.target.tagName === 'TEXTAREA') sizeText(e.target);
    const k = Number(e.target.dataset.ch);
    const key = `ch:${k}`;
    clearTimeout(STORY.timers.get(key));
    STORY.timers.set(key, setTimeout(() => wordsFlush(k), 700));
  });
  statsHost.addEventListener('focusout', (e) => {
    if (e.target.dataset?.rvField && STORY.timers.has(`ch:${e.target.dataset.ch}`)) wordsFlush(Number(e.target.dataset.ch));
  });
  statsHost.addEventListener('keydown', (e) => {
    const b = e.target.closest('[role="button"]');
    if (b && (e.key === 'Enter' || e.key === ' ')) { e.preventDefault(); b.click(); }
  });
  statsHost.addEventListener('error', (e) => {  // a card's photo without a preview: the next spare takes its place
    const img = e.target;
    if (img.tagName !== 'IMG') return;
    const box = img.closest('[data-alt]');
    const alt = box ? box.dataset.alt.split(',').filter(Boolean) : [];
    if (!alt.length) { img.style.visibility = 'hidden'; return; }
    box.dataset.alt = alt.slice(1).join(',');
    img.src = photoUrl(Number(alt[0]), 'thumb');
  }, true);
  statsHost.addEventListener('mouseout', (e) => {
    const t = e.target.closest('[data-tip]');
    if (t && !t.contains(e.relatedTarget)) { tip.hidden = true; t.classList.remove('hover'); }
  });
  statsHost.addEventListener('click', (e) => {
    const sw = e.target.closest('[data-table]');
    if (sw) {
      const id = sw.dataset.table;
      if (STATS.table.has(id)) STATS.table.delete(id); else STATS.table.add(id);
      renderReview();
      return;
    }
    // Review: a chapter or year card, your memories, a chapter's name and words, the book
    const rvw = e.target.closest('[data-review]');
    if (rvw) { tip.hidden = true; if (validTag(rvw.dataset.review)) { go({ view: 'review', path: [rvw.dataset.review] }); $('stats-view').scrollTop = 0; } return; }
    if (e.target.closest('[data-rec]')) { recordSelection(); return; }
    const no = e.target.closest('[data-note-open]');
    if (no) { NOTES.reveal = no.dataset.noteOpen; openPhotos(); return; }
    if (e.target.closest('[data-rv-mems]')) { setPane('notes', true); openPhotos(); return; }
    if (e.target.closest('[data-book]')) { printBook(); return; }
    const ai = e.target.closest('[data-rv-ai]');
    if (ai) { if (!ai.disabled) wordsAI(ai.dataset.rvAi, Number(ai.dataset.ch), ai); return; }
    const tp = e.target.closest('[data-title-pick]');
    if (tp) {
      const box = statsHost.querySelector(`[data-rv-field="title"][data-ch="${tp.dataset.ch}"]`);
      if (box) { box.value = tp.dataset.titlePick; box.dispatchEvent(new Event('input', { bubbles: true })); box.focus(); }
      return;
    }
    const t = e.target.closest('[data-tag]');  // a record or a bar of your life's review: its own review
    if (t) { tip.hidden = true; if (validTag(t.dataset.tag)) { go({ view: 'review', path: [t.dataset.tag] }); $('stats-view').scrollTop = 0; } return; }
    if (e.target.closest('[data-rv-life]')) { tip.hidden = true; go({ view: 'review', path: [] }); $('stats-view').scrollTop = 0; return; }
    const rv = e.target.closest('[data-rv]');  // the review: narrow it ("add:person:Anna") or review something else
    if (rv) {
      tip.hidden = true;
      const [how, ...rest] = rv.dataset.rv.split(':');
      const tag = rest.join(':');
      if (!validTag(tag)) return;
      const path = how === 'set' ? [tag] : state.path.includes(tag) ? state.path : tag.startsWith('city:') || tag.startsWith('country:')
        ? [...state.path.filter((x) => !(x.startsWith('city:') || x.startsWith('country:'))), tag] : [...state.path, tag];
      go({ view: 'review', path });
      $('stats-view').scrollTop = 0;
      return;
    }
    if (e.target.closest('[data-poster]')) { tip.hidden = true; openPoster(); return; }
    const rp = e.target.closest('[data-rv-path]');
    if (rp) { tip.hidden = true; const path = rp.dataset.rvPath.split('|').filter(validTag); if (path.length) { go({ view: 'review', path }); $('stats-view').scrollTop = 0; } return; }
    const rt = e.target.closest('[data-rv-trip]');
    if (rt) { const trip = tripById.get(Number(rt.dataset.rvTrip)); if (trip) photoData().then(() => showDrawer(tripSelection(trip, state.path)), () => {}); return; }
    if (e.target.closest('[data-rv-replay]')) { replayOnGlobe(state.path); return; }
    const rview = e.target.closest('[data-rv-view]');
    if (rview) { go({ view: rview.dataset.rvView }); return; }
    const ph = e.target.closest('[data-photo]');
    if (ph) { tip.hidden = true; photoData().then(() => openPhotoAt(Number(ph.dataset.photo)), () => {}); return; }
    const a = e.target.closest('[data-act]');
    if (a && a.dataset.act.startsWith('prefs:')) { openPrefs(a.dataset.act.slice(6)); return; }
    if (a && a.dataset.act.startsWith('day:')) {
      const d = a.dataset.act.slice(4);
      photoData().then(() => showDrawer(dayPhotos(d)), () => {});
    }
  });

  // ------------------------------------------------------------ poster: your chapters on one A3 page
  // A print layout of your life: the chapters strip with every trip as an arc, a card per chapter, records, countries
  // and people. It opens as a preview; Print saves it as a PDF (or prints it). Fixed light colours, so it prints well.
  const PC = { ink: '#222222', muted: '#6b6b6b', faint: '#a0a0a0', line: '#e4e4e4', home: '#5c5c5c', home2: '#8c8c8c', trips: '#f47230', people: '#00b894' };
  function posterStrip(W, H) {
    const t0 = ms(D.range[0]);
    const t1 = ms(D.range[1]) + DAY;
    const x = (t) => ((t - t0) / (t1 - t0)) * W;
    const bandY = H - 92;
    const bandH = 34;
    const maxKm = Math.max(1, ...D.trips.map((t) => tripFar.get(t.id)?.km || 0));
    const hOf = (km) => 10 + (bandY - 40) * (Math.log1p(km) / Math.log1p(maxKm));
    let g = '';
    // years
    for (let y = Number(D.range[0].slice(0, 4)); y <= Number(D.range[1].slice(0, 4)) + 1; y++) {
      const xx = x(Date.UTC(y, 0, 1));
      if (xx < -1 || xx > W + 1) continue;
      g += `<line x1="${xx.toFixed(1)}" x2="${xx.toFixed(1)}" y1="14" y2="${bandY + bandH + 8}" stroke="${PC.line}" stroke-width="1"/>`;
      if (xx < W - 30) g += `<text x="${(xx + 4).toFixed(1)}" y="10" font-size="12" fill="${PC.faint}">${y}</text>`;
    }
    // trips: an arc each, as high as it went far
    const arcs = D.trips.map((t) => {  // short trips get a wider foot, so they read as arcs, not spikes
      const km = tripFar.get(t.id)?.km || 0;
      const h = hOf(km);
      const a0 = x(ms(t.start));
      const b0 = x(ms(t.end) + DAY);
      const half = Math.max((b0 - a0) / 2, 3 + h * 0.18);
      const m = (a0 + b0) / 2;
      return { t, a: m - half, b: m + half, km, h };
    });
    arcs.forEach((r) => {
      g += `<path d="M${r.a.toFixed(1)} ${bandY} Q${((r.a + r.b) / 2).toFixed(1)} ${(bandY - 2 * r.h).toFixed(1)} ${r.b.toFixed(1)} ${bandY}" fill="none" stroke="${PC.trips}" stroke-width="1.4" stroke-opacity="0.8"/>`;
    });
    const placed = [];
    [...arcs].sort((p, q) => q.km - p.km).forEach((r) => {
      if (placed.length >= 9 || r.km < 50) return;
      const label = tripShort(r.t);
      const w = label.length * 6.6 + 6;
      const cx = (r.a + r.b) / 2;
      const top = bandY - r.h - 6;
      if (placed.some((p) => Math.abs(p.cx - cx) < (p.w + w) / 2 + 4 && Math.abs(p.top - top) < 16)) return;
      placed.push({ cx, w, top });
      const xx = Math.min(W - w / 2, Math.max(w / 2, cx));
      g += `<text x="${xx.toFixed(1)}" y="${top.toFixed(1)}" font-size="11.5" text-anchor="middle" fill="${PC.ink}">${esc(label)}</text>`;
    });
    // chapters: the band, numbered, names below
    const ch = chapters();
    const rows = [[], []];
    ch.forEach((p, k) => {
      const a = x(ms(p.start));
      const b = Math.max(a + 1, x(ms(p.end) + DAY));
      g += `<rect x="${a.toFixed(1)}" y="${bandY}" width="${(b - a - 1).toFixed(1)}" height="${bandH}" rx="3" fill="${k % 2 ? PC.home2 : PC.home}"/>`;
      if (b - a > 16) g += `<text x="${((a + b) / 2).toFixed(1)}" y="${bandY + bandH / 2 + 4.5}" font-size="13" font-weight="600" text-anchor="middle" fill="#ffffff">${k + 1}</text>`;
      const label = pname(p.placeId);
      const w = label.length * 6.8 + 8;
      const cx = Math.min(W - w / 2, Math.max(w / 2, (a + b) / 2));
      const row = rows.findIndex((rr) => !rr.some((q) => Math.abs(q.cx - cx) < (q.w + w) / 2 + 6));
      if (row < 0) return;
      rows[row].push({ cx, w });
      g += `<text x="${cx.toFixed(1)}" y="${bandY + bandH + 22 + row * 18}" font-size="12.5" text-anchor="middle" fill="${PC.ink}">${esc(label)}</text>`;
    });
    return `<svg class="poster-strip" viewBox="0 0 ${W} ${H}" width="${W}" height="${H}" xmlns="http://www.w3.org/2000/svg" font-family="inherit">${g}</svg>`;
  }
  function posterHtml() {
    const S = statsData();
    const ch = chapters();
    const y0 = D.range[0].slice(0, 4);
    const y1 = D.range[1].slice(0, 4);
    const W = 1466;  // 420 mm minus the margins, at 96 dpi
    const dayTrips = D.trips.filter((t) => t.days === 1).length;
    const nums = [
      [`${(S.total / 365.25).toFixed(1).replace(/\.0$/, '')}`, 'years'],
      [num(homeIds.length), 'places lived'],
      [num(D.trips.length - dayTrips), 'trips'],
      [num(D.countries.length), D.countries.length === 1 ? 'country' : 'countries'],
      [num(S.people.length), 'people'],
      [num(S.photos), 'photos'],
    ];
    const cols = ch.length > 12 ? 8 : 6;
    const homeLand = (p) => placeById.get(p.placeId)?.country;
    const cards = ch.map((p, k) => {
      const lands = [...new Set(p.tripIds.flatMap((id) => tripById.get(id)?.countries || []))].filter((c) => c !== homeLand(p));
      const who = (p.people || []).filter(([n]) => n !== ME).slice(0, 3).map((x) => x[0]);
      return `<div class="pc-card"><div class="pc-name"><b>${k + 1}</b>${esc(pname(p.placeId))}</div>`
        + `<div class="pc-when">${esc(span(p.start, p.end))} · ${duration(p.days)}</div>`
        + `${who.length ? `<div>with ${esc(who.join(', '))}</div>` : ''}`
        + `<div class="pc-faint">${plural(p.tripIds.length, 'trip')}${lands.length ? ` · ${esc(lands.slice(0, 4).join(', '))}${lands.length > 4 ? ` +${lands.length - 4}` : ''}` : ''}</div></div>`;
    }).join('');
    const rec = [];
    if (S.longest) rec.push(['Longest trip', duration(S.longest.days), `${S.longest.name} · ${month(S.longest.start)}`]);
    if (S.farthest) { const f = tripFar.get(S.farthest.id); rec.push(['Farthest from home', `${num(Math.round(f.km))} km`, `${pname(f.id)} · ${month(S.farthest.start)}`]); }
    if (S.stay) rec.push(['Longest at one home', duration(S.stay.days), pname(S.stay.placeId)]);
    if (S.visitId != null) rec.push(['Most visited', pname(S.visitId), plural(S.visitN, 'trip')]);
    if (S.awayYear && S.awayYear.away) rec.push(['Most time away', String(S.awayYear.year), plural(S.awayYear.away, 'day')]);
    if (S.km) rec.push(['Distance on trips', `${num(Math.round(S.km / 1000) * 1000)}+ km`, `${(S.km / 40075).toFixed(1)}× around the Earth`]);
    const bars = (items, color) => {
      const max = Math.max(1, ...items.map((x) => x[1]));
      return items.map(([l, v]) => `<div class="pc-bar"><span>${esc(l)}</span><i style="width:${Math.max(1, (100 * v) / max)}%;background:${color}"></i><em>${num(v)}</em></div>`).join('');
    };
    const cont = continentData();
    return `<header class="pc-head"><div><div class="pc-kicker">Life Atlas${ME ? ` · ${esc(ME)}` : ''}</div><h1>${y0 === y1 ? y0 : `${y0} – ${y1}`}</h1></div>`
      + `<div class="pc-nums">${nums.map(([v, l]) => `<div><b>${v}</b><span>${l}</span></div>`).join('')}</div></header>`
      + `<div class="pc-legend"><span><i class="pc-k-home"></i>Where you lived, chapter by chapter</span><span><i class="pc-k-trip"></i>A trip, as high as it went far</span></div>`
      + posterStrip(W, 330)
      + `<div class="pc-cards" style="grid-template-columns:repeat(${cols}, minmax(0, 1fr))">${cards}</div>`
      + `<div class="pc-bottom"><section><h2>Records</h2>${rec.map(([l, v, d]) => `<div class="pc-rec"><span>${esc(l)}</span><b>${esc(v)}</b><em>${esc(d)}</em></div>`).join('')}</section>`
      + `<section><h2>Countries <small>days with photos</small></h2>${bars(D.countries.slice(0, 9).map(([c, n]) => [c, Number(n)]), PC.home)}`
      + `${cont ? `<p class="pc-faint">${cont.filter((r) => r.value).map((r) => `${r.label} ${r.value}/${r.total}`).join(' · ')}</p>` : ''}</section>`
      + `<section><h2>People <small>days together</small></h2>${bars(S.people.slice(0, 9).map((p) => [p.name, p.days]), PC.people)}</section></div>`
      + `<footer class="pc-foot">Made with Life Atlas from ${num(S.photos)} photos · ${esc(span(D.range[0], D.range[1]))}</footer>`;
  }
  function openPoster() {
    let wrap = $('poster-wrap');
    if (!wrap) {
      wrap = document.createElement('div');
      wrap.id = 'poster-wrap';
      wrap.className = 'poster-wrap';
      wrap.innerHTML = '<div class="poster-bar"><span>Poster · A3 landscape</span><button type="button" id="poster-print" class="primary">Print or save as PDF</button><button type="button" id="poster-close">Close</button></div><div class="poster-stage"><div id="poster" class="poster"></div></div>';
      document.body.append(wrap);
      $('poster-print').addEventListener('click', () => window.print());
      $('poster-close').addEventListener('click', closePoster);
      wrap.addEventListener('click', (e) => { if (e.target === wrap || e.target.classList.contains('poster-stage')) closePoster(); });
    }
    $('poster').innerHTML = posterHtml();
    wrap.hidden = false;
    document.body.classList.add('poster-on');
    fitPoster();
    $('poster-print').focus();
  }
  function fitPoster() {
    const p = $('poster');
    if (!p || $('poster-wrap').hidden) return;
    const k = Math.min(1, (innerWidth - 48) / p.offsetWidth, (innerHeight - 84) / p.offsetHeight);
    p.style.transform = `scale(${k})`;
    p.parentNode.style.height = `${Math.ceil(p.offsetHeight * k)}px`;
    p.parentNode.style.width = `${Math.ceil(p.offsetWidth * k)}px`;
  }
  function closePoster() {
    const wrap = $('poster-wrap');
    if (!wrap) return;
    wrap.hidden = true;
    document.body.classList.remove('poster-on');
  }
  addEventListener('resize', fitPoster);
  addEventListener('keydown', (e) => { if (e.key === 'Escape' && document.body.classList.contains('poster-on')) { e.stopImmediatePropagation(); closePoster(); } }, true);

  // ------------------------------------------------------------ home: the chat, then your life in chapters
  // The start page. First the chat (see "chat: ask Claude, see it in the graph"), with five things to ask made from
  // your data; what Claude shows opens in the graph. Scroll down for your chapters: a strip of the places you lived,
  // in order and to scale (trips are the ticks above it), then one card per stay: a few of its photos, when and how
  // long, who was in the photos, how many trips and memories, then a card per year. Review shows the same cards. Below:
  // photos from this day in other years, and the memories you wrote last. A chapter or a year opens its review; a
  // photo opens large; a memory opens among the photos of its dots.
  const HOME = { memo: null, token: 0, tips: [] };
  const fmtDM = new Intl.DateTimeFormat('en', { day: 'numeric', month: 'short', timeZone: 'UTC' });
  const chapterTag = (p) => (staysOf.get(p.placeId).length > 1 ? `stay:${p.id}` : `home:${p.placeId}`);
  const chapters = () => [...D.periods].sort((a, b) => (a.start < b.start ? -1 : a.start > b.start ? 1 : 0));
  /** A photo to show for a day: one with people on it if there is one (more likely a moment than a view), else any. */
  function dayPick(list) {
    const ok = list.filter((i) => !hiddenNow.has(i));
    const people = ok.filter((i) => PH.photos[i][2].length);
    const pool = people.length ? people : ok;
    return pool.length ? pool[pool.length >> 1] : null;
  }
  /** Photos for a chapter, from its busiest photo days, a month apart where it can: three to show, then spares
      (a photo moved or deleted since the build has no preview). */
  function covers(ids) {
    const byDay = new Map();
    ids.forEach((i) => { const d = PH.photos[i][0]; if (!byDay.has(d)) byDay.set(d, []); byDay.get(d).push(i); });
    const days = [...byDay].sort((a, b) => b[1].length - a[1].length);
    const out = [];
    const near = (d, gap) => out.some((x) => Math.abs(ms(x.d) - ms(d)) < gap);
    for (const gap of [30 * DAY, 1]) {  // a month apart, then any other day
      for (const [d, list] of days) {
        if (out.length >= 6) break;
        if (near(d, gap)) continue;
        const i = dayPick(list);
        if (i != null) out.push({ d, i });
      }
    }
    return out.map((x) => x.i);
  }
  function homeData() {
    const key = `${PH.faceVersion}|${hiddenNow.size}|${localDay()}`;
    if (HOME.memo && HOME.memo.key === key) return HOME.memo;
    const per = new Map(D.periods.map((p) => [p.id, { ids: [], people: new Map() }]));
    PH.tags.forEach((t, i) => {
      if (hiddenNow.has(i)) return;
      const st = t.find((x) => x.startsWith('stay:'));
      const c = st && per.get(Number(st.slice(5)));
      if (!c) return;
      c.ids.push(i);
      t.forEach((x) => { if (x.startsWith('person:') && x !== meTag) c.people.set(x.slice(7), (c.people.get(x.slice(7)) || 0) + 1); });
    });
    const years = new Map();
    PH.photos.forEach((r, i) => {
      if (hiddenNow.has(i)) return;
      const y = r[0].slice(0, 4);
      if (!years.has(y)) years.set(y, { ids: [], people: new Map(), days: new Set() });
      const c = years.get(y);
      c.ids.push(i);
      c.days.add(r[0]);
      PH.tags[i].forEach((x) => { if (x.startsWith('person:') && x !== meTag) c.people.set(x.slice(7), (c.people.get(x.slice(7)) || 0) + 1); });
    });
    [...per.values(), ...years.values()].forEach((c) => {
      c.top = [...c.people].sort((a, b) => b[1] - a[1]).slice(0, 3).map((x) => x[0]);
      c.covers = covers(c.ids);
    });
    // this day in other years; if no photo is from this very day, this week
    const now = localDay();
    const year = now.slice(0, 4);
    const otd = (mds) => {
      const byYear = new Map();
      PH.photos.forEach((r, i) => {
        if (r[0].slice(0, 4) >= year || !mds.has(r[0].slice(5))) return;
        const y = r[0].slice(0, 4);
        if (!byYear.has(y)) byYear.set(y, []);
        byYear.get(y).push(i);
      });
      return [...byYear].sort((a, b) => (a[0] < b[0] ? 1 : -1)).slice(0, 8)
        .map(([y, list]) => ({ y, i: dayPick(list), alt: list.filter((i) => !hiddenNow.has(i)).slice(0, 4) })).filter((x) => x.i != null);
    };
    let week = false;
    let today = otd(new Set([now.slice(5)]));
    if (!today.length) {
      week = true;
      const mds = new Set();
      for (let d = -3; d <= 3; d++) mds.add(new Date(ms(now) + d * DAY).toISOString().slice(5, 10));
      today = otd(mds);
    }
    HOME.memo = { key, per, years, today, week };
    return HOME.memo;
  }
  function renderHome() {
    const host = $('home-view');
    const bar = $('hud-right').querySelector('.toolbar').getBoundingClientRect();  // at the bottom in a narrow window
    const hudBottom = Math.max(document.querySelector('.hud-left').getBoundingClientRect().bottom, bar.top < innerHeight / 2 ? bar.bottom : 0);
    host.style.top = `${Math.round(hudBottom + 6)}px`;
    host.style.setProperty('--home-top', host.style.top);
    HOME.tips = [];
    const ch = chapters();
    const data = PH ? homeData() : null;
    const pics = PH ? (serverOk ? 'yes' : serverOk === false ? 'no' : 'wait') : 'wait';
    if (!$('hm-prompts').childElementCount) homePromptsRender();
    if (!STORY.loaded) loadStory().then(() => { if (state.view === 'home') renderHome(); });  // chapter names
    $('hm-chapters').innerHTML = homePins() + lifeOverview(homeTip, data, pics) + homeBottom(data, pics);
    fitStrip(host);
    if (!PH || serverOk == null) {  // the photo index (and whether serve.py makes previews) come in a moment later
      const token = ++HOME.token;
      Promise.all([photoData(), checkServer()]).then(() => { if (token === HOME.token && state.view === 'home') renderHome(); }, () => {});
    }
  }
  const homeTip = (html) => HOME.tips.push(html) - 1;
  /** Your chapters (a strip of the places you lived, then a card for each) and your years: the same on Home and in
      Review. A card opens its review: the story of that chapter or year, with your memories. */
  function lifeOverview(tipFn, data, pics) {
    const ch = chapters();
    return `<h2 class="st-h hm-chapters-h">Your chapters <button type="button" class="hm-poster" data-poster title="Your chapters, trips and numbers on one A3 page, to print or save as a PDF">Poster</button></h2>${homeStrip(ch, tipFn)}`
      + `<div class="hm-cards">${ch.map((p, k) => homeCard(p, k, ch.length, data, pics)).join('')}</div>${homeYears(data, pics)}`;
  }
  /** What you pinned from the chat: one card each, to open again, with the question and the answer. */
  function homePins() {
    const list = pins();
    if (!list.length) return '';
    return `<h2 class="st-h">Pinned</h2><div class="hm-pins">${list.map((it, k) => `<div class="hm-pin"><button type="button" class="hm-pin-open" data-pin-open="${k}">`
      + `<b>${esc(it.answer || showLabel(it).replace(/ (in the|on the|in) \w+$/, ''))}</b>`
      + `<span>${esc(it.ask ? `“${it.ask}”` : `Showing ${showLabel(it)}`)}</span></button>`
      + `<button type="button" class="hm-pin-x" data-pin-x="${k}" title="Unpin" aria-label="Unpin">×</button></div>`).join('')}</div>`;
  }
  function homeStrip(ch, tipFn) {
    const t0 = ms(D.range[0]);
    const W = ms(D.range[1]) + DAY - t0;
    const pct = (t) => `${((100 * (t - t0)) / W).toFixed(3)}%`;
    const segs = ch.map((p, k) => {
      const a = ms(p.start);
      const w = ((100 * (ms(p.end) + DAY - a)) / W).toFixed(3);
      return `<button type="button" class="hm-seg" data-review="${chapterTag(p)}" data-ch="${k}" data-tip="${tipFn(periodTip(p, 'click for the story of this chapter'))}"`
        + ` style="left:${pct(a)};width:${w}%" aria-label="${k + 1}: ${esc(pname(p.placeId))}, ${span(p.start, p.end)}"><span>${k + 1}</span><em>${esc(pname(p.placeId))}</em></button>`;
    }).join('');
    const trips = D.trips.filter((t) => t.days > 1).map((t) => `<i style="left:${pct(ms(t.start))}"></i>`).join('');
    const y0 = Number(D.range[0].slice(0, 4));
    const y1 = Number(D.range[1].slice(0, 4));
    const step = y1 - y0 > 30 ? 10 : y1 - y0 > 12 ? 5 : y1 - y0 > 5 ? 2 : 1;
    let years = '';
    for (let y = Math.ceil(y0 / step) * step; y <= y1; y += step) {
      const t = Date.UTC(y, 0, 1);
      const f = (t - t0) / W;
      if (t >= t0) years += `<span class="${f < 0.03 ? 'at-l' : f > 0.97 ? 'at-r' : ''}" style="left:${pct(t)}">${y}</span>`;
    }
    return `<div class="hm-strip" aria-label="The places you lived, in order"><div class="hm-trips" data-tip="${tipFn(`<b>${plural(D.trips.filter((t) => t.days > 1).length, 'trip')}</b>${muted('Each tick is a trip of more than a day')}`)}">${trips}</div>`
      + `<div class="hm-bar">${segs}</div><div class="hm-years">${years}</div></div>`;
  }
  /** Names in the strip where they fit; the narrow stays keep their number. */
  function fitStrip(host) {
    host.querySelectorAll('.hm-seg').forEach((s) => {
      s.classList.remove('short', 'tiny');
      if (s.scrollWidth > s.clientWidth) s.classList.add('short');
      if (s.scrollWidth > s.clientWidth || s.clientWidth < 14) s.classList.add('tiny');
    });
  }
  function homeCard(p, k, n, data, pics) {
    const c = data && data.per.get(p.id);
    const notes = notesOn() ? (NOTES.byTag.get(`stay:${p.id}`) || []).length : 0;
    const name = chapterName(p);
    const now = k === n - 1 && p.end >= D.range[1];
    let ph = '';
    if (pics === 'wait') ph = '<div class="hm-pics wait"></div>';
    else if (pics === 'yes' && c && c.covers.length) {
      const show = c.covers.slice(0, 3);
      ph = `<div class="hm-pics n${show.length}" data-alt="${c.covers.slice(3).join(',')}">${show.map((i) => `<img src="${photoUrl(i, 'thumb')}" alt="" loading="lazy" decoding="async">`).join('')}</div>`;
    }
    const bits = [];
    if (c) bits.push(plural(c.ids.length, 'photo'));
    if (p.tripIds.length) bits.push(plural(p.tripIds.length, 'trip'));
    if (notes) bits.push(plural(notes, 'memory', 'memories'));
    return `<div class="hm-card" role="button" tabindex="0" data-review="${chapterTag(p)}" data-ch="${k}" aria-label="Chapter ${k + 1}: ${esc(pfull(p.placeId))}, ${span(p.start, p.end)}. Its story, with your memories">`
      + `${ph}<span class="hm-name"><span class="hm-num">${k + 1}</span><span class="hm-place">${esc(pname(p.placeId))}</span>${now ? '<span class="hm-now">now</span>' : ''}</span>`
      + `${name ? `<span class="hm-title">${esc(name)}</span>` : ''}`
      + `<span class="hm-when">${span(p.start, p.end)} · ${duration(p.days)}</span>`
      + `${c && c.top.length ? `<span class="hm-who">with ${esc(c.top.join(', '))}</span>` : ''}`
      + `${bits.length ? `<span class="hm-count">${bits.join(' · ')}</span>` : ''}</div>`;
  }
  /** A card per year with photos, like the chapters' (smaller), each opening that year's review. */
  function homeYears(data, pics) {
    const years = new Map();
    D.days.forEach((d) => years.set(d.d.slice(0, 4), (years.get(d.d.slice(0, 4)) || 0) + 1));
    if (years.size < 2) return '';
    const now = D.range[1].slice(0, 4);
    return `<h2 class="st-h">Your years</h2><div class="hm-cards yrs">${[...years].map(([y, n]) => {
      const c = data && data.years.get(y);
      let ph = '';
      if (pics === 'wait') ph = '<div class="hm-pics wait"></div>';
      else if (pics === 'yes' && c && c.covers.length) {
        const show = c.covers.slice(0, 3);
        ph = `<div class="hm-pics n${show.length}" data-alt="${c.covers.slice(3).join(',')}">${show.map((i) => `<img src="${photoUrl(i, 'thumb')}" alt="" loading="lazy" decoding="async">`).join('')}</div>`;
      }
      const trips = D.trips.filter((t) => t.days > 1 && t.start.startsWith(y)).length;
      const mem = notesOn() ? (NOTES.byTag.get(`year:${y}`) || []).length : 0;
      const bits = [c ? plural(c.ids.length, 'photo') : '', trips ? plural(trips, 'trip') : '', mem ? plural(mem, 'memory', 'memories') : ''].filter(Boolean);
      return `<div class="hm-card" role="button" tabindex="0" data-review="year:${y}" aria-label="${y}: its story, with your memories">${ph}`
        + `<span class="hm-name"><span class="hm-place">${y}</span>${y === now ? '<span class="hm-now">now</span>' : ''}</span>`
        + `<span class="hm-when">${plural(n, 'day')} with photos</span>`
        + `${c && c.top.length ? `<span class="hm-who">with ${esc(c.top.join(', '))}</span>` : ''}`
        + `${bits.length ? `<span class="hm-count">${bits.join(' · ')}</span>` : ''}</div>`;
    }).join('')}</div>`;
  }
  function homeBottom(data, pics) {
    let left = '';
    if (data && pics === 'yes' && data.today.length) {
      const label = data.week ? 'This week in other years' : `On this day · ${fmtDM.format(ms(localDay()))}`;
      left = `<section class="hm-otd"><h2 class="st-h">${label}</h2><div class="hm-otd-row">${data.today.map((x) => {
        const r = PH.photos[x.i];
        const where = PH.places[r[1]];
        return `<button type="button" class="hm-otd-photo" data-photo="${x.i}" data-alt="${x.alt.filter((i) => i !== x.i).join(',')}" data-tip="${homeTip(`<b>${dayStr(r[0])}</b>${where ? ` · ${esc(where)}` : ''}${muted('Click to see it large, with the photos of that day')}`)}">`
          + `<img src="${photoUrl(x.i, 'thumb')}" alt="Photo from ${dayStr(r[0])}" loading="lazy" decoding="async"><span>${x.y}${where ? ` · ${esc(where)}` : ''}</span></button>`;
      }).join('')}</div></section>`;
    }
    let right = '';
    if (notesOn()) {
      const list = [...NOTES.list].sort((a, b) => ((b.updated || '~') > (a.updated || '~') ? 1 : -1)).slice(0, 4);
      right = `<section class="hm-notes"><h2 class="st-h">Latest memories</h2>${list.length ? list.map((n) => {
        const tags = NOTES.tagsOf.get(n.id) || [];
        return `<div class="hm-note" role="button" tabindex="0" data-note="${n.id}" title="Show it among the photos of its dots"><b>${SHEET_SVG}${esc(noteTitle(n.id))}</b>`
          + `<span>${dayStr(NOTES.dateOf.get(n.id))}${tags.length ? ` · ${esc(tags.map(labelOf).join(', '))}` : ''}</span></div>`;
      }).join('') : '<p class="hm-empty">No memories yet. Select a place, a trip or a person (in the graph, the timeline or the globe) and click <b>Record memories</b>.</p>'}</section>`;
    }
    return left || right ? `<div class="hm-bottom">${left || '<div></div>'}${right}</div>` : '';
  }
  const homeHost = $('home-view');
  $('hm-down').addEventListener('click', () => {
    homeHost.scrollTo({ top: $('hm-chapters').offsetTop - 8, behavior: matchMedia('(prefers-reduced-motion: reduce)').matches ? 'auto' : 'smooth' });
  });
  homeHost.addEventListener('click', (e) => {
    const po = e.target.closest('[data-pin-open]');
    if (po) { const it = pins()[Number(po.dataset.pinOpen)]; if (it) showFromChat(it); return; }
    const px = e.target.closest('[data-pin-x]');
    if (px) { const it = pins()[Number(px.dataset.pinX)]; if (it) { togglePin(it); renderHome(); renderChat(); } return; }
    if (e.target.closest('[data-poster]')) { tip.hidden = true; openPoster(); return; }
    const rv = e.target.closest('[data-review]');
    if (rv) { tip.hidden = true; if (validTag(rv.dataset.review)) { go({ view: 'review', path: [rv.dataset.review] }); $('stats-view').scrollTop = 0; } return; }
    const ph = e.target.closest('[data-photo]');
    if (ph) { tip.hidden = true; photoData().then(() => openPhotoAt(Number(ph.dataset.photo)), () => {}); return; }
    const n = e.target.closest('[data-note]');
    if (n) { tip.hidden = true; openNote(n.dataset.note); return; }
    const t = e.target.closest('[data-tag]');
    if (t) { tip.hidden = true; go({ view: 'map', path: [t.dataset.tag] }, true); }
  });
  // a photo without a preview (moved or deleted since the build): the next spare takes its place
  homeHost.addEventListener('error', (e) => {
    const img = e.target;
    if (img.tagName !== 'IMG') return;
    const box = img.closest('[data-alt]');
    const alt = box ? box.dataset.alt.split(',').filter(Boolean) : [];
    if (!alt.length) { img.style.visibility = 'hidden'; return; }
    const i = Number(alt.shift());
    box.dataset.alt = alt.join(',');
    if (box.dataset.photo) box.dataset.photo = i;
    img.src = photoUrl(i, 'thumb');
  }, true);
  homeHost.addEventListener('keydown', (e) => {
    const b = e.target.closest('[role="button"]');
    if (b && (e.key === 'Enter' || e.key === ' ')) { e.preventDefault(); b.click(); }
  });
  homeHost.addEventListener('mouseover', (e) => {
    const c = e.target.closest('[data-ch]');
    homeHost.querySelectorAll('.hl').forEach((x) => { if (!c || x.dataset.ch !== c.dataset.ch) x.classList.remove('hl'); });
    if (c) homeHost.querySelectorAll(`[data-ch="${c.dataset.ch}"]`).forEach((x) => x.classList.add('hl'));
    const t = e.target.closest('[data-tip]');
    if (!t) { tip.hidden = true; return; }
    tip.innerHTML = HOME.tips[Number(t.dataset.tip)] || '';
    tip.hidden = false;
    moveTipBox(e);
  });
  homeHost.addEventListener('mousemove', (e) => { if (!tip.hidden && e.target.closest('[data-tip]')) moveTipBox(e); });
  homeHost.addEventListener('mouseleave', () => { tip.hidden = true; homeHost.querySelectorAll('.hl').forEach((x) => x.classList.remove('hl')); });

  // ------------------------------------------------------------ notes: written next to the photos
  // A note is a title, your text, a date, and the dots it's linked to. "New note" in the photo panel writes one linked
  // to the selection (Berlin › Mama), dated on the day you're looking at; its date and dots can be changed later. The
  // photo panel shows the notes among the photos, by date (or only photos, or only notes). Like a photo, a note goes
  // with its dots and with what its date says: the year, where you lived then and the trip you were on. So a dot
  // gathers all the notes that go with it: it gets a small sheet of paper, and its tooltip lists them. serve.py keeps
  // the notes in notes.json. A rebuild renumbers places and stays and can rename a trip, so each linked dot keeps what
  // finds it again (ref): a place's position, a stay's or a trip's dates, a name. Notes stay on this computer: builds
  // don't read them, and the chat doesn't see them.
  const NOTES = {
    list: [], byId: new Map(), tagsOf: new Map(), lostOf: new Map(), hasOf: new Map(), dateOf: new Map(), byTag: new Map(),
    loaded: false, down: false, sel: null, selKey: '', shown: [], keep: new Set(), pane: store.get('note-pane', 'all'), reveal: null,
    dirty: new Set(), queue: new Map(), busy: false, timer: 0, failed: '', confirm: null, stateTimer: 0, dots: null, dotsReady: 0,
  };
  if (!['all', 'photos', 'notes'].includes(NOTES.pane)) NOTES.pane = 'all';
  const SHEET_SVG = '<svg viewBox="0 0 12 14" aria-hidden="true"><path d="M2 1.2h5.4L10 3.8v9H2z"></path></svg>';
  const noteId = () => Math.random().toString(36).slice(2, 8) + Date.now().toString(36);
  const clip = (s, n) => (s.length > n ? `${s.slice(0, n).trimEnd()}…` : s);
  const localDay = () => { const d = new Date(); return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`; };
  const cmp = (a, b) => (a < b ? -1 : a > b ? 1 : 0);
  /** Oldest first, like the photos; on the same day, in the order they were written. */
  const byDate = (a, b) => cmp(NOTES.dateOf.get(a.id) || '', NOTES.dateOf.get(b.id) || '') || cmp(a.created || '~', b.created || '~');
  const newestFirst = (a, b) => byDate(b, a);
  /** A note's name: its title, or until you give it one its first line, or its dots. */
  function noteTitle(id) {
    const n = NOTES.byId.get(id);
    if (!n) return 'Note';
    return n.title.trim() || autoTitle(n);
  }
  const autoTitle = (n) => clip(n.text.trim().split('\n')[0].trim() || (NOTES.tagsOf.get(n.id) || []).map(labelOf).join(' · ')
    || n.dots.map((d) => d.label).join(' · ') || 'Untitled note', 60);
  /** Under a dot's tooltip: the notes that go with it. */
  function noteTip(tag) {
    const list = NOTES.byTag.get(tag);
    if (!list || !list.length) return '';
    return `<div class="tip-note">${list.slice(0, 3).map((n) => `<b>${SHEET_SVG}${esc(noteTitle(n.id))}</b> <span class="muted">${dayStr(NOTES.dateOf.get(n.id))}</span>`
      + (n.title.trim() && n.text.trim() ? `<br>${esc(clip(n.text.trim(), 160))}` : '')).join('<br>')}${list.length > 3 ? muted(`+${list.length - 3} more ${list.length - 3 === 1 ? 'memory' : 'memories'}`) : ''}</div>`;
  }

  // finding a note's dots again after a rebuild
  /** A place by id, with its position: places lived and visited are in data.js, the others in photos.js. */
  function placeAt(id) {
    const p = placeById.get(id);
    if (p) return p;
    const c = (PH || window.LIFE_ATLAS_PHOTOS)?.coords?.[id];
    return c ? { id, name: cname(id), lat: c[0], lon: c[1] } : null;
  }
  function noteRef(tag) {
    const [p, v] = splitTag(tag);
    const place = (id) => { const q = placeAt(id); return q ? { name: q.name, cc: q.cc, lat: q.lat, lon: q.lon } : { name: cname(id) }; };
    if (p === 'home' || p === 'city') return place(Number(v));
    if (p === 'stay') { const s = periodById.get(Number(v)); return s ? { ...place(s.placeId), start: s.start, end: s.end } : {}; }
    if (p === 'trip') return { name: v, spans: (tripsByName.get(v) || []).map((t) => [t.start, t.end]) };
    return { name: v };
  }
  const dotFor = (tag) => ({ tag, kind: kindOf(tag), label: labelOf(tag), ref: noteRef(tag) });
  /** The same place after a rebuild: the nearest one within 30 km, the same name counting as 5 km closer. */
  function samePlace(ref, ids) {
    if (typeof ref.lat !== 'number' || typeof ref.lon !== 'number') return null;
    let best = null;
    let bestKm = 30;
    ids.forEach((id) => {
      const q = placeAt(id);
      if (!q) return;
      const km = kmBetween(ref, q) - (q.name === ref.name ? 5 : 0);
      if (km < bestKm) { bestKm = km; best = id; }
    });
    return best;
  }
  const daysShared = (a0, a1, b0, b1) => Math.max(0, (Math.min(ms(a1), ms(b1)) - Math.max(ms(a0), ms(b0))) / DAY + 1);
  /** Which dot a linked dot is now, or null if that place, trip or person is gone. */
  function dotTag(d) {
    const r = d.ref || {};
    const [p, v] = splitTag(d.tag || '');
    if (p === 'home' || p === 'stay') {
      const id = samePlace(r, homeIds);
      if (id == null) return null;
      if (p === 'home') return `home:${id}`;
      if (!r.start) return null;
      let best = null;
      let most = 0;
      staysOf.get(id).forEach((s) => { const n = daysShared(s.start, s.end, r.start, r.end || r.start); if (n > most) { most = n; best = s; } });
      if (!best) return null;
      return staysOf.get(id).length > 1 ? `stay:${best.id}` : `home:${id}`;
    }
    if (p === 'city') {
      const ids = new Set(placeById.keys());
      Object.keys((PH || window.LIFE_ATLAS_PHOTOS)?.coords || {}).forEach((k) => ids.add(Number(k)));
      const id = samePlace(r, ids);
      return id == null ? null : `city:${id}`;
    }
    if (p === 'trip') {
      if (tripsByName.has(v)) return d.tag;
      let best = null;  // renamed by a rebuild: the trip that shares the most days with it
      let most = 0;
      (r.spans || []).forEach(([a, b]) => D.trips.forEach((t) => { const n = daysShared(t.start, t.end, a, b); if (n > most) { most = n; best = t; } }));
      return best ? `trip:${best.name}` : null;
    }
    const P = PH || window.LIFE_ATLAS_PHOTOS;
    if (p === 'person') return D.people.some((x) => x.name === v) || P?.people?.includes(v) ? d.tag : null;
    if (p === 'act') return D.activities.some((a) => a[0] === v) || P?.activities?.includes(v) ? d.tag : null;
    if (p === 'country') return D.countries.some((c) => c[0] === v) || D.places.some((q) => q.country === v) ? d.tag : null;
    if (p === 'year') return /^\d{4}$/.test(v) && v >= D.range[0].slice(0, 4) && v <= D.range[1].slice(0, 4) ? d.tag : null;
    return null;
  }
  /** A note from before notes had dates: the start of its stay or trip, else the day it was written. */
  function undatedDay(n, tags) {
    for (const t of tags) {
      const [p, v] = splitTag(t);
      if (p === 'stay' && periodById.has(Number(v))) return periodById.get(Number(v)).start;
      if (p === 'trip' && tripsByName.has(v)) return tripsByName.get(v)[0].start;
    }
    return (n.created || '').slice(0, 10) || localDay();
  }
  /** What a note goes with, like a photo: its dots, and what its date says (the year, where you lived then, the trip). */
  function noteHas(tags, date) {
    const has = new Set(tags);
    tags.forEach((t) => { const h = homeOfTag(t); if (h != null) has.add(`home:${h}`); });
    if (date) {
      has.add(`year:${date.slice(0, 4)}`);
      const per = D.periods.find((p) => p.start <= date && p.end >= date);
      if (per) has.add(`home:${per.placeId}`).add(`stay:${per.id}`);
      const trip = D.trips.find((t) => t.start <= date && t.end >= date);
      if (trip) has.add(`trip:${trip.name}`);
    }
    return has;
  }
  function resolveNotes() {
    NOTES.byId = new Map(NOTES.list.map((n) => [n.id, n]));
    NOTES.tagsOf = new Map();
    NOTES.lostOf = new Map();
    NOTES.hasOf = new Map();
    NOTES.dateOf = new Map();
    NOTES.byTag = new Map();
    NOTES.list.forEach((n) => {
      const tags = [];
      const lost = [];
      n.dots.forEach((d) => { const t = dotTag(d); if (!t) lost.push(d); else if (!tags.includes(t)) tags.push(t); });
      NOTES.tagsOf.set(n.id, tags);
      NOTES.lostOf.set(n.id, lost);
      const date = n.date || undatedDay(n, tags);
      NOTES.dateOf.set(n.id, date);
      const has = noteHas(tags, date);
      NOTES.hasOf.set(n.id, has);
      has.forEach((t) => { if (!NOTES.byTag.has(t)) NOTES.byTag.set(t, []); NOTES.byTag.get(t).push(n); });
    });
    NOTES.byTag.forEach((l) => l.sort(byDate));
    markNotes();
    if (state.view === 'home') renderHome();
    if (state.view === 'review') renderReview();
    if (REC.open) recRender();
    if (PREFS.open && PREFS.sec === 'notes') renderPrefs();
  }
  const normNote = (n) => ({
    id: String(n.id), title: String(n.title || ''), text: String(n.text || ''), date: /^\d{4}-\d{2}-\d{2}$/.test(n.date || '') ? n.date : '',
    created: n.created || '', updated: n.updated || '',
    dots: Array.isArray(n.dots) ? n.dots : n.tag ? [{ tag: n.tag, kind: n.kind, label: n.label, ref: n.ref || {} }] : [],  // a note from the first version: one dot
  });
  function loadNotes() {
    api('notes').then((j) => {
      NOTES.list = (Array.isArray(j.notes) ? j.notes : []).map(normNote);
      NOTES.loaded = true;
      NOTES.down = false;
      resolveNotes();
      notesChanged(true);
      if (!PH && NOTES.list.some((n) => NOTES.lostOf.get(n.id).length)) photoData().catch(() => {});  // some places are only in photos.js
    }, () => fetch('api/ping', { cache: 'no-store' }).then((r) => r.ok, () => false).then((ping) => {
      NOTES.loaded = true;
      NOTES.down = ping ? 'old' : 'none';  // serve.py from before notes, or no serve.py at all
      notesChanged(true);
      if (PREFS.open && PREFS.sec === 'notes') renderPrefs();
    }));
  }

  // dots that notes go with get a small sheet of paper at their top right
  function noteMark(g, n) {
    g.querySelector(':scope > .note-mark')?.remove();
    const on = NOTES.byTag.has(n.id);
    g.classList.toggle('has-note', on);
    if (!on) return;
    const r = rEff(n);
    const m = el('g', { class: 'note-mark', transform: `translate(${f1(r * 0.72 + 2.5)},${f1(-r * 0.72 - 3.5)})` }, g);
    el('path', { d: 'M-3.6 -4.5h4.6l2.6 2.6v6.4h-7.2z' }, m);
    el('path', { class: 'lines', d: 'M-1.7 -0.9h3.4M-1.7 1.6h3.4' }, m);
  }
  function markNotes() {
    sim.nodes.forEach((n) => { if (n.el) noteMark(n.el, n); });
    G.nodes.forEach((n) => { if (n.el) noteMark(n.el, n); });
  }

  /** "Show its dots" (and Open in Settings › Notes): select the note's dots, and show the note among their photos. */
  function openNote(id) {
    if (!NOTES.byId.has(id)) return;
    const tags = NOTES.tagsOf.get(id) || [];
    NOTES.reveal = id;
    if (tags.length) go({ view: browseView(), path: tags }, true);
    else photoData().then(() => showDrawer(dayPhotos(NOTES.dateOf.get(id))), () => {});
  }
  /** The notes that go with what the photo panel shows: with every dot of the selection (and on its day, for a day). */
  function notesFor(sel) {
    if (!NOTES.loaded || NOTES.down || !sel) return [];
    const tags = sel.tags || [];
    return NOTES.list.filter((n) => NOTES.keep.has(n.id)
      || (tags.every((t) => NOTES.hasOf.get(n.id).has(t)) && (!sel.day || NOTES.dateOf.get(n.id) === sel.day))).sort(byDate);
  }

  // changing notes: saved a moment after you stop typing, one request at a time (an older version never lands last)
  function saveNote(n, now) {
    NOTES.dirty.add(n.id);
    clearTimeout(NOTES.timer);
    if (now) flushNotes(); else NOTES.timer = setTimeout(flushNotes, 600);
  }
  function flushNotes() {
    clearTimeout(NOTES.timer);
    NOTES.dirty.forEach((id) => { if (NOTES.queue.get(id) !== 'delete') NOTES.queue.set(id, 'put'); });
    NOTES.dirty.clear();
    pumpNotes();
  }
  /** What's saved: the note, its dots refreshed (current tag and position) where they're still found. */
  function notePayload(n) {
    const dots = [];
    const seen = new Set();
    n.dots.forEach((d) => {
      const t = dotTag(d);
      if (!t) dots.push(d);
      else if (!seen.has(t)) { seen.add(t); dots.push(dotFor(t)); }
    });
    return { id: n.id, title: n.title, text: n.text, date: n.date || NOTES.dateOf.get(n.id) || '', dots };
  }
  function pumpNotes() {
    if (NOTES.busy || !NOTES.queue.size) return;
    const [id, op] = NOTES.queue.entries().next().value;
    NOTES.queue.delete(id);
    const n = NOTES.byId.get(id);
    if (op === 'put' && !n) { pumpNotes(); return; }
    NOTES.busy = true;
    if (op === 'put') cardState(id, 'Saving…');
    api('notes', op === 'put' ? { op, note: notePayload(n) } : { op, id }).then((j) => {
      NOTES.busy = false;
      NOTES.failed = '';
      if (j.note && n) { n.created = j.note.created; n.updated = j.note.updated; n.date = j.note.date || n.date; }
      if (op === 'put' && !NOTES.dirty.has(id) && !NOTES.queue.has(id)) cardState(id, 'Saved', 'ok');
      if (NOTES.queue.size) pumpNotes();
    }, (e) => {
      NOTES.busy = false;
      if (!NOTES.queue.has(id)) NOTES.queue.set(id, op);  // sent again with your next change
      NOTES.failed = e.message === '404' ? 'restart serve.py to save notes' : e instanceof TypeError ? 'serve.py isn’t running' : e.message;
      if (cardState(id, `Not saved: ${NOTES.failed}`, 'bad')) return;
      if (PREFS.open) { PREFS.note = `Not saved: ${NOTES.failed}`; renderPrefs(); } else noteState(`Not saved: ${NOTES.failed}`, 'bad');
    });
  }
  addEventListener('pagehide', () => {  // closing or reloading mid-sentence: send what's left
    NOTES.dirty.forEach((id) => { if (NOTES.queue.get(id) !== 'delete') NOTES.queue.set(id, 'put'); });
    NOTES.dirty.clear();
    NOTES.queue.forEach((op, id) => {
      const n = NOTES.byId.get(id);
      if (op === 'put' && !n) return;
      fetch('api/notes', { method: 'POST', keepalive: true, headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(op === 'put' ? { op, note: notePayload(n) } : { op, id }) }).catch(() => {});
    });
    NOTES.queue.clear();
  });
  function addDots(id, tags) {
    const n = NOTES.byId.get(id);
    if (!n) return;
    const have = new Set(NOTES.tagsOf.get(id));
    const add = tags.filter((t) => !have.has(t));
    if (!add.length) return;
    n.dots.push(...add.map(dotFor));
    dotsChanged(n);
  }
  function removeDot(id, tag, lost) {
    const n = NOTES.byId.get(id);
    if (!n) return;
    if (lost != null) { const d = NOTES.lostOf.get(id)[Number(lost)]; n.dots = n.dots.filter((x) => x !== d); }
    else n.dots = n.dots.filter((d) => dotTag(d) !== tag);
    dotsChanged(n);
  }
  /** A note's dots changed: it stays in the panel until the selection changes, even if it doesn't go with it anymore. */
  function dotsChanged(n) {
    NOTES.keep.add(n.id);
    resolveNotes();
    saveNote(n, true);
    const card = noteCardEl(n.id);
    if (card) { cardDots(card, n); card.querySelector('.nc-date').value = NOTES.dateOf.get(n.id); }
    notesChanged(false);
  }
  function setDate(id, value) {
    const n = NOTES.byId.get(id);
    if (!n) return;
    if (!/^\d{4}-\d{2}-\d{2}$/.test(value)) { const c = noteCardEl(id); if (c) c.querySelector('.nc-date').value = NOTES.dateOf.get(id); return; }
    n.date = value;
    NOTES.keep.add(id);
    resolveNotes();
    saveNote(n, true);
    notesChanged(true);  // it moves to its new day
    revealNote(id);
  }
  function deleteNote(id) {
    if (NOTES.confirm !== id) {  // asks once
      NOTES.confirm = id;
      const b = noteCardEl(id)?.querySelector('.nc-del');
      if (b) { b.textContent = 'Delete it?'; b.classList.add('sure'); }
      if (PREFS.open) renderPrefs();
      return;
    }
    NOTES.confirm = null;
    NOTES.list = NOTES.list.filter((x) => x.id !== id);
    NOTES.keep.delete(id);
    NOTES.dirty.delete(id);
    NOTES.queue.set(id, 'delete');
    pumpNotes();
    resolveNotes();
    const card = noteCardEl(id);
    if (card) {
      const sec = card.closest('section.day');
      card.remove();
      if (sec && !sec.querySelector('.note-card, .thumb')) sec.remove();
    }
    notesChanged(false);
    if (drawerSel && !$('drawer-body').querySelector('section.day')) fillPane(false);  // that was the last thing in the panel
  }
  /** Settings renamed someone, or merged them into someone else: the notes they're in go along. */
  function moveNote(from, to) {
    if (from === to) return;
    const name = splitTag(to)[1];
    NOTES.list.forEach((n) => {
      const tags = NOTES.tagsOf.get(n.id) || [];
      if (!tags.includes(from)) return;
      n.dots = n.dots.filter((d) => dotTag(d) !== from);
      if (!tags.includes(to)) n.dots.push({ tag: to, kind: 'people', label: name, ref: { name } });
      saveNote(n, true);
    });
    resolveNotes();
  }

  // the photo panel: All / Photos / Notes and "New note" at the top, the notes among the photos below
  function openNoteBox(sel) {
    flushNotes();
    const key = sel ? `${sel.mode}|${(sel.tags || []).join('\n')}|${sel.day || ''}|${sel.title}` : '';
    if (key !== NOTES.selKey) NOTES.keep = new Set();
    NOTES.selKey = key;
    NOTES.sel = sel;
    NOTES.confirm = null;
    NOTES.shown = [];
    renderNoteBar();
  }
  function closeNoteBox() {
    flushNotes();
    NOTES.sel = null;
    NOTES.selKey = '';
    NOTES.keep = new Set();
    NOTES.shown = [];
    renderNoteBar();
  }
  const notesOn = () => NOTES.loaded && !NOTES.down;
  function renderNoteBar() {
    const box = $('note-box');
    const s = NOTES.sel;
    box.hidden = !s || NOTES.down === 'none';  // no serve.py: the photo panel already says to start it
    if (box.hidden) { box.replaceChildren(); return; }
    if (NOTES.down === 'old') { box.innerHTML = '<p class="note-state off">To write notes, restart serve.py (Ctrl-C in its Terminal window, then python3 serve.py) and reload.</p>'; return; }
    if (!NOTES.loaded) { box.innerHTML = '<p class="note-state off">Loading your notes…</p>'; return; }
    const names = (s.tags || []).map(labelOf).join(', ');
    const count = NOTES.shown.length;
    box.innerHTML = '<div class="pane-bar"><div class="pane-seg" role="group" aria-label="Show in this panel">'
      + [['all', 'All'], ['photos', 'Photos'], ['notes', 'Memories']].map(([k, l]) => `<button type="button" data-pane="${k}" aria-pressed="${NOTES.pane === k}">`
        + `${l}${k === 'notes' && count ? ` <span class="c">${num(count)}</span>` : ''}</button>`).join('')
      + `</div><button type="button" class="note-new note-rec" aria-pressed="${REC.open}" title="Write down what you remember${names ? ` about ${esc(names)}` : ''}: a few questions help you start. Type, or just speak.">✎ Record memories</button></div>`
      + '<p class="note-state" id="note-state" aria-live="polite"></p>';
  }
  function setPane(k, quiet) {
    NOTES.pane = k;
    store.set('note-pane', k);
    if (quiet) return;
    renderNoteBar();
    fillPane(false);
  }
  /** Notes were loaded, added, moved or deleted: the panel's list and counts follow. */
  function notesChanged(refill) {
    if (!drawerSel || drawerToken !== drawerReady) return;  // the panel is closed, or its photos are still loading
    NOTES.shown = notesFor(drawerSel);
    renderNoteBar();
    if (refill) fillPane(true);
  }
  const noteCardEl = (id) => $('drawer-body').querySelector(`.note-card[data-id="${id}"]`);
  function noteCard(n) {
    const card = document.createElement('article');
    card.className = 'note-card';
    card.dataset.id = n.id;
    card.innerHTML = `<div class="nc-head">${SHEET_SVG}<input type="text" class="nc-title" maxlength="200" placeholder="Title" aria-label="Title" autocomplete="off">`
      + '<input type="date" class="nc-date" aria-label="Date" required></div>'
      + '<textarea class="nc-text" rows="1" placeholder="Write something…" aria-label="Note"></textarea>'
      + '<div class="nc-dots"></div>'
      + '<div class="nc-foot"><span class="nc-state" aria-live="polite"></span>'
      + '<button type="button" class="nc-btn nc-show" title="Select its dots">Show its dots</button>'
      + `<button type="button" class="nc-btn nc-del${NOTES.confirm === n.id ? ' sure' : ''}">${NOTES.confirm === n.id ? 'Delete it?' : 'Delete'}</button></div>`;
    card.querySelector('.nc-title').value = n.title;
    card.querySelector('.nc-date').value = NOTES.dateOf.get(n.id);
    card.querySelector('.nc-text').value = n.text;
    cardDots(card, n);
    return card;
  }
  function cardDots(card, n) {
    const tags = NOTES.tagsOf.get(n.id) || [];
    const lost = NOTES.lostOf.get(n.id) || [];
    card.querySelector('.nc-dots').innerHTML = tags.map((t) => `<span class="nd-chip"><button type="button" class="nd-go" data-tag="${esc(t)}" title="Select ${esc(labelOf(t))}"><i class="dot ${kindOf(t)}"></i>${esc(labelOf(t))}</button>`
        + `<button type="button" class="nd-x" data-tag="${esc(t)}" title="Take it out of this note" aria-label="Take ${esc(labelOf(t))} out of this note">×</button></span>`).join('')
      + lost.map((d, i) => `<span class="nd-chip lost" title="Not found after a rebuild"><span class="nd-go"><i class="dot ${esc(d.kind || '')}"></i>${esc(d.label || '')}</span>`
        + `<button type="button" class="nd-x" data-lost="${i}" aria-label="Remove ${esc(d.label || '')}">×</button></span>`).join('')
      + '<input type="text" class="nd-add" list="nd-list" placeholder="+ Add a dot" aria-label="Add a dot to this note" autocomplete="off">';
    card.querySelector('.nc-show').hidden = !tags.length;
    dotList();
  }
  function sizeText(ta) {
    if (!ta || !ta.isConnected) return;
    ta.style.height = 'auto';
    ta.style.height = `${ta.scrollHeight + 2}px`;
  }
  function cardState(id, text, cls = '') {
    const s = noteCardEl(id)?.querySelector('.nc-state');
    if (!s) return false;
    clearTimeout(s.timer);
    s.textContent = text;
    s.className = `nc-state ${cls}`;
    if (cls === 'ok') s.timer = setTimeout(() => { s.textContent = ''; }, 1500);
    return true;
  }
  function noteState(text, cls = '') {
    clearTimeout(NOTES.stateTimer);
    const s = $('note-state');
    if (!s) return;
    s.textContent = text;
    s.className = `note-state ${cls}`;
    if (cls === 'ok') NOTES.stateTimer = setTimeout(() => { s.textContent = ''; }, 1800);
  }
  /** Scroll a note into view (loading the panel up to it), and maybe start writing in it. */
  function revealNote(id, write) {
    let card;
    while (!(card = noteCardEl(id)) && pane && pane.more());
    if (!card) return;
    card.scrollIntoView({ block: 'center' });
    card.classList.remove('flash');
    void card.offsetWidth;
    card.classList.add('flash');
    if (write) card.querySelector('.nc-text').focus({ preventScroll: true });
  }
  /** Every dot you can add to a note, for the "+ Add a dot" box: "Berlin, Germany · place lived". */
  function dotList() {
    const ready = PH ? 2 : 1;  // cities without a home or trip are only in photos.js
    if (NOTES.dotsReady >= ready) return;
    NOTES.dotsReady = ready;
    const opts = new Map();
    const add = (tag, what) => { const k = `${noteLabel(tag)} · ${what}`; if (!opts.has(k)) opts.set(k, tag); };
    homeIds.forEach((id) => {
      add(`home:${id}`, 'place lived');
      const s = staysOf.get(id);
      if (s.length > 1) s.forEach((p) => add(`stay:${p.id}`, `lived there ${span(p.start, p.end)}`));
    });
    const cities = new Set(placeById.keys());
    Object.keys(PH?.coords || {}).forEach((k) => cities.add(Number(k)));
    cities.forEach((id) => add(`city:${id}`, 'city'));
    tripsByName.forEach((_, name) => add(`trip:${name}`, 'trip'));
    D.people.forEach((p) => add(`person:${p.name}`, 'person'));
    D.activities.forEach(([a]) => add(`act:${a}`, 'activity'));
    D.countries.forEach(([c]) => add(`country:${c}`, 'country'));
    for (let y = Number(D.range[0].slice(0, 4)); y <= Number(D.range[1].slice(0, 4)); y++) add(`year:${y}`, 'year');
    NOTES.dots = opts;
    let dl = $('nd-list');
    if (!dl) { dl = document.createElement('datalist'); dl.id = 'nd-list'; document.body.appendChild(dl); }
    dl.innerHTML = [...opts.keys()].map((k) => `<option value="${esc(k)}"></option>`).join('');
  }
  /** Picked from the list (or typed, and Enter): add that dot. */
  function pickDot(inp, enter) {
    const v = inp.value.trim();
    const id = inp.closest('.note-card')?.dataset.id;
    if (!v || !NOTES.dots || !id) return;
    let tag = NOTES.dots.get(v);
    if (!tag && enter) {  // typed, not picked: the one dot whose name starts like that
      const low = v.toLowerCase();
      const hits = [...NOTES.dots.entries()].filter(([k]) => k.toLowerCase().startsWith(low));
      if (hits.length !== 1) { cardState(id, hits.length ? `“${v}” fits ${hits.length} dots: pick one from the list` : `No dot called “${v}”`, 'bad'); return; }
      tag = hits[0][1];
    }
    if (!tag) return;
    inp.value = '';
    addDots(id, [tag]);
    noteCardEl(id)?.querySelector('.nd-add')?.focus();
  }
  $('note-box').addEventListener('click', (e) => {
    const b = e.target.closest('button');
    if (!b || !NOTES.sel) return;
    if (b.dataset.pane) setPane(b.dataset.pane);
    else if (b.classList.contains('note-rec')) { if (REC.open && REC.key === recKey(NOTES.sel)) $('mr-text')?.focus(); else recOpen(drawerSel || NOTES.sel); }
  });
  const dbody = $('drawer-body');
  const cardNote = (e) => { const c = e.target.closest('.note-card'); return c ? NOTES.byId.get(c.dataset.id) : null; };
  dbody.addEventListener('input', (e) => {
    const n = cardNote(e);
    if (!n) return;
    const c = e.target.classList;
    if (c.contains('nd-add')) pickDot(e.target, false);
    else if (c.contains('nc-title')) { n.title = e.target.value; saveNote(n); }
    else if (c.contains('nc-text')) { n.text = e.target.value; sizeText(e.target); saveNote(n); }
  });
  dbody.addEventListener('change', (e) => {
    const n = cardNote(e);
    if (n && e.target.classList.contains('nc-date')) setDate(n.id, e.target.value);
  });
  dbody.addEventListener('focusout', (e) => { if (cardNote(e) && /nc-(title|text)/.test(e.target.className)) flushNotes(); });
  dbody.addEventListener('keydown', (e) => {
    if (!cardNote(e)) return;
    const c = e.target.classList;
    if (c.contains('nd-add') && e.key === 'Enter') { e.preventDefault(); pickDot(e.target, true); }
    else if (c.contains('nc-title') && e.key === 'Enter') { e.preventDefault(); e.target.closest('.note-card').querySelector('.nc-text').focus(); }
  });
  dbody.addEventListener('click', (e) => {
    const n = cardNote(e);
    const b = e.target.closest('button');
    if (!n || !b) return;
    if (b.classList.contains('nd-go')) go({ view: browseView(), path: [b.dataset.tag] }, true);
    else if (b.classList.contains('nd-x')) removeDot(n.id, b.dataset.tag, b.dataset.lost);
    else if (b.classList.contains('nc-show')) openNote(n.id);
    else if (b.classList.contains('nc-del')) deleteNote(n.id);
  });

  // Settings › Notes: all of them
  function secNotes() {
    if (NOTES.down === 'old') return '<p class="notice">serve.py was started before memories existed: stop it (Ctrl-C in its Terminal window), start <code>python3 serve.py</code> again, then reload this page.</p>';
    if (NOTES.down) return '<p class="notice">Memories are saved by serve.py, so they need Life Atlas opened with <code>python3 serve.py</code>.</p>';
    if (!NOTES.loaded) return '<p class="notice">Loading…</p>';
    const list = [...NOTES.list].sort(newestFirst);
    return '<p class="pref-help">Select something (a place, a trip, a person, or a place and then a person…) and click <b>Record memories</b>: '
      + 'what you write is linked to it, and dated. Memories show among the photos, by date, wherever they go with what’s selected: their dots, '
      + 'and what their date says (the year, where you lived then, the trip you were on), and in Review. '
      + 'They’re saved in <code>notes.json</code> in the Life Atlas folder: they stay on this computer, and the chat doesn’t see them '
      + `(only the follow-up questions from ${esc(aiName())} read them, if you turned those on).</p>`
      + (list.length ? `<h4>${plural(list.length, 'memory', 'memories')}</h4><div class="pref-list">${list.map(noteRow).join('')}</div>` : '<p class="pref-help notes-none">No memories yet.</p>');
  }
  function noteLabel(tag) {
    const [p, v] = splitTag(tag);
    return p === 'home' ? pfull(Number(v)) : p === 'city' ? cfull(Number(v)) : labelOf(tag);
  }
  function noteRow(n) {
    const tags = NOTES.tagsOf.get(n.id) || [];
    const lost = (NOTES.lostOf.get(n.id) || []).length;
    const sure = NOTES.confirm === n.id;
    const text = n.text.trim();
    const preview = n.title.trim() ? text : text.split('\n').slice(1).join(' ').trim();  // untitled: its first line is its name
    return `<div class="pref-row note-row"><span class="pr-name"><span class="nr-head">${SHEET_SVG}${esc(noteTitle(n.id))}<span class="nr-date">${dayStr(NOTES.dateOf.get(n.id))}</span></span>`
      + `<span class="nr-dots">${tags.map((t) => `<span class="nr-dot"><i class="dot ${kindOf(t)}"></i>${esc(labelOf(t))}</span>`).join('')}`
      + `${lost ? `<span class="nr-lost">${plural(lost, 'dot')} not found after a rebuild</span>` : ''}</span>`
      + (preview ? `<span class="nr-text">${esc(clip(preview.replace(/\s+/g, ' '), 200))}</span>` : '')
      + `</span><span class="pr-acts"><button type="button" class="pref-btn" data-act="note-open" data-id="${n.id}">Open</button>`
      + `<button type="button" class="pref-btn${sure ? ' danger' : ''}" data-act="note-del" data-id="${n.id}">${sure ? 'Delete it?' : 'Delete'}</button></span></div>`;
  }

  // ------------------------------------------------------------ memories: recorded next to what you select
  // Select something anywhere (a place you lived, a trip, a person, a city, a year, or a mix like Berlin › Mom) and
  // click "Record memories", next to the selection or at the top of its photo panel. A writing box opens above the
  // photos, with a question made here from your photos to start with (why you moved, who someone is, what happened on
  // a busy day, weeks without photos, "Who took this photo?"), or none. Type, or speak: the Mac writes down what you
  // say, on this computer (speech.py). A memory is a note: linked to the selection's dots (add a person, take one
  // out), dated, shown among the photos, on its dots and in Review. Claude can ask a follow-up question, name a
  // chapter and draft it, only once you turn that on: it then reads what you're recording about (the place, dates,
  // longer trips, names of the people most in its photos) and what you wrote about it, never photos or recordings.
  // A chapter's name and a few sentences are written in its Review (serve.py keeps them in story.json), and Review
  // prints it all as a book.
  const STORY = {
    data: null, loaded: false, down: false, p: null, chain: Promise.resolve(), msg: '', memo: null, timers: new Map(),
    speech: null, speechP: null, ai: '', titles: null, titlesFor: '',
  };
  const EMPTY_STORY = () => ({ title: '', chapters: [], memoir: { done: [], skipped: [], answers: {}, claude: false, lang: '' } });
  function loadStory() {
    if (!STORY.p) {
      STORY.p = api('story').then((j) => { STORY.data = j; STORY.down = false; }, (e) => {
        STORY.data = EMPTY_STORY();
        STORY.down = e.message === '404' ? 'old' : 'none';  // serve.py from before the story, or no serve.py
      }).finally(() => { STORY.loaded = true; });
    }
    return STORY.p;
  }
  /** One change to story.json, sent in order (an older version never lands last). */
  function storyOp(body) {
    const run = () => api('story', body).then((j) => { STORY.data = j; STORY.msg = ''; storyShowMsg(); return j; }, (e) => {
      STORY.msg = e.message === '404' ? 'Not saved: restart serve.py to save this.'
        : e instanceof TypeError ? 'Not saved: serve.py isn’t running.' : `Not saved: ${e.message}`;
      storyShowMsg();
      throw e;
    });
    STORY.chain = STORY.chain.then(run, run);
    return STORY.chain;
  }
  function storyShowMsg() {
    document.querySelectorAll('.story-msg').forEach((m) => { m.textContent = STORY.msg; m.hidden = !STORY.msg; });
  }
  /** What you wrote about a chapter: the entry for the same place (by number, or by name after a rebuild renumbered
      it) with the most days in common. */
  function storyOf(p) {
    let best = null;
    let most = 0;
    (STORY.data?.chapters || []).forEach((c) => {
      if (c.placeId !== p.placeId && c.place !== pname(p.placeId)) return;
      const n = daysShared(c.start, c.end, p.start, p.end);
      if (n > most) { most = n; best = c; }
    });
    return best;
  }
  const chapterName = (p) => (STORY.data ? (storyOf(p)?.title || '').trim() : '');
  function saveChapter(p, patch) {
    const old = storyOf(p);
    const c = { placeId: p.placeId, start: p.start, end: p.end, place: pname(p.placeId), title: old?.title || '', text: old?.text || '', ...patch };
    STORY.data.chapters = [...STORY.data.chapters.filter((x) => x !== old), c];  // shown at once; serve.py's copy comes back
    return storyOp({ op: 'chapter', chapter: c });
  }
  /** The chapter a dot is: a stay, or a place you lived in only once. */
  function chapterOfTag(t) {
    const [p, v] = splitTag(t || '');
    if (p === 'stay') return periodById.get(Number(v)) || null;
    if (p === 'home') { const s = staysOf.get(Number(v)); return s && s.length === 1 ? s[0] : null; }
    return null;
  }

  // ---- the questions, made from your photos
  const fmtMY = new Intl.DateTimeFormat('en', { month: 'long', year: 'numeric', timeZone: 'UTC' });
  const monthYear = (s) => fmtMY.format(ms(s));
  const qslug = (s) => String(s).normalize('NFC').replace(/[^\p{L}\p{N}_.-]+/gu, '-').replace(/^-+|-+$/g, '').slice(0, 48) || 'x';
  const chKey = (k) => { const p = chapters()[k]; return p ? `${qslug(pname(p.placeId))}:${p.start.slice(0, 7)}` : ''; };
  const nextDay = (s) => new Date(ms(s) + DAY).toISOString().slice(0, 10);
  const whereIn = (name) => (!name || name === 'Unknown' ? '' : /^near /i.test(name) ? ` ${name}` : ` in ${name}`);
  /** The questions about chapter k. */
  function chapterQuestions(k) {
    const ch = chapters();
    const p = ch[k];
    const qs = [];
    if (!p) return qs;
    const X = pname(p.placeId);
    const ck = chKey(k);
    const tag = chapterTag(p);
    const prev = ch[k - 1];
    const now = k === ch.length - 1 && p.end >= D.range[1];
    const inCh = (d) => d >= p.start && d <= p.end;
    const days = D.days.filter((d) => inCh(d.d)).sort((a, b) => cmp(a.d, b.d));
    const add = (q) => qs.push({ tags: [tag], date: p.start, ...q });
    if (prev) add({ key: `move:${ck}`, q: `In ${monthYear(p.start)} you moved from ${pname(prev.placeId)} to ${X}. Why did you move?`, title: `Moving to ${X}` });
    else add({ key: `begin:${ck}`, q: `Your photos begin in ${X}, in ${monthYear(p.start)}. What was your life like then?`, title: `Life in ${X}` });
    add({ key: `day:${ck}`, q: `What was a normal day like in ${X}?`, title: `A normal day in ${X}` });
    add({ key: `home:${ck}`, q: `Where did you live in ${X}, and what was it like?`, title: `Home in ${X}` });
    // people who are new in your photos here, the ones you saw most first
    const seen = new Map();
    days.forEach((d) => (d.pe || []).forEach((n) => seen.set(n, (seen.get(n) || 0) + 1)));
    D.people.filter((x) => x.name !== ME && inCh(x.first) && (seen.get(x.name) || 0) >= 2)
      .sort((a, b) => seen.get(b.name) - seen.get(a.name)).slice(0, 3).forEach((x) => add({
        key: `person:${qslug(x.name)}`, title: `Meeting ${x.name}`, tags: [tag, `person:${x.name}`], date: x.first,
        q: prev ? `Who is ${x.name}, and how did you meet?` : `Tell me about ${x.name}.`,
        sub: `${prev ? `First in your photos in ${monthYear(x.first)} · ` : ''}${plural(seen.get(x.name), 'day')} together while you lived in ${X}`,
      }));
    // the longest trips, then a place you kept going back to
    const trips = D.trips.filter((t) => inCh(t.start)).sort((a, b) => cmp(a.start, b.start));
    const big = trips.filter((t) => t.days > 1).sort((a, b) => b.days - a.days || (tripFar.get(b.id)?.km || 0) - (tripFar.get(a.id)?.km || 0)).slice(0, 2);
    big.forEach((t) => {
      const ppl = t.people.filter((x) => x[0] !== ME);
      add({
        key: `trip:${t.start}:${qslug(t.name)}`, q: `Tell me about your trip to ${t.name} in ${monthYear(t.start)}. What do you remember?`,
        title: `The trip to ${t.name}`, sub: `${tripDates(t)} · ${duration(t.days)}${ppl.length ? ` · with ${names(ppl)}` : ''}`,
        tags: [tag, `trip:${t.name}`], date: t.start,
      });
    });
    const byName = new Map();
    trips.forEach((t) => { if (!byName.has(t.name)) byName.set(t.name, []); byName.get(t.name).push(t); });
    // (not when the big trips above already are most of them)
    const often = [...byName].filter(([, l]) => l.length >= 3 && l.filter((t) => !big.includes(t)).length >= 2).sort((a, b) => b[1].length - a[1].length)[0];
    if (often) {
      const [name, l] = often;
      const m = Math.round((ms(l[l.length - 1].start) - ms(l[0].start)) / (30.44 * DAY));
      const when = m <= 1 ? 'within a month' : m < 24 ? `in ${m} months` : `while you lived in ${X}`;
      add({ key: `often:${qslug(name)}:${p.start.slice(0, 7)}`, q: `You went to ${name} ${l.length} times ${when}. Why so often?`, title: `Going back to ${name}`,
        tags: [tag, `trip:${name}`], date: l[0].start });
    }
    // the busiest day (not on a trip already asked about) and the longest stretch without photos
    const onBig = (d) => big.some((t) => d >= t.start && d <= t.end);
    const busy = days.filter((d) => !onBig(d.d)).sort((a, b) => b.n - a.n)[0];
    if (busy && busy.n >= 15) {
      const there = busy.p != null && busy.p >= 0 && busy.p !== p.placeId ? cname(busy.p) : '';
      add({ key: `busy:${busy.d}`, q: `On ${dayStr(busy.d)} you took ${num(busy.n)} photos${whereIn(there)}. What happened that day?`, title: `What happened on ${dayStr(busy.d)}`,
        date: busy.d, photos: 'day', day: busy.d });
    }
    const gap = gapIn(days.map((d) => d.d));
    if (gap) qs.push(gapQ(gap, [tag]));
    if (PH && serverOk === true) {
      const q = photoQ(matching([tag]).filter((i) => !onBig(PH.photos[i][0]) && PH.photos[i][0] !== busy?.d), [tag]);
      if (q) qs.push(q);
    }
    if (now) add({ key: `now:${ck}`, q: `What is your life like in ${X} now?`, title: `${X} now`, date: p.end });
    else add({ key: `back:${ck}`, q: `Looking back, what did your time in ${X} mean to you?`, title: `Looking back at ${X}`, date: p.end });
    return qs;
  }
  /** The longest stretch of 3 weeks or more without photos between these (sorted) days. */
  function gapIn(sorted) {
    let gap = null;
    for (let j = 1; j < sorted.length; j++) {
      const g = Math.round((ms(sorted[j]) - ms(sorted[j - 1])) / DAY) - 1;
      if (g >= 21 && (!gap || g > gap.g)) gap = { g, a: sorted[j - 1], b: sorted[j] };
    }
    return gap;
  }
  const gapQ = (gap, tags) => ({
    key: `gap:${gap.a}`, q: `There are no photos for ${duration(gap.g)}, from ${dayStr(gap.a)} to ${dayStr(gap.b)}. What was going on then?`,
    title: `${duration(gap.g)} without photos`, tags, date: nextDay(gap.a), photos: 'gap', gap,
  });
  /** A photo with people on it (you, if you're on some: someone else took those). */
  function photoQ(ids, tags) {
    if (!PH || serverOk !== true) return null;
    const ok = ids.filter((i) => !hiddenNow.has(i) && PH.tags[i].some((t) => t.startsWith('person:')));
    const mine = meTag ? ok.filter((i) => PH.tags[i].includes(meTag)) : [];
    const pool = mine.length >= 3 ? mine : ok;
    if (pool.length < 5) return null;
    const i = pool[Math.floor(pool.length * 0.4)];
    const r = PH.photos[i];
    return { key: `photo:${r[0]}:${qslug(r[4] || i)}`, q: 'Who took this photo? What was happening?', title: `A photo from ${dayStr(r[0])}`,
      sub: `${dayStr(r[0])}${PH.places[r[1]] ? ` · ${PH.places[r[1]]}` : ''}`, tags: [...tags, ...PH.tags[i].filter((t) => t.startsWith('person:') && t !== meTag)],
      date: r[0], photos: 'one', photo: i };
  }
  /** The day with the most of these photos, if it has at least min of them. */
  function busyQ(ids, min, tags) {
    if (!PH || !ids.length) return null;
    const per = new Map();
    ids.forEach((i) => { const d = PH.photos[i][0]; per.set(d, (per.get(d) || 0) + 1); });
    const [d, n] = [...per].sort((a, b) => b[1] - a[1])[0];
    if (n < min) return null;
    const at = ids.find((i) => PH.photos[i][0] === d);
    return { key: `busy:${d}`, q: `On ${dayStr(d)} you took ${num(n)} photos${whereIn(PH.places[PH.photos[at][1]])}. What happened that day?`,
      title: `What happened on ${dayStr(d)}`, tags, date: d, photos: 'day', day: d };
  }
  const photoDays = (ids) => [...new Set(ids.map((i) => PH.photos[i][0]))].sort();
  function tripQuestions(name) {
    const list = tripsByName.get(name) || [];
    const tag = `trip:${name}`;
    if (!list.length) return [];
    const qs = [];
    const add = (q) => qs.push({ tags: [tag], date: list[0].start, ...q });
    const big = [...list].sort((a, b) => b.days - a.days || b.photos - a.photos);
    const many = list.length > 1;
    const m0 = monthYear(list[0].start);
    const m1 = monthYear(list[list.length - 1].start);
    if (many) add({ key: `often:${qslug(name)}`, q: `You went to ${name} ${list.length} times${m0 === m1 ? ` in ${m0}` : `, from ${m0} to ${m1}`}. What kept bringing you back?`, title: `Going back to ${name}` });
    big.slice(0, many ? 2 : 1).forEach((t) => {
      const ppl = t.people.filter((x) => x[0] !== ME);
      add({ key: `trip:${t.start}:${qslug(name)}`, q: `Tell me about your trip to ${name} in ${monthYear(t.start)}. What do you remember?`,
        title: `The trip to ${name}${many ? ` in ${monthYear(t.start)}` : ''}`, sub: `${tripDates(t)} · ${duration(t.days)}${ppl.length ? ` · with ${names(ppl)}` : ''}`, date: t.start });
    });
    if (!many) add({ key: `why:${qslug(name)}`, q: `Why did you go to ${name}?`, title: `Why ${name}` });
    const t0 = big[0];
    const ppl = t0.people.filter((x) => x[0] !== ME);
    if (ppl.length) {
      add({ key: `with:${t0.start}:${qslug(name)}`, q: `You were there with ${names(ppl)}. What did you do together?`,
        title: `${name} with ${ppl.slice(0, 2).map((x) => x[0]).join(' and ')}`, tags: [tag, ...ppl.slice(0, 3).map((x) => `person:${x[0]}`)], date: t0.start });
    }
    if (PH) {
      const ids = matching([tag]);
      const b = busyQ(ids, 8, [tag]);
      if (b) qs.push(b);
      const p = photoQ(ids.filter((i) => PH.photos[i][0] !== b?.day), [tag]);
      if (p) qs.push(p);
    }
    add({ key: `notin:${qslug(name)}`, q: `What happened on ${many ? 'these trips' : 'this trip'} that isn’t in the photos?`, title: `Not in the photos: ${name}` });
    return qs;
  }
  function personQuestions(name) {
    const tag = `person:${name}`;
    const p = D.people.find((x) => x.name === name);
    const qs = [];
    const ids = PH ? matching([tag]) : [];
    const first = p?.first || (ids.length ? PH.photos[ids[0]][0] : '');
    const last = p?.last || (ids.length ? PH.photos[ids[ids.length - 1]][0] : '');
    const add = (q) => qs.push({ tags: [tag], date: first || undefined, ...q });
    if (name === ME) {
      add({ key: `me:${qslug(name)}`, q: 'How would you describe yourself back then, in the photos you’re in?', title: 'Me, back then' });
      return qs;
    }
    const firstDay = first && D.days.find((d) => d.d === first);
    const there = firstDay && firstDay.p != null && firstDay.p >= 0 ? cname(firstDay.p) : '';
    add({ key: `meet:${qslug(name)}`, q: `Who is ${name}, and how did you meet?`, title: `Meeting ${name}`,
      sub: first ? `First in your photos on ${dayStr(first)}${whereIn(there)}${p ? ` · ${plural(p.days, 'day')} together` : ''}` : '' });
    const trips = (p?.tripIds || []).map((id) => tripById.get(id)).filter((t) => t && t.days > 1).sort((a, b) => b.days - a.days);
    if (trips[0]) {
      const t = trips[0];
      add({ key: `trip:${t.start}:${qslug(t.name)}`, q: `You went to ${t.name} together in ${monthYear(t.start)}. What do you remember?`,
        title: `${t.name} with ${name}`, sub: `${tripDates(t)} · ${duration(t.days)}`, tags: [tag, `trip:${t.name}`], date: t.start });
    }
    const b = busyQ(ids, 6, [tag]);
    add({ key: `moment:${qslug(name)}`, q: `What is a moment with ${name} you’d like to keep?`, title: `A moment with ${name}`, date: b?.day || first || undefined });
    if (b) qs.push(b);
    const yearAgo = new Date(ms(D.range[1]) - 365 * DAY).toISOString().slice(0, 10);
    if (last && last < yearAgo) add({ key: `last:${qslug(name)}`, q: `Your last photo with ${name} is from ${monthYear(last)}. What happened after that?`, title: `${name} after ${monthYear(last)}`, date: last });
    else if (first && last && ms(last) - ms(first) > 2 * 365 * DAY) {
      add({ key: `years:${qslug(name)}`, q: `You have photos with ${name} from ${first.slice(0, 4)} to ${last.slice(0, 4)}. How has it changed over the years?`, title: `${name} over the years`, date: last });
    }
    const ph = photoQ(ids.filter((i) => PH.photos[i][0] !== b?.day), [tag]);
    if (ph) qs.push(ph);
    return qs;
  }
  function placeQuestions(id) {
    const tag = `city:${id}`;
    const X = cname(id);
    const ids = PH ? matching([tag]) : [];
    const days = PH ? photoDays(ids) : [];
    const trips = PH ? new Set(ids.map((i) => PH.units[i]).filter((u) => u.startsWith('trip#'))).size : 0;
    const qs = [];
    const add = (q) => qs.push({ tags: [tag], date: days[0] || undefined, ...q });
    add({ key: `why:${id}`, q: trips > 1 ? `You were in ${X} on ${plural(days.length, 'day')}, on ${plural(trips, 'trip')}. What took you there?` : `What took you to ${X}?`, title: `Why ${X}` });
    add({ key: `rem:${id}`, q: `What do you remember most about ${X}?`, title: `Remembering ${X}` });
    const b = busyQ(ids, 8, [tag]);
    if (b) qs.push(b);
    const ph = photoQ(ids.filter((i) => PH.photos[i][0] !== b?.day), [tag]);
    if (ph) qs.push(ph);
    return qs;
  }
  function countryQuestions(c) {
    const tag = `country:${c}`;
    const ids = PH ? matching([tag]) : [];
    const first = ids.length ? PH.photos[ids[0]][0] : D.trips.find((t) => (t.countries || []).includes(c))?.start;
    const qs = [];
    if (first) qs.push({ key: `first:${qslug(c)}`, q: `Your first photos in ${c} are from ${monthYear(first)}. What do you remember of that first time?`, title: `First time in ${c}`, tags: [tag], date: first });
    qs.push({ key: `land:${qslug(c)}`, q: `What does ${c} mean to you?`, title: c, tags: [tag], date: first || undefined });
    const b = busyQ(ids, 10, [tag]);
    if (b) qs.push(b);
    return qs;
  }
  function yearQuestions(y) {
    const tag = `year:${y}`;
    const d0 = `${y}-01-01` < D.range[0] ? D.range[0] : `${y}-01-01`;
    const qs = [];
    const add = (q) => qs.push({ tags: [tag], date: d0, ...q });
    add({ key: `about:${y}`, q: `What was ${y} about for you?`, title: `${y}` });
    D.moves.filter((m) => String(m.date).startsWith(y)).forEach((m) => add({
      key: `move:${m.date}`, q: `In ${monthYear(m.date)} you moved from ${pname(m.from)} to ${pname(m.to)}. How did that change things?`, title: `Moving to ${pname(m.to)}`, date: m.date,
    }));
    D.people.filter((p) => p.name !== ME && p.first.startsWith(y) && p.days >= 3).sort((a, b) => b.days - a.days).slice(0, 2).forEach((p) => add({
      key: `new:${qslug(p.name)}`, q: `${y} is when ${p.name} first shows up in your photos. How did you meet?`, title: `Meeting ${p.name}`, tags: [tag, `person:${p.name}`], date: p.first,
    }));
    const t = D.trips.filter((x) => x.start.startsWith(y) && x.days > 1).sort((a, b) => b.days - a.days)[0];
    if (t) add({ key: `trip:${t.start}:${qslug(t.name)}`, q: `Your longest trip in ${y} was to ${t.name}, ${duration(t.days)}. What do you remember?`, title: `The trip to ${t.name}`, tags: [tag, `trip:${t.name}`], date: t.start });
    add({ key: `best:${y}`, q: `What was the best moment of ${y}?`, title: `The best of ${y}` });
    add({ key: `hard:${y}`, q: `What was hard in ${y}?`, title: `What was hard in ${y}` });
    if (PH) { const g = gapIn(photoDays(matching([tag]))); if (g) qs.push(gapQ(g, [tag])); }
    return qs;
  }
  /** Two or more dots: about them together (Berlin › Mom, a trip with someone, 2023 with Anna). */
  function togetherQuestions(tags) {
    const of = (p) => tags.filter((t) => splitTag(t)[0] === p);
    const people = of('person').filter((t) => t !== meTag);
    const places = tags.filter((t) => /^(home|stay|city|country):/.test(t));
    const trips = of('trip');
    const years = of('year');
    const ids = PH ? matching(tags) : [];
    const days = PH ? photoDays(ids) : [];
    const together = days.length ? `${plural(days.length, 'day')} in your photos${days.length > 1 ? `, ${span(days[0], days[days.length - 1])}` : `, ${dayStr(days[0])}`}` : '';
    const qs = [];
    const add = (q) => qs.push({ tags, date: days[0] || undefined, sub: together, ...q });
    const who = people.map((t) => splitTag(t)[1]).join(' and ');
    if (people.length && places.length) add({ key: 'with', q: `What did you and ${who} do in ${labelOf(places[0])}?`, title: `${who} in ${labelOf(places[0])}` });
    else if (people.length && trips.length) add({ key: 'with', q: `What do you remember of ${splitTag(trips[0])[1]} with ${who}?`, title: `${splitTag(trips[0])[1]} with ${who}` });
    else if (people.length && years.length) add({ key: 'with', q: `What was ${splitTag(years[0])[1]} like with ${who}?`, title: `${splitTag(years[0])[1]} with ${who}` });
    else if (people.length >= 2) add({ key: 'with', q: `How do ${who} know each other? What do you remember of you all together?`, title: who });
    else add({ key: 'with', q: `What connects ${tags.map(labelOf).join(' and ')} for you?`, title: tags.map(labelOf).join(' and ') });
    if (people.length) add({ key: 'moment', q: `What is a moment from then you’d like to keep?`, title: `A moment: ${tags.map(labelOf).join(', ')}` });
    const b = busyQ(ids, 6, tags);
    if (b) qs.push(b);
    const ph = photoQ(ids.filter((i) => PH.photos[i][0] !== b?.day), tags);
    if (ph) qs.push(ph);
    return qs;
  }
  /** The questions about a selection (and a day, if the photo panel shows one), in the order they're asked. */
  function memoryQuestions(tags, day) {
    const key = `${PH ? `${PH.faceVersion}|${hiddenNow.size}` : 'none'}|${serverOk}|${tags.join('\n')}|${day || ''}`;
    if (STORY.memo && STORY.memo.key === key) return STORY.memo.qs;
    let qs = [];
    if (day) {
      const ids = PH ? photosOfDay(day, tags) : [];
      qs.push({ key: `day:${day}`, q: `What happened on ${dayStr(day)}?`, title: dayStr(day), tags, date: day, photos: ids.length ? 'day' : '', day });
      if (ids.length) { const p = photoQ(ids, tags); if (p) qs.push(p); }
    } else if (tags.length === 1) {
      const [p, v] = splitTag(tags[0]);
      const ch = chapterOfTag(tags[0]);
      if (ch) qs = chapterQuestions(chapters().indexOf(ch));
      else if (p === 'home') staysOf.get(Number(v)).forEach((s) => { qs = qs.concat(chapterQuestions(chapters().indexOf(s)).map((q) => ({ ...q, tags: [tags[0], ...q.tags.slice(1)] }))); });
      else if (p === 'trip') qs = tripQuestions(v);
      else if (p === 'person') qs = personQuestions(v);
      else if (p === 'city') qs = placeQuestions(Number(v));
      else if (p === 'country') qs = countryQuestions(v);
      else if (p === 'year') qs = yearQuestions(v);
      else if (p === 'act') qs.push({ key: `act:${qslug(v)}`, q: `Tell me about “${v}” in your life: when, where, and with whom?`, title: v, tags });
    } else if (tags.length > 1) qs = togetherQuestions(tags);
    const seen = new Set();
    qs = qs.filter((q) => !seen.has(q.key) && seen.add(q.key));
    STORY.memo = { key, qs };
    return qs;
  }

  // ---- the writing box, at the top of the photo panel
  const REC = {
    open: false, sel: null, key: '', tags: [], at: 0, free: false, title: '', date: '', dateOwn: false,
    drafts: new Map(), extra: new Map(), msg: '', msgKind: '', msgTimer: 0, consent: false, ai: '', aiMsg: '',
    rec: null, hearing: false, saveAfter: false, state: '', stateKind: '', want: false, removed: new Set(),
  };
  const recKey = (sel) => `${(sel.tags || []).join('\n')}|${sel.day || ''}`;
  /** Already answered: a memory with this question's title that goes with its dots. */
  const answered = (q) => !!q.title && NOTES.list.some((n) => n.title === q.title && (q.tags || []).every((t) => NOTES.hasOf.get(n.id)?.has(t)));
  /** The questions still open, with the ones Claude asked (this time) at the front. */
  function recQuestions() {
    const qs = memoryQuestions(REC.tags, REC.sel?.day).filter((q) => !answered(q));
    return [...(REC.extra.get(REC.key) || []).filter((q) => !answered(q)), ...qs];
  }
  function recQuestion() {
    if (REC.free) return null;
    const qs = recQuestions();
    if (!qs.length) return null;
    REC.at = Math.max(0, Math.min(REC.at, qs.length - 1));
    return qs[REC.at];
  }
  /** The date a memory gets unless you pick one: its question's, the day shown, or the first day in the panel. */
  function recDay(q) {
    if (REC.dateOwn && REC.date) return REC.date;
    if (q?.date) return q.date;
    if (REC.sel?.day) return REC.sel.day;
    if (drawerIds.length && PH) return PH.photos[drawerIds[0]][0];
    const ch = REC.tags.length === 1 && chapterOfTag(REC.tags[0]);
    return ch ? ch.start : localDay();
  }
  /** Open the writing box for what the photo panel shows. Text you were writing comes along to a new selection. */
  function recOpen(sel, focus = true) {
    const key = recKey(sel);
    const box = $('mr-text');
    const carry = REC.open && key !== REC.key && box && box.value.trim() ? box.value : null;
    if (key !== REC.key) {
      if (REC.open) { recDraft(); if (carry != null) REC.drafts.delete(REC.key); }
      REC.removed = new Set();
      REC.at = 0;
      REC.free = false;
      REC.dateOwn = false;
      REC.consent = false;
      REC.aiMsg = '';
      REC.msg = '';
    }
    REC.key = key;
    REC.sel = sel;
    REC.tags = [...(sel.tags || [])];
    REC.open = true;
    if (carry != null) REC.drafts.set(key, { text: carry, title: REC.drafts.get(key)?.title || '' });
    if (!STORY.loaded) loadStory().then(() => { if (REC.open) recRender(); });  // whether Claude's questions are on
    if (!STORY.speechP) speechInfo().then(() => { if (REC.open) recLang(); });
    recRender();
    if (focus) $('mr-text')?.focus({ preventScroll: true });
  }
  function recHide() {
    if (!REC.open) return;
    recDraft();
    if (REC.rec) recStop(true);  // what you were saying still lands in its draft
    REC.open = false;
    $('mem-rec').hidden = true;
    $('mem-rec').replaceChildren();
    document.querySelector('.note-rec')?.setAttribute('aria-pressed', 'false');
  }
  /** What you've typed so far stays with its selection until you save it (in this window). */
  function recDraft() {
    const t = $('mr-text');
    if (!t || !REC.key) return;
    const title = $('mr-title')?.value || '';
    if (t.value.trim() || title.trim()) REC.drafts.set(REC.key, { text: t.value, title });
    else REC.drafts.delete(REC.key);
  }
  /** "Record memories" next to the selection: its photo panel, with the writing box open. */
  function recordSelection() {
    if (!state.path.length) return;
    if (!$('drawer').hidden && drawerSel && drawerMode === 'path' && (drawerSel.tags || []).join('\n') === state.path.join('\n')) { recOpen(drawerSel); return; }
    REC.want = true;
    openPhotos();
  }
  function recPhotos(q) {
    if (!q || !PH || serverOk !== true) return [];
    const ok = (l) => l.filter((i) => !hiddenNow.has(i));
    if (q.photos === 'one') return [{ i: q.photo }];
    if (q.photos === 'gap') {
      const before = ok(PH.photos.reduce((a, r, i) => (r[0] === q.gap.a ? a.concat(i) : a), []));
      const after = ok(PH.photos.reduce((a, r, i) => (r[0] === q.gap.b ? a.concat(i) : a), []));
      return [before.length && { i: before[before.length - 1], cap: `Before: ${dayStr(q.gap.a)}` }, after.length && { i: after[0], cap: `After: ${dayStr(q.gap.b)}` }].filter(Boolean);
    }
    if (q.photos === 'day') {
      const ids = ok(PH.photos.reduce((a, r, i) => (r[0] === q.day ? a.concat(i) : a), []));
      return [0, 0.5, 0.99].map((f) => ids[Math.floor(f * (ids.length - 1))]).filter((i, j, l) => i != null && l.indexOf(i) === j).map((i) => ({ i }));
    }
    return [];
  }
  function recRender() {
    const host = $('mem-rec');
    if (!REC.open || !REC.sel) { host.hidden = true; return; }
    const again = () => { if (REC.open) recRender(); };
    if (!PH) photoData().then(again, () => {});
    if (serverOk == null) checkServer().then(again);
    const focus = document.activeElement && host.contains(document.activeElement) ? document.activeElement.id : '';
    const selRange = focus === 'mr-text' || focus === 'mr-title' ? [document.activeElement.selectionStart, document.activeElement.selectionEnd] : null;
    const text = $('mr-text') && host.dataset.key === REC.key ? $('mr-text').value : REC.drafts.get(REC.key)?.text || '';
    const titleVal = $('mr-title') && host.dataset.key === REC.key ? $('mr-title').value : REC.drafts.get(REC.key)?.title || '';
    host.dataset.key = REC.key;
    const qs = recQuestions();
    const q = recQuestion();
    const i = q ? qs.indexOf(q) : -1;
    const ph = recPhotos(q);
    const chips = REC.tags.map((t) => `<span class="nd-chip"><span class="nd-go"><i class="dot ${kindOf(t)}"></i>${esc(labelOf(t))}</span>`
      + `<button type="button" class="nd-x" data-mr-x="${esc(t)}" title="Don’t link this memory to ${esc(labelOf(t))}" aria-label="Take ${esc(labelOf(t))} out">×</button></span>`).join('');
    let claude = '';
    if (!chatOff) {
      if (claudeOn()) claude = `<button type="button" class="mm-link" data-mr="ask"${REC.ai ? ' disabled' : ''}>${REC.ai === 'ask' ? `${esc(AIName())} is thinking of a question…` : `Ask me something else (${esc(aiName())})`}</button>`;
      else if (!REC.consent) claude = `<button type="button" class="mm-link" data-mr="claude-why">More questions from ${esc(aiName())}…</button>`;
    }
    const ai = esc(aiName());
    const consent = REC.consent && !claudeOn() ? `<div class="mm-consent mr-consent"><p><b>Questions from ${ai}.</b> `
      + (aiLocal() ? `${esc(AIName())} is an AI model that runs on this computer. It can think of follow-up questions, and names and drafts for your chapters. `
        + 'To do that it reads what you’re recording about (its place and dates, its longer trips, the names of the people most in its photos) and the memories you wrote about it. Nothing leaves this computer. '
        : `${esc(AIName())} is an AI model at ${esc(chatStatus?.company || 'its provider')}. It can think of follow-up questions, and names and drafts for your chapters. `
        + 'To do that it reads, over the internet, what you’re recording about (its place and dates, its longer trips, the names of the people most in its photos) and the memories you wrote about it. '
        + 'Your photos and recordings are never sent. ')
      + 'The other questions work without it, and you can turn it off again here.</p>'
      + `<div class="mm-row"><button type="button" class="mr-btn primary" data-mr="claude-on">Turn on questions from ${ai}</button><button type="button" class="mr-btn" data-mr="claude-no">Not now</button></div></div>` : '';
    const nav = qs.length ? `<div class="mr-nav"><button type="button" class="mr-arrow" data-mr="prev" aria-label="Previous question"${q && i > 0 ? '' : REC.free ? '' : ' disabled'}>‹</button>`
      + `<span>${q ? `${i + 1} of ${qs.length}` : 'No question'}</span><button type="button" class="mr-arrow" data-mr="next" aria-label="Next question"${(q && i < qs.length - 1) || REC.free ? '' : ' disabled'}>›</button>`
      + `${q ? '<button type="button" class="mm-link" data-mr="free">Write without a question</button>' : ''}${claude}</div>` : (claude ? `<div class="mr-nav">${claude}</div>` : '');
    const qCard = q ? `<div class="mr-q">${ph.length ? `<div class="mr-photos">${ph.map((x) => `<figure><button type="button" data-mr-photo="${x.i}" aria-label="See it larger">`
        + `<img src="${photoUrl(x.i, 'thumb')}" alt="" decoding="async"></button>${x.cap ? `<figcaption>${esc(x.cap)}</figcaption>` : ''}</figure>`).join('')}</div>` : ''}`
      + `<p class="mr-ask" id="mr-ask">${q.kind === 'ai' ? `<span class="mr-from">${esc(AIName())} asks</span>` : ''}${esc(q.q)}</p>${q.sub ? `<p class="mr-sub">${esc(q.sub)}</p>` : ''}</div>`
      : `<input type="text" id="mr-title" class="mr-title" maxlength="200" autocomplete="off" placeholder="Title (optional)" aria-label="Title" value="${esc(titleVal)}">`;
    const empty = !qs.length && !REC.extra.get(REC.key)?.length ? `<p class="mr-sub">${memoryQuestions(REC.tags, REC.sel.day).length ? 'You’ve answered every question about this. Write anything else you remember.' : 'Write what you remember about this.'}</p>` : '';
    const down = NOTES.down ? `<p class="mm-state bad">${NOTES.down === 'old' ? 'To save memories, restart serve.py (Ctrl-C in its Terminal window, then python3 serve.py) and reload.' : 'Memories are saved by serve.py: open Life Atlas with python3 serve.py.'}</p>` : '';
    host.innerHTML = `<div class="mr-head"><h3>Record a memory</h3><button type="button" class="mr-close" data-mr="close" title="Close (what you wrote stays here for later)" aria-label="Close">×</button></div>`
      + `<div class="mr-dots">${chips || '<span class="mr-none">Not linked to a dot</span>'}<input type="text" class="nd-add mr-add" id="mr-add" list="nd-list" placeholder="+ Link a person, place…" aria-label="Link this memory to a person, place, trip…" autocomplete="off"></div>`
      + qCard + empty + nav + consent
      + `${REC.aiMsg ? `<p class="mm-state bad">${esc(REC.aiMsg)}</p>` : ''}`
      + `<textarea id="mr-text" class="mr-text" rows="4" maxlength="20000" placeholder="${q ? 'A sentence or two is enough. Or click Speak and just talk.' : 'What do you remember? Type, or click Speak and just talk.'}" ${q ? 'aria-labelledby="mr-ask"' : 'aria-label="Your memory"'}></textarea>`
      + '<div class="mr-row"><button type="button" class="mm-speak mr-speak" id="mr-speak"></button>'
      + `<label class="mr-when">When <input type="date" id="mr-date" required value="${esc(recDay(q))}" aria-label="When was this?"></label><span class="mm-grow"></span>`
      + `<button type="button" class="mr-btn primary" data-mr="save" title="Save it (⌘ Enter)">Save memory</button>`
      + '<span class="mm-state" id="mr-state" aria-live="polite"></span></div>'
      + `<div class="mr-foot"><span class="mr-msg ${REC.msgKind}" id="mr-msg" aria-live="polite">${esc(REC.msg)}</span>`
      + `${claudeOn() ? `<button type="button" class="mm-link" data-mr="claude-off">Turn off ${esc(aiName())}</button>` : ''}`
      + '<label class="mm-lang" id="mr-lang-wrap" hidden>Speaking <select id="mr-lang" aria-label="Language you speak in"></select></label></div>' + down;
    host.hidden = false;
    document.querySelector('.note-rec')?.setAttribute('aria-pressed', 'true');
    const box = $('mr-text');
    box.value = text;
    sizeText(box);
    dotList();
    speakButton();
    recState(REC.state, REC.stateKind);
    recLang();
    if (focus && $(focus)) {
      $(focus).focus({ preventScroll: true });
      if (selRange) try { $(focus).setSelectionRange(...selRange); } catch (e) { /* fine */ }
    }
  }
  function recState(text, kind = '') {
    REC.state = text;
    REC.stateKind = kind;
    const s = $('mr-state');
    if (s) { s.textContent = text; s.className = `mm-state${kind ? ` ${kind}` : ''}`; }
  }
  function recMsg(text, kind = '') {
    clearTimeout(REC.msgTimer);
    REC.msg = text;
    REC.msgKind = kind;
    const m = $('mr-msg');
    if (m) { m.textContent = text; m.className = `mr-msg ${kind}`; }
    if (kind === 'ok') REC.msgTimer = setTimeout(() => recMsg(''), 6000);
  }
  function recGo(at, free) {
    recDraft();
    REC.at = at;
    REC.free = !!free;
    if (!REC.dateOwn) REC.date = '';
    REC.aiMsg = '';
    recRender();
    $('mr-text')?.focus({ preventScroll: true });
  }
  function recSave() {
    if (REC.rec) { REC.saveAfter = true; recStop(true); return; }
    if (REC.hearing) { REC.saveAfter = true; recState('Writing down what you said… then saving.'); return; }
    const box = $('mr-text');
    const text = (box?.value || '').trim();
    if (!text) { recMsg('Write or say something first.', 'bad'); box?.focus(); return; }
    if (!notesOn()) { recMsg(NOTES.down === 'old' ? 'Not saved: restart serve.py to save memories.' : 'Not saved: open Life Atlas with python3 serve.py.', 'bad'); return; }
    const q = recQuestion();
    const day = /^\d{4}-\d{2}-\d{2}$/.test($('mr-date')?.value || '') ? $('mr-date').value : recDay(q);
    const tags = [...new Set([...REC.tags, ...(q ? (q.tags || []).filter((t) => !REC.removed.has(t)) : [])])].filter(validTag);
    const title = q ? q.title : ($('mr-title')?.value || '').trim();
    const n = { id: noteId(), title, text: box.value.replace(/\s+$/, ''), date: day, dots: tags.map(dotFor), created: '', updated: '' };
    box.value = '';  // before the box is drawn again (with the next question)
    if ($('mr-title')) $('mr-title').value = '';
    REC.drafts.delete(REC.key);
    NOTES.list.push(n);
    NOTES.keep.add(n.id);
    resolveNotes();
    saveNote(n, true);
    REC.free = false;
    REC.dateOwn = false;
    REC.date = '';
    REC.tags = [...(REC.sel.tags || [])];  // dots you added or took out were for that memory
    REC.removed = new Set();
    if (NOTES.pane === 'photos') setPane('all', true);
    notesChanged(true);
    REC.msg = `Saved${tags.length ? `, linked to ${tags.map(labelOf).join(', ')}` : ''}. It’s with the photos below and in Review.`;
    REC.msgKind = 'ok';
    recRender();
    recMsg(REC.msg, 'ok');
    $('mr-text')?.focus({ preventScroll: true });
  }

  // ---- what Claude may see (only after you turned it on): what you're recording about, and what you wrote about it
  function chapterPayload(p) {
    const c = storyOf(p) || {};
    const facts = [`Lived there ${duration(p.days)}, ${plural(p.tripIds.length, 'trip')} from there`];
    const ppl = (p.people || []).filter((x) => x[0] !== ME).slice(0, 6).map((x) => x[0]);
    if (ppl.length) facts.push(`Most in the photos then: ${ppl.join(', ')}`);
    const trips = D.trips.filter((t) => t.periodId === p.id && t.days > 1).sort((a, b) => b.days - a.days).slice(0, 5);
    if (trips.length) facts.push(`Longer trips: ${trips.map((t) => `${t.name} (${month(t.start)}, ${duration(t.days)})`).join('; ')}`);
    return { what: 'Chapter', place: pfull(p.placeId), start: p.start, end: p.end, title: c.title || '', text: c.text || '', facts };
  }
  const WHAT = { home: 'Chapter', stay: 'Chapter', trip: 'Trip', person: 'Person', city: 'Place', country: 'Country', year: 'Year', act: 'Activity' };
  function selectionPayload(tags, day) {
    const ch = tags.length === 1 && !day ? chapterOfTag(tags[0]) : null;
    if (ch) return chapterPayload(ch);
    const ids = PH ? (day ? photosOfDay(day, tags) : matching(tags)) : [];
    const a = ids.length ? PH.photos[ids[0]][0] : day || '';
    const b = ids.length ? PH.photos[ids[ids.length - 1]][0] : a;
    const facts = [];
    if (ids.length) facts.push(`${plural(ids.length, 'photo')} on ${plural(photoDays(ids).length, 'day')}`);
    const who = new Map();
    const trips = new Map();
    ids.forEach((i) => {
      PH.tags[i].forEach((t) => { if (t.startsWith('person:') && t !== meTag && !tags.includes(t)) who.set(t, (who.get(t) || 0) + 1); });
      const u = PH.units[i];
      if (u.startsWith('trip#')) trips.set(Number(u.slice(5)), 1);
    });
    const ppl = [...who].sort((x, y) => y[1] - x[1]).slice(0, 6).map((x) => splitTag(x[0])[1]);
    if (ppl.length) facts.push(`Most in these photos: ${ppl.join(', ')}`);
    const long = [...trips.keys()].map((id) => tripById.get(id)).filter((t) => t && t.days > 1).sort((x, y) => y.days - x.days).slice(0, 5);
    if (long.length) facts.push(`Longer trips: ${long.map((t) => `${t.name} (${month(t.start)}, ${duration(t.days)})`).join('; ')}`);
    const what = day ? 'Day' : tags.length === 1 ? WHAT[splitTag(tags[0])[0]] || 'Selection' : 'Together';
    return { what, place: day && !tags.length ? dayStr(day) : tags.map(noteLabel).join(' · '), start: a, end: b, title: '', text: '', facts };
  }
  /** The memories that go with a selection, oldest first. */
  function memoriesOf(tags, day) {
    if (!notesOn()) return [];
    return NOTES.list.filter((n) => n.text.trim() && tags.every((t) => NOTES.hasOf.get(n.id)?.has(t)) && (!day || NOTES.dateOf.get(n.id) === day)).sort(byDate);
  }
  const qaOf = (list) => list.slice(-30).map((n) => ({ q: noteTitle(n.id), a: n.text }));
  const claudeOn = () => !chatOff && STORY.data?.memoir.claude === true;
  function askClaude(kind, about, qa) {
    return api('story/ask', { kind, chapter: about, qa, lang: storyLang() })
      .then((j) => { if (j.error) throw new Error(j.error); return j; })
      .catch((e) => { throw new Error(e instanceof TypeError ? 'serve.py isn’t running.' : e.message === '404' ? `Restart serve.py to ask ${aiName()}.` : e.message); });
  }
  function recAsk() {
    if (REC.ai || !REC.sel) return;
    const key = REC.key;
    REC.ai = 'ask';
    REC.aiMsg = '';
    recRender();
    askClaude('question', selectionPayload(REC.tags, REC.sel.day), qaOf(memoriesOf(REC.tags, REC.sel.day))).then((j) => {
      REC.ai = '';
      const text = String(j.question || '').trim();
      if (!text) { REC.aiMsg = `${AIName()} had no question this time.`; recRender(); return; }
      const q = { key: `ai:${Date.now().toString(36)}`, q: text, title: clip(text, 190), kind: 'ai', tags: [...REC.tags] };
      if (!REC.extra.has(key)) REC.extra.set(key, []);
      REC.extra.get(key).unshift(q);
      if (REC.key === key) recGo(0); else recRender();
    }, (e) => { REC.ai = ''; REC.aiMsg = e.message; recRender(); });
  }
  const setClaude = (on) => storyOp({ op: 'memoir', claude: on }).then(() => { REC.consent = false; if (REC.open) recRender(); if (state.view === 'review') renderReview(); },
    () => { if (REC.open) recRender(); });

  // ---- speaking instead of typing: recorded here, written down by the Mac (speech.py), never sent anywhere else
  function speechInfo() {
    if (!STORY.speechP) {
      STORY.speechP = api('speech').then((j) => { STORY.speech = j; }, (e) => {
        STORY.speech = { locales: [], error: e.message === '404' ? 'Restart serve.py to use dictation.' : 'Dictation needs serve.py.' };
      });
    }
    return STORY.speechP;
  }
  /** The computer's own dictation, which types into any text box. */
  const osDictation = () => (/Mac/.test(navigator.platform) ? ' Or use the Mac’s own dictation: click in the text box, press the 🌐 (Fn) key twice, then speak.'
    : /Win/.test(navigator.platform) ? ' Or use Windows’ own dictation: click in the text box and press ⊞ Win + H.' : '');
  const speechLocales = () => (STORY.speech?.locales || []).filter((l) => l.onDevice).map((l) => l.id);
  function storyLang() {
    const list = speechLocales();
    const saved = STORY.data?.memoir.lang;
    if (saved && (!list.length || list.includes(saved))) return saved;
    const want = navigator.language || 'en-US';
    return list.find((l) => l.toLowerCase() === want.toLowerCase()) || list.find((l) => l.slice(0, 2) === want.slice(0, 2)) || list[0] || want;
  }
  const langNames = (() => { try { return new Intl.DisplayNames(['en'], { type: 'language' }); } catch (e) { return null; } })();
  const langName = (id) => { try { return langNames?.of(id) || id; } catch (e) { return id; } };
  function recLang() {
    const wrap = $('mr-lang-wrap');
    const list = speechLocales();
    if (!wrap) return;
    wrap.hidden = list.length < 2;
    const want = storyLang();
    $('mr-lang').innerHTML = list.map((id) => `<option value="${esc(id)}"${id === want ? ' selected' : ''}>${esc(langName(id))}</option>`).join('');
  }
  const MIC_SVG = '<svg viewBox="0 0 16 16" aria-hidden="true"><rect x="5.6" y="1.8" width="4.8" height="8" rx="2.4"></rect><path d="M3.2 7.8a4.8 4.8 0 0 0 9.6 0M8 12.6v1.8"></path></svg>';
  function speakButton() {
    const b = $('mr-speak');
    if (!b) return;
    b.classList.toggle('on', !!REC.rec);
    b.disabled = REC.hearing;
    b.innerHTML = `${REC.rec ? '' : MIC_SVG}<span>${REC.rec ? 'Stop' : 'Speak'}</span>`;
    b.setAttribute('aria-label', REC.rec ? 'Stop recording' : 'Speak your memory');
  }
  async function recStart() {
    if (REC.rec || REC.hearing) return;
    recState('One moment…');
    await speechInfo();
    if (!speechLocales().length) {
      recState(`${STORY.speech?.error || 'This Mac can’t take dictation in any language yet.'}${osDictation()}`, 'bad');
      return;
    }
    if (!navigator.mediaDevices?.getUserMedia) { recState(`This browser can’t record here.${osDictation()}`, 'bad'); return; }
    let stream;
    try {
      stream = await navigator.mediaDevices.getUserMedia({ audio: { channelCount: 1, echoCancellation: true, noiseSuppression: true, autoGainControl: true } });
    } catch (e) {
      recState(e.name === 'NotAllowedError' ? 'The microphone is blocked for this page. Allow it in the browser (next to the address) and in System Settings › Privacy & Security › Microphone, then try again.'
        : 'No microphone found.', 'bad');
      return;
    }
    if (!REC.open) { stream.getTracks().forEach((t) => t.stop()); recState(''); return; }
    const ctx = new (window.AudioContext || window.webkitAudioContext)();
    const src = ctx.createMediaStreamSource(stream);
    const proc = ctx.createScriptProcessor(4096, 1, 1);
    const rec = { stream, ctx, src, proc, chunks: [], t0: Date.now(), key: REC.key, timer: 0 };
    proc.onaudioprocess = (e) => { rec.chunks.push(new Float32Array(e.inputBuffer.getChannelData(0))); };
    src.connect(proc);
    proc.connect(ctx.destination);  // a processor only runs when connected; it plays silence
    REC.rec = rec;
    const tick = () => {
      const s = Math.floor((Date.now() - rec.t0) / 1000);
      if (s >= 180) { recStop(true); return; }  // three minutes at a time
      recState(`Listening… ${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')} · click Stop when you’re done`);
    };
    rec.timer = setInterval(tick, 500);
    tick();
    speakButton();
  }
  /** Mono 16 kHz 16-bit WAV: small, and what the Mac's speech recognizer likes. */
  function toWav(chunks, from, to) {
    const n = chunks.reduce((s, c) => s + c.length, 0);
    const all = new Float32Array(n);
    let o = 0;
    chunks.forEach((c) => { all.set(c, o); o += c.length; });
    const ratio = from / to;
    const m = Math.floor(n / ratio);
    const buf = new ArrayBuffer(44 + m * 2);
    const v = new DataView(buf);
    const w = (at, s) => { for (let i = 0; i < s.length; i++) v.setUint8(at + i, s.charCodeAt(i)); };
    w(0, 'RIFF'); v.setUint32(4, 36 + m * 2, true); w(8, 'WAVE'); w(12, 'fmt ');
    v.setUint32(16, 16, true); v.setUint16(20, 1, true); v.setUint16(22, 1, true); v.setUint32(24, to, true);
    v.setUint32(28, to * 2, true); v.setUint16(32, 2, true); v.setUint16(34, 16, true); w(36, 'data'); v.setUint32(40, m * 2, true);
    for (let i = 0; i < m; i++) {  // each output sample: the average of the input samples it covers
      const a = Math.floor(i * ratio);
      const b = Math.max(a + 1, Math.min(n, Math.floor((i + 1) * ratio)));
      let s = 0;
      for (let j = a; j < b; j++) s += all[j];
      const x = Math.max(-1, Math.min(1, s / (b - a)));
      v.setInt16(44 + i * 2, x < 0 ? x * 0x8000 : x * 0x7fff, true);
    }
    return new Blob([buf], { type: 'audio/wav' });
  }
  function recStop(send) {
    const r = REC.rec;
    if (!r) return;
    REC.rec = null;
    clearInterval(r.timer);
    try { r.proc.disconnect(); r.src.disconnect(); } catch (e) { /* already gone */ }
    r.stream.getTracks().forEach((t) => t.stop());
    const rate = r.ctx.sampleRate;
    r.ctx.close().catch(() => {});
    const secs = r.chunks.reduce((s, c) => s + c.length, 0) / rate;
    if (!send || secs < 0.6) {
      REC.saveAfter = false;
      recState(send ? 'That was very short. Click Speak and talk a little longer.' : '', send ? 'bad' : '');
      speakButton();
      return;
    }
    REC.hearing = true;
    speakButton();
    recState(store.get('dictated', false) ? 'Writing down what you said, on this Mac…'
      : 'Writing down what you said, on this Mac… The first time, macOS may ask whether “Life Atlas dictation” may use Speech Recognition.');
    fetch(`api/transcribe?lang=${encodeURIComponent(storyLang())}`, { method: 'POST', headers: { 'Content-Type': 'audio/wav' }, body: toWav(r.chunks, rate, 16000) })
      .then((res) => res.json().catch(() => ({})).then((j) => { if (!res.ok) throw new Error(j.error || `${res.status}`); return j; }))
      .then((j) => {
        REC.hearing = false;
        store.set('dictated', true);
        const text = String(j.text || '').trim();
        if (!text) { REC.saveAfter = false; recState('Nothing came through. Try again, a little closer to the microphone.', 'bad'); speakButton(); return; }
        const join = (a, b) => { const x = a.replace(/\s+$/, ''); return x ? `${x}${/\n$/.test(a) ? '' : ' '}${b}` : b; };
        const box = $('mr-text');
        if (REC.open && REC.key === r.key && box) {
          box.value = join(box.value, text);
          sizeText(box);
          recDraft();
        } else {  // the box moved on meanwhile: it waits with what you were recording about
          const d = REC.drafts.get(r.key) || { text: '', title: '' };
          REC.drafts.set(r.key, { ...d, text: join(d.text, text) });
          REC.saveAfter = false;
        }
        recState('');
        speakButton();
        if (REC.saveAfter) { REC.saveAfter = false; recSave(); }
      }, (e) => {
        REC.hearing = false;
        REC.saveAfter = false;
        recState(e instanceof TypeError ? 'serve.py isn’t running, so this couldn’t be written down.' : e.message === '404' ? 'Restart serve.py to use dictation.' : e.message, 'bad');
        speakButton();
      });
  }

  // ---- what the writing box's buttons do
  const recHost = $('mem-rec');
  recHost.addEventListener('click', (e) => {
    const big = e.target.closest('.mm-big');
    if (big) { big.remove(); return; }
    const ph = e.target.closest('[data-mr-photo]');
    if (ph) {
      const d = document.createElement('div');
      d.className = 'mm-big';
      d.innerHTML = `<img src="${photoUrl(Number(ph.dataset.mrPhoto), 'large')}" alt=""><span>Click anywhere to close</span>`;
      document.body.append(d);
      d.addEventListener('click', () => d.remove());
      return;
    }
    const x = e.target.closest('[data-mr-x]');
    if (x) { recDraft(); REC.tags = REC.tags.filter((t) => t !== x.dataset.mrX); REC.removed.add(x.dataset.mrX); recRender(); return; }
    if (e.target.closest('#mr-speak')) { if (REC.rec) recStop(true); else recStart(); return; }
    const b = e.target.closest('[data-mr]');
    if (!b || b.disabled) return;
    const act = b.dataset.mr;
    const qs = recQuestions();
    if (act === 'save') recSave();
    else if (act === 'close') recHide();
    else if (act === 'next') recGo(REC.free ? 0 : REC.at + 1);
    else if (act === 'prev') recGo(REC.free ? Math.max(0, qs.length - 1) : REC.at - 1);
    else if (act === 'free') recGo(REC.at, true);
    else if (act === 'ask') recAsk();
    else if (act === 'claude-why') { REC.consent = true; recRender(); }
    else if (act === 'claude-no') { REC.consent = false; recRender(); }
    else if (act === 'claude-on' || act === 'claude-off') setClaude(act === 'claude-on');
  });
  recHost.addEventListener('input', (e) => {
    if (e.target.id === 'mr-text') { sizeText(e.target); recDraft(); }
    else if (e.target.id === 'mr-title') recDraft();
    else if (e.target.id === 'mr-add') recPick(e.target, false);
  });
  recHost.addEventListener('change', (e) => {
    if (e.target.id === 'mr-date' && /^\d{4}-\d{2}-\d{2}$/.test(e.target.value)) { REC.dateOwn = true; REC.date = e.target.value; }
    else if (e.target.id === 'mr-lang') storyOp({ op: 'memoir', lang: e.target.value }).catch(() => {});
  });
  recHost.addEventListener('keydown', (e) => {
    if (e.target.id === 'mr-add' && e.key === 'Enter') { e.preventDefault(); recPick(e.target, true); return; }
    if ((e.target.id === 'mr-text' || e.target.id === 'mr-title') && e.key === 'Enter' && (e.metaKey || e.ctrlKey)) { e.preventDefault(); recSave(); }
  });
  recHost.addEventListener('error', (e) => {  // a photo without a preview (moved or deleted since the build)
    if (e.target.tagName === 'IMG') e.target.closest('figure')?.remove();
  }, true);
  /** "+ Link someone or something": picked from the list (or typed, and Enter). */
  function recPick(inp, enter) {
    const v = inp.value.trim();
    if (!v || !NOTES.dots) return;
    let tag = NOTES.dots.get(v);
    if (!tag && enter) {
      const low = v.toLowerCase();
      const hits = [...NOTES.dots.entries()].filter(([k]) => k.toLowerCase().startsWith(low));
      if (hits.length !== 1) { recMsg(hits.length ? `“${v}” fits ${hits.length} dots: pick one from the list` : `No dot called “${v}”`, 'bad'); return; }
      tag = hits[0][1];
    }
    if (!tag) return;
    recDraft();
    if (!REC.tags.includes(tag)) REC.tags.push(tag);
    REC.removed.delete(tag);
    recRender();
    $('mr-add')?.focus();
  }

  // ---- in Review: the memories that go with what's reviewed, and a chapter's name and words
  const paras = (s) => s.trim().split(/\n+/).filter((l) => l.trim()).map((l) => `<p>${esc(l)}</p>`).join('');
  function reviewMemories(path) {
    if (!notesOn()) return NOTES.down ? '' : '<p class="rv-note">Loading your memories…</p>';
    const list = memoriesOf(path);
    const shown = list.slice(0, 24);
    const cards = shown.map((n) => {
      const tags = (NOTES.tagsOf.get(n.id) || []).filter((t) => !path.includes(t));
      const text = n.text.trim();
      const long = text.length > 900;
      return `<article class="rv-mem"><div class="rv-mem-head"><b>${esc(noteTitle(n.id))}</b><span>${dayStr(NOTES.dateOf.get(n.id))}</span></div>`
        + `<div class="rv-mem-text">${paras(long ? clip(text, 900) : text)}</div>`
        + `<div class="rv-mem-foot">${tags.slice(0, 5).map((t) => `<button type="button" class="rv-mem-dot" data-rv="add:${esc(t)}" title="Narrow the review to ${esc(labelOf(t))}"><i class="dot ${kindOf(t)}"></i>${esc(labelOf(t))}</button>`).join('')}`
        + `<button type="button" class="rv-link" data-note-open="${n.id}">${long ? 'Read all of it, with its photos' : 'Show with its photos'}</button></div></article>`;
    }).join('');
    return `<div class="rv-mems">${cards || `<p class="rv-mem-empty">Nothing written about this yet. <b>Record memories</b> asks a few questions made from these photos: type, or just speak.</p>`}</div>`
      + (list.length > shown.length ? `<p class="rv-note">${plural(list.length - shown.length, 'more memory', 'more memories')}: <button type="button" class="rv-link" data-rv-mems>see them all with the photos</button></p>` : '');
  }
  /** A chapter's name and a few sentences, written right in its Review. */
  function reviewWords(p) {
    if (!STORY.loaded) { loadStory().then(() => { if (state.view === 'review') renderReview(); }); return ''; }
    if (STORY.down) return '';
    const c = storyOf(p) || {};
    const k = chapters().indexOf(p);
    const claude = claudeOn();
    const titles = STORY.titles && STORY.titlesFor === String(p.id) ? STORY.titles : null;
    return `<div class="rv-words"><input type="text" class="rv-ch-title" data-rv-field="title" data-ch="${k}" maxlength="200" value="${esc(c.title || '')}" placeholder="Name this chapter…" aria-label="Name of this chapter">`
      + `<textarea class="rv-ch-text" data-rv-field="text" data-ch="${k}" rows="2" maxlength="20000" placeholder="A few sentences about this time, in your own words…" aria-label="About this chapter">${esc(c.text || '')}</textarea>`
      + (claude ? `<div class="rv-words-ai">${titles ? titles.map((t) => `<button type="button" class="mm-chip rv-title-pick" data-title-pick="${esc(t)}" data-ch="${k}">${esc(t)}</button>`).join('') : ''}`
        + `<button type="button" class="mm-link" data-rv-ai="titles" data-ch="${k}"${STORY.ai ? ' disabled' : ''}>${STORY.ai === 'titles' ? `${esc(AIName())} is thinking…` : titles ? 'Other names' : `Name ideas (${esc(aiName())})`}</button>`
        + `<button type="button" class="mm-link" data-rv-ai="draft" data-ch="${k}"${STORY.ai ? ' disabled' : ''}>${STORY.ai === 'draft' ? `${esc(AIName())} is writing…` : `Draft it from my memories (${esc(aiName())})`}</button></div>` : '')
      + '<p class="story-msg rv-words-msg" hidden></p></div>';
  }
  function wordsFlush(k) {
    const key = `ch:${k}`;
    clearTimeout(STORY.timers.get(key));
    STORY.timers.delete(key);
    const host = $('stats-view');
    const p = chapters()[k];
    const t = host.querySelector(`[data-rv-field="title"][data-ch="${k}"]`);
    const x = host.querySelector(`[data-rv-field="text"][data-ch="${k}"]`);
    if (p && t && x && STORY.data) saveChapter(p, { title: t.value.trim(), text: x.value.replace(/\s+$/, '') }).catch(() => {});
  }
  const storyFlushAll = () => [...STORY.timers.keys()].forEach((key) => wordsFlush(Number(key.slice(3))));
  addEventListener('pagehide', storyFlushAll);
  function wordsAI(kind, k, b) {
    const p = chapters()[k];
    if (!p || STORY.ai) return;
    storyFlushAll();
    STORY.ai = kind;
    b.disabled = true;
    b.textContent = kind === 'titles' ? `${AIName()} is thinking…` : `${AIName()} is writing…`;
    const qa = qaOf(memoriesOf([chapterTag(p)]));
    askClaude(kind, chapterPayload(p), qa).then((j) => {
      STORY.ai = '';
      if (kind === 'titles') {
        STORY.titles = (Array.isArray(j.titles) ? j.titles : []).map((t) => String(t).trim()).filter(Boolean).slice(0, 4);
        STORY.titlesFor = String(p.id);
        renderReview();
        return;
      }
      const text = String(j.text || '').trim();
      const box = $('stats-view').querySelector(`[data-rv-field="text"][data-ch="${k}"]`);
      if (box && text) {
        const old = box.value.trim();
        box.value = old ? `${old}\n\n${text}` : text;
        box.dispatchEvent(new Event('input', { bubbles: true }));  // saved like your own typing: change or delete anything
      }
      renderReview();
    }, (e) => {
      STORY.ai = '';
      renderReview();
      const m = $('stats-view').querySelector('.rv-words-msg');
      if (m) { m.textContent = e.message; m.hidden = false; }
    });
  }

  // ---- your story as a book: the chapters, their names and words, and every memory, by date
  function printBook() {
    storyFlushAll();
    const go2 = () => {
      const ch = chapters();
      const pics = PH && serverOk === true;
      const data = PH ? homeData() : null;
      const title = STORY.data?.title || (ME ? `${ME}’s story` : 'My story');
      const used = new Set();
      const memHtml = (n) => `<div class="bk-mem"><h3>${esc(noteTitle(n.id))}</h3><p class="bk-date">${dayStr(NOTES.dateOf.get(n.id))}</p>${paras(n.text)}</div>`;
      const body = ch.map((p, k) => {
        const c = storyOf(p) || {};
        const mems = notesOn() ? (NOTES.byTag.get(`stay:${p.id}`) || []).filter((n) => n.text.trim() && !used.has(n.id)) : [];
        mems.forEach((n) => used.add(n.id));
        const photos = pics ? (data.per.get(p.id)?.covers || []).slice(0, 3) : [];
        return `<section class="bk-ch"><p class="bk-kicker">Chapter ${k + 1} · ${esc(pfull(p.placeId))} · ${span(p.start, p.end)}</p><h2>${esc(c.title || pname(p.placeId))}</h2>`
          + (photos.length ? `<div class="bk-photos n${photos.length}">${photos.map((i) => `<img src="${photoUrl(i, 'large')}" alt="">`).join('')}</div>` : '')
          + `${c.text ? `<div class="bk-text">${paras(c.text)}</div>` : ''}${mems.map(memHtml).join('')}</section>`;
      }).join('');
      const rest = notesOn() ? NOTES.list.filter((n) => n.text.trim() && !used.has(n.id)).sort(byDate) : [];
      const book = $('book');
      book.innerHTML = `<header class="bk-cover"><h1>${esc(title)}</h1><p>${D.range[0].slice(0, 4)}–${D.range[1].slice(0, 4)}</p></header>`
        + `<ol class="bk-toc">${ch.map((p) => `<li><span>${esc(chapterName(p) || pname(p.placeId))}</span><em>${span(p.start, p.end)}</em></li>`).join('')}</ol>`
        + body + (rest.length ? `<section class="bk-ch"><h2>More memories</h2>${rest.map(memHtml).join('')}</section>` : '');
      const imgs = [...book.querySelectorAll('img')];
      const btn = $('stats-view').querySelector('[data-book]');
      if (btn) btn.textContent = imgs.length ? 'Getting the photos ready…' : 'Print as a book';
      Promise.race([Promise.all(imgs.map((im) => im.decode().catch(() => {}))), new Promise((r) => setTimeout(r, 20000))]).then(() => {
        if (btn) btn.textContent = 'Print as a book';
        let pg = $('sy-page');
        if (!pg) { pg = document.createElement('style'); pg.id = 'sy-page'; document.head.append(pg); }
        pg.textContent = '@page { size: A4 portrait; margin: 18mm 17mm 20mm; }';  // the poster prints on A3
        document.body.classList.add('book-print');
        window.print();
      });
    };
    Promise.all([loadStory(), photoData().catch(() => {}), checkServer()]).then(go2);
  }
  addEventListener('afterprint', () => { $('sy-page')?.remove(); document.body.classList.remove('book-print'); $('book').replaceChildren(); });

  // ------------------------------------------------------------ main
  const LEGEND = '<span class="key"><i class="swatch-arc"></i>Trip, as high as it went far</span><span class="key"><i class="swatch-line"></i>Where you lived</span>'
    + '<span class="key"><i class="swatch-badge">1</i>Move</span><span class="key"><i class="swatch-tick"></i>Day in photos</span><span class="key"><i class="swatch-squeeze"></i>Quiet months, squeezed</span>';
  const MOVE_HINT = 'Drag dots to move them · Scroll to zoom · Drag the background to pan';
  function render() {
    tip.hidden = true;
    const graphMode = state.view === 'map';
    const globeMode = state.view === 'globe';
    document.body.classList.toggle('graph-mode', graphMode);
    const reviewMode = state.view === 'review';
    const homeMode = state.view === 'home';
    if (graphMode || homeMode) baseView = state.view;
    $('btn-review').setAttribute('aria-pressed', String(reviewMode));
    storyFlushAll();  // a chapter's name and words, written in its Review
    document.body.classList.toggle('timeline-mode', state.view === 'timeline');
    document.body.classList.toggle('stats-mode', reviewMode);  // the review's page frame (once the Stats page's)
    document.body.classList.toggle('home-mode', homeMode);
    document.body.classList.toggle('globe-mode', globeMode);
    $('btn-home').setAttribute('aria-pressed', String(homeMode));
    if (state.view !== chatView && !chatNav && !chatBusy) chat.folded = true;  // you moved on: the old conversation folds away
    chatView = state.view;
    chatNav = false;
    placeChat();
    svg.toggleAttribute('hidden', !graphMode);  // SVG elements have no .hidden property
    $('timeline-view').hidden = state.view !== 'timeline';
    $('stats-view').hidden = !reviewMode;
    $('home-view').hidden = !homeMode;
    $('btn-graph').setAttribute('aria-pressed', String(graphMode));
    $('globe-view').hidden = !globeMode;
    if (!globeMode) $('replay').hidden = true;
    $('btn-timeline').setAttribute('aria-pressed', String(state.view === 'timeline'));
    $('btn-globe').setAttribute('aria-pressed', String(globeMode));
    $('btn-settings').setAttribute('aria-disabled', String(!graphMode));
    $('btn-settings').title = graphMode ? 'Graph settings' : 'Graph settings (in the graph view)';
    syncFit();
    renderHead();
    if (!graphMode) { stopSim(); sim.key = null; }
    if (state.view === 'timeline') {
      stopSim();
      sim.key = null;
      $('hint').innerHTML = `${LEGEND} · Scroll to zoom · Drag to pan · Click a stay or a year to zoom in, a trip or a photo to see it`;
      renderTimeline();
      tlFollow();
      if (!PH && (state.path.length || state.cmp)) {  // light up the selection's trips (and zoom to its photos) once the photo index is in
        const want = location.hash;
        photoData().then(() => { if (location.hash === want) { renderHead(); renderTimeline(); tlFollow(); } }, () => {});
      }
      return;
    }
    TL.zoomKey = null;  // you left the timeline: it zooms to the selection again when you're back
    if (reviewMode) {
      stopSim();
      sim.key = null;
      $('hint').textContent = state.path.length ? 'Click a place, a person or a first to narrow the review · a trip or a photo to see it'
        : 'Click a record, a bar, a chapter or a year for its own review · Table shows the numbers behind a chart';
      renderReview();
      return;
    }
    if (homeMode) {
      stopSim();
      sim.key = null;
      renderHome();
      return;
    }
    // the globe needs the photo index to know where people, trips and activities were
    const needsPhotos = state.path.length > 0 || state.main !== 'home' || (globeMode && shownKinds('map').size > 0);
    if (needsPhotos && !PH) {
      const want = location.hash;
      photoData().then(() => { if (location.hash === want) render(); }, () => {
        sim.emptyText = 'This view needs web/photos.js: run python3 pipeline/build.py again, then reload.';
        if (globeMode) renderGlobe('missing', { nodes: [], links: [], empty: sim.emptyText });
        else setGraph('missing', { nodes: [], links: [] });
      });
      return;
    }
    let spec;
    let key;
    if (state.path.length) {
      spec = pathSpec();
      key = 'path';
      $('hint').textContent = `Click a dot to narrow the selection · Click an earlier step to go back · Esc steps back · ${MOVE_HINT}`;
    } else {
      spec = state.main === 'home' ? homeSpec() : mainSpec(state.main);
      key = `main:${state.main}`;
      $('hint').textContent = `Click a dot to select it and see its photos · ${MOVE_HINT}`;
    }
    renderShowPanel(spec.counts || {});
    if (globeMode) {
      $('hint').textContent = `${state.path.length ? 'Click a dot to narrow the selection · Esc steps back' : 'Click a dot to select it and see its photos'} · `
        + 'Drag to turn the globe · Scroll to zoom · Double-click to fit';
      renderGlobe(key, spec);
      return;
    }
    sim.emptyText = spec.empty || null;
    setGraph(key, spec);
  }

  applyDisplay();
  applyView();
  renderSettings();
  renderTitle();
  render();
  photoData().then(() => {  // load the photo index early: selections and the replay need it
    if (state.view === 'globe' && !RP.on) { rpRefresh(); layoutGlobe(); scheduleGlobe(); }
  }, () => {});
  loadNotes();

  let resizeTimer = null;
  let lastSize = [innerWidth, innerHeight];
  addEventListener('resize', () => {
    clearTimeout(resizeTimer);
    resizeTimer = setTimeout(() => {
      if (state.view === 'timeline') renderTimeline();
      else if (state.view === 'review') renderReview();
      else if (state.view === 'home') fitStrip($('home-view'));
      else if (state.view === 'globe') { RP.cardH = 0; layoutGlobe(); drawGlobe(); rpStrip(); }
      else if (fitted) fitView(sim.nodes, false);
      else {  // keep whatever was in the middle in the middle
        view.x += (innerWidth - lastSize[0]) / 2;
        view.y += (innerHeight - lastSize[1]) / 2;
        applyView();
      }
      lastSize = [innerWidth, innerHeight];
    }, 150);
  });
})();

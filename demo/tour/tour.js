/* Life Atlas, the online demo: stands in for the server (demo photos, chat answers) and plays a guided tour.
   Loaded before app.js by the page demo/build_site.py writes. ?tour=auto starts the tour at once; ?video also hides
   its controls, for recording, and ?clean its captions too (for the website's clips). */
(() => {
  'use strict';
  const DEMO = window.LIFE_ATLAS_DEMO;
  const REPO = 'https://github.com/LeonAckermann/life-atlas';
  const params = new URLSearchParams(location.search);
  const VIDEO = params.has('video');
  const AUTO = VIDEO || params.get('tour') === 'auto';
  const CLEAN = params.has('clean');
  const ALONE = window.top === window;  // opened on its own, not over the website: link back to it
  const SITE = ALONE ? '<a href="../">About Life Atlas</a>' : '';
  window.__tourLog = [];  // when each step started (performance.now()), for demo/record_tour.py --clips

  // Every visit starts fresh: no chat, layout or memories from the last one (the light/dark choice stays).
  try {
    Object.keys(localStorage).filter((k) => k.startsWith('life-atlas:') && k !== 'life-atlas:theme').forEach((k) => localStorage.removeItem(k));
    Object.keys(sessionStorage).filter((k) => k.startsWith('life-atlas:')).forEach((k) => sessionStorage.removeItem(k));
    localStorage.setItem('life-atlas:chat-consent:demo', 'true');  // nothing is sent anywhere: no "Before you start"
  } catch (e) { /* storage off */ }

  // ---------------------------------------------------------------- demo photos (as serve.py draws them)
  const SCENES = {
    'Skiing & snow': [205, 'M0,70 L30,38 L48,55 L70,25 L100,62 L100,100 L0,100z'],
    'Hiking & mountains': [130, 'M0,72 L25,45 L40,58 L65,30 L100,66 L100,100 L0,100z'],
    'Beach & sea': [190, 'M0,70 Q25,64 50,70 T100,70 L100,100 L0,100z'],
    'Water & boats': [200, 'M0,72 Q25,66 50,72 T100,72 L100,100 L0,100z'],
    Nature: [110, 'M0,75 Q20,55 40,72 Q60,50 80,70 Q90,62 100,68 L100,100 L0,100z'],
    'City & sights': [35, 'M0,100 L0,60 H12 V45 H22 V62 H34 V38 H44 V58 H58 V50 H70 V30 H78 V60 H90 V48 H100 V100z'],
    'Food & drinks': [20, 'M20,70 H80 Q80,88 50,88 Q20,88 20,70z'],
    'Parties & celebrations': [300, 'M50,30 L54,44 L68,44 L57,52 L61,66 L50,58 L39,66 L43,52 L32,44 L46,44z'],
    'Concerts & shows': [270, 'M10,100 L30,55 L50,100 M40,100 L60,50 L80,100'],
    Sports: [90, 'M50,40 A18,18 0 1,0 50.1,40z'],
    'Study & work': [225, 'M25,40 H75 V75 H25z'],
    Travelling: [215, 'M10,62 L90,50 L92,55 L60,62 L40,80 L35,80 L45,64 L18,68 L12,74 L8,74z'],
  };
  const esc = (s) => String(s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#x27;' }[c]));
  const photoCache = new Map();
  function photo(i) {
    let url = photoCache.get(i);
    if (url) return url;
    const e = DEMO.photos[i];
    if (!e) return '';
    const [place, date, acts, people] = e;
    let sum = 0;
    for (const ch of place) sum += ch.codePointAt(0);
    const [hue, shape] = SCENES[acts[0] || ''] || [(sum * 37) % 360, 'M0,78 Q50,62 100,78 L100,100 L0,100z'];
    const lines = [`<text x="6" y="12" class="t">${esc(place)}</text>`, `<text x="6" y="21" class="s">${esc(date)}</text>`];
    if (people.length) lines.push(`<text x="6" y="29" class="s">${esc(people.join(', '))}</text>`);
    const svg = '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 100 100" width="600" height="600">'
      + `<defs><linearGradient id="g" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stop-color="hsl(${hue},45%,72%)"/>`
      + `<stop offset="1" stop-color="hsl(${hue},40%,48%)"/></linearGradient></defs>`
      + '<style>.t{font:600 7px system-ui,sans-serif;fill:#fff}.s{font:5px system-ui,sans-serif;fill:#ffffffcc}'
      + '.d{font:4px system-ui,sans-serif;fill:#ffffffaa}</style>'
      + `<rect width="100" height="100" fill="url(#g)"/><path d="${shape}" fill="hsl(${hue},35%,30%)" fill-opacity=".55" `
      + `stroke="hsl(${hue},35%,30%)" stroke-opacity=".55" stroke-width="2"/>${lines.join('')}`
      + '<text x="94" y="95" text-anchor="end" class="d">demo photo</text></svg>';
    url = `data:image/svg+xml;charset=utf-8,${encodeURIComponent(svg)}`;
    photoCache.set(i, url);
    return url;
  }
  window.LifeAtlasStatic = { photo };

  // ---------------------------------------------------------------- the server's calls
  const STATUS = {
    enabled: true, engine: 'demo', ai: 'Demo chat', model: 'prepared answers', onDevice: false, company: 'nobody', sdk: true,
    signedIn: true, problem: null, pull: {}, local: { installed: true, hasModel: true }, platform: 'demo', keys: {},
  };
  const key = (q) => String(q).toLowerCase().replace(/[^\p{L}\p{N}_\s]/gu, ' ').split(/\s+/).filter(Boolean).join(' ');
  const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
  let answering = 0;
  function chatAnswer(text) {
    const events = DEMO.answers[key(text)] || DEMO.fallback;
    const enc = new TextEncoder();
    answering += 1;
    return new Response(new ReadableStream({
      async start(ctl) {
        let at = 0;
        for (const [t, ev] of events) {
          await sleep(t - at);
          at = t;
          ctl.enqueue(enc.encode(`${JSON.stringify(ev)}\n`));
        }
        ctl.close();
        setTimeout(() => { answering -= 1; }, 250);  // the page handles the last lines first
      },
    }), { headers: { 'Content-Type': 'application/x-ndjson' } });
  }
  // Memories and chapter names stay in this page while it's open (serve.py keeps them in notes.json and story.json).
  const MEM = { notes: [], story: { version: 1, title: '', chapters: [], memoir: { done: [], skipped: [], answers: {}, claude: false, lang: '' } } };
  const stamp = () => new Date().toISOString().slice(0, 19);
  function notesApi(body) {
    if (!body) return { notes: MEM.notes };
    if (body.op === 'delete') { MEM.notes = MEM.notes.filter((n) => n.id !== body.id); return { notes: MEM.notes }; }
    const n = body.note || {};
    const old = MEM.notes.find((x) => x.id === n.id);
    const saved = { id: String(n.id), title: n.title || '', text: n.text || '', date: n.date || '', dots: Array.isArray(n.dots) ? n.dots : [],
      created: (old && old.created) || stamp(), updated: stamp() };
    MEM.notes = old ? MEM.notes.map((x) => (x === old ? saved : x)) : [...MEM.notes, saved];
    return { note: saved, notes: MEM.notes };
  }
  function storyApi(body) {
    const s = MEM.story;
    const m = s.memoir;
    if (!body) return s;
    if (body.op === 'chapter' && body.chapter) {
      const c = { ...body.chapter, updated: stamp() };
      s.chapters = [...s.chapters.filter((x) => !(x.start <= c.end && c.start <= x.end)), c].sort((a, b) => (a.start < b.start ? -1 : 1));
    } else if (body.op === 'title') s.title = body.title || '';
    else if (body.op === 'answered') {
      if (!m.done.includes(body.key)) m.done.push(body.key);
      m.skipped = m.skipped.filter((k) => k !== body.key);
      if (body.note) m.answers[body.key] = body.note;
    } else if (body.op === 'skipped') { if (!m.skipped.includes(body.key)) m.skipped.push(body.key); }
    else if (body.op === 'unskip') m.skipped = m.skipped.filter((k) => k !== body.key);
    else if (body.op === 'memoir') { if ('claude' in body) m.claude = body.claude === true; if (body.lang) m.lang = body.lang; }
    return s;
  }
  const json = (obj, status = 200) => new Response(JSON.stringify(obj), { status, headers: { 'Content-Type': 'application/json' } });
  const realFetch = window.fetch.bind(window);
  window.fetch = (input, opts = {}) => {
    const url = typeof input === 'string' ? input : input.url;
    const m = /(?:^|\/)api\/([^?#]*)/.exec(url);
    if (!m) return realFetch(input, opts);
    const path = m[1];
    if (path === 'ping') return Promise.resolve(json({ app: 'life-atlas', photos: true, previews: true, demo: true }));
    if (path === 'chat/status') return Promise.resolve(json(STATUS));
    if (path === 'chat' && opts.method === 'POST') {
      let text = '';
      try { text = JSON.parse(opts.body).text; } catch (e) { /* no question */ }
      return Promise.resolve(chatAnswer(text));
    }
    if (path === 'faces/tags') return Promise.resolve(json({ state: 'off', why: 'the online demo' }));
    let body = null;
    try { body = opts.body ? JSON.parse(opts.body) : null; } catch (e) { /* not JSON */ }
    if (path === 'notes') return Promise.resolve(json(notesApi(body)));
    if (path === 'story') return Promise.resolve(json(storyApi(body)));
    return Promise.resolve(json({ error: `This is the online demo, so it can't do that. Get Life Atlas (${REPO}) to use it with your own photos.` }, 501));
  };

  // ---------------------------------------------------------------- the tour
  const $ = (id) => document.getElementById(id);
  const T = { on: false, paused: false, step: -1, run: 0, resume: null };
  class Stop extends Error {}

  /** Waits, pauses with the tour, and stops when the step is skipped. */
  async function wait(ms) {
    const run = T.run;
    let left = ms;
    while (left > 0) {
      if (run !== T.run) throw new Stop();
      if (T.paused) { await new Promise((r) => { T.resume = r; }); continue; }
      const dt = Math.min(left, 100);
      await sleep(dt);
      left -= dt;
    }
    if (run !== T.run) throw new Stop();
  }
  async function until(test, max = 8000) {
    for (let t = 0; t < max && !test(); t += 100) await wait(100);
  }

  // The pointer you see in the tour: it glides to what it clicks.
  let cursor = null;
  function pointAt(el) {
    if (!cursor) {
      cursor = document.createElement('div');
      cursor.className = 'tour-cursor';
      cursor.style.transform = `translate(${innerWidth / 2}px, ${innerHeight * 0.6}px)`;
      document.body.append(cursor);
    }
    const r = el.getBoundingClientRect();
    cursor.hidden = false;
    cursor.style.transform = `translate(${r.left + r.width / 2}px, ${r.top + r.height / 2}px)`;
  }
  async function click(el, how = 'click') {
    if (!el) return;
    pointAt(el);
    await wait(750);
    cursor.classList.remove('tap');
    void cursor.offsetWidth;
    cursor.classList.add('tap');
    if (how === 'enter') el.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }));
    else el.click();
    await wait(300);
  }
  const hideCursor = () => { if (cursor) cursor.hidden = true; };

  async function ask(text, fold = true) {
    if ($('chat').hidden) { await click($('btn-chat')); await wait(400); }
    await until(() => !answering && !$('chat-send').disabled);
    $('chat-new').click();  // one question per conversation: the chat stays small
    const input = $('chat-input');
    pointAt(input);
    await wait(500);
    hideCursor();
    input.focus({ preventScroll: true });
    input.value = '';
    for (const ch of text) {
      input.value += ch;
      input.dispatchEvent(new Event('input', { bubbles: true }));
      await wait(VIDEO ? 34 : 28);
    }
    await wait(350);
    $('chat-form').requestSubmit();
    input.blur();
    await wait(400);
    await until(() => !answering, 15000);
    window.__tourLog.push({ step: T.step, t: performance.now() - 300, shown: true });  // the answer is on screen
    await wait(1600);
    // the answer is the view: fold the conversation away so it doesn't cover it
    if (fold && $('chat').classList.contains('dock') && !$('chat').classList.contains('folded')) $('chat-fold').click();
    await wait(300);
  }
  async function scrollBy(el, dy, ms) {
    const from = el.scrollTop;
    const to = Math.max(0, Math.min(el.scrollHeight - el.clientHeight, from + dy));
    const t0 = performance.now();
    for (;;) {
      await wait(16);
      const k = Math.min(1, (performance.now() - t0) / ms);
      el.scrollTop = from + (to - from) * (k < 0.5 ? 2 * k * k : 1 - (-2 * k + 2) ** 2 / 2);
      if (k >= 1) return;
    }
  }
  function nodeNamed(name) {
    return [...document.querySelectorAll('#nodes .node')].find((g) => (g.textContent || '').trim().startsWith(name));
  }
  const visible = (el) => el && !el.hidden && el.getClientRects().length > 0;

  const STEPS = [
    {
      say: 'Life Atlas turns a photo library into the story of a life: where you lived, where you went, and who was there. <em>Everything here is made-up demo data.</em>',
      async run() {
        if (!visible($('home-view'))) await click($('btn-home'));
        await wait(3200);
        const hv = $('home-view');
        const ch = $('hm-chapters');
        await scrollBy(hv, ch ? ch.offsetTop - 70 : 600, 1800);
        await wait(3200);
        await scrollBy(hv, -hv.scrollTop, 1000);
        await wait(400);
      },
    },
    {
      say: 'Ask in your own words. The answer is the graph: Jonas, the trips you took together, and exactly those photos.',
      async run() {
        await ask('Show me the trips I took with Jonas');
        await wait(5500);
      },
    },
    {
      say: 'Click to narrow it down: Jonas › the trip to Denmark. Every photo knows where it was taken, on which trip, and who is in it.',
      async run() {
        await until(() => nodeNamed('near Tønder'), 3000);
        await click(nodeNamed('near Tønder'), 'enter');
        await wait(2600);
        const ph = document.querySelector('#drawer-body img');
        if (ph) {
          await click(ph.closest('button') || ph);
          await wait(2800);
          await click($('lb-close'));
        }
        hideCursor();
        await wait(600);
      },
    },
    {
      say: 'Replay a trip day by day on the globe, with that day\'s photos.',
      async run() {
        await ask('Replay my trip to Croatia with Lukas and Hanna');
        await wait(15000);
        if (visible($('replay'))) await click($('rp-close'));
        hideCursor();
        await wait(500);
      },
    },
    {
      say: 'A question about a number gets the number, and the view that shows it.',
      async run() {
        await ask('How many Christmases did I spend with my family?', false);
        await wait(6500);
      },
    },
    {
      say: 'The timeline: how far each trip went, where you lived, and who was around when.',
      async run() {
        await ask('When did I see Jonas, compared with Sanne?');
        await wait(7000);
      },
    },
    {
      say: 'Build the graph around people instead: they are linked when they were together.',
      async run() {
        await ask('Who are the people in my life?');
        await wait(6500);
      },
    },
    {
      say: 'Anything you select becomes a story: a chapter, a year, a trip or a person, with your own memories of it.',
      async run() {
        await ask('Tell me about my time in Kyoto');
        await wait(2500);
        await scrollBy($('stats-view'), 1100, 5000);
        await wait(1500);
      },
    },
    {
      say: 'Your whole life in numbers and records.',
      async run() {
        await ask('What are my records?');
        await wait(3500);
        await scrollBy($('stats-view'), 260, 2000);
        await wait(1500);
      },
    },
    {
      say: 'And all your chapters on one page, to print or save as a PDF.',
      async run() {
        const b = document.querySelector('#stats-view [data-poster]') || document.querySelector('[data-poster]');
        if (b) {
          b.scrollIntoView({ block: 'center' });
          await wait(600);
          await click(b);
          await wait(5500);
          const close = $('poster-close');
          if (close) await click(close);
        }
        hideCursor();
      },
    },
  ];

  // ---------------------------------------------------------------- the tour's cards and controls
  let bar = null;
  let card = null;
  let pill = null;
  function el(html) {
    const d = document.createElement('div');
    d.innerHTML = html.trim();
    return d.firstChild;
  }
  function showBar() {
    if (!bar) {
      bar = el(`<div class="tour-bar${VIDEO ? ' video' : ''}${CLEAN ? ' clean' : ''}" role="status" aria-live="polite">
        <div class="tour-say"></div>
        <div class="tour-ctl">
          <span class="tour-dots"></span>
          <button type="button" data-t="pause" aria-label="Pause">❚❚</button>
          <button type="button" data-t="next" aria-label="Next">Next ›</button>
          <button type="button" data-t="end">End tour</button>
        </div></div>`);
      bar.addEventListener('click', (e) => {
        const b = e.target.closest('[data-t]');
        if (!b) return;
        if (b.dataset.t === 'pause') setPaused(!T.paused);
        if (b.dataset.t === 'next') skip();
        if (b.dataset.t === 'end') end(false);
      });
      document.body.append(bar);
    }
    bar.hidden = false;
  }
  function setPaused(p) {
    T.paused = p;
    const b = bar && bar.querySelector('[data-t="pause"]');
    if (b) { b.textContent = p ? '▶' : '❚❚'; b.setAttribute('aria-label', p ? 'Play' : 'Pause'); }
    if (!p && T.resume) { const r = T.resume; T.resume = null; r(); }
  }
  /** The caption sits above the chat box, like a subtitle; on Home, at the bottom middle. */
  function placeBar() {
    if (!bar || bar.hidden) return;
    const c = $('chat');
    const r = c && !c.hidden && c.classList.contains('dock') ? c.getBoundingClientRect() : null;
    if (r && r.width > 300) {
      bar.style.left = `${r.left + r.width / 2}px`;
      bar.style.bottom = `${Math.round(innerHeight - r.top + 12)}px`;
      bar.style.width = `${Math.min(r.width, 640)}px`;
    } else {
      bar.style.left = '50%';
      bar.style.bottom = '28px';
      bar.style.width = '';
    }
  }
  setInterval(placeBar, 200);
  function say(i) {
    bar.querySelector('.tour-say').innerHTML = STEPS[i].say;
    bar.querySelector('.tour-dots').innerHTML = STEPS.map((_, j) => `<i class="${j < i ? 'done' : j === i ? 'now' : ''}"></i>`).join('');
    bar.classList.remove('fresh');
    void bar.offsetWidth;
    bar.classList.add('fresh');
    placeBar();
  }
  async function play(from = 0) {
    closeCard();
    if (pill) pill.hidden = true;
    T.on = true;
    showBar();
    for (let i = from; i < STEPS.length && T.on; i++) {
      T.step = i;
      window.__tourLog.push({ step: i, t: performance.now() });
      const run = ++T.run;
      say(i);
      try {
        await STEPS[i].run();
      } catch (err) {
        if (!(err instanceof Stop)) console.error(err);  // eslint-disable-line no-console
        if (run !== T.run && !T.on) return;
      }
    }
    if (T.on) end(true);
  }
  function skip() {
    const next = T.step + 1;
    setPaused(false);
    T.run++;
    hideCursor();
    // the step's loop sees the new run and moves on by itself
    if (next >= STEPS.length) end(true);
  }
  function end(finished) {
    T.on = false;
    T.run++;
    setPaused(false);
    hideCursor();
    if (bar) bar.hidden = true;
    if (finished) showCard('end');
    else showPill();
  }
  function closeCard() { if (card) { card.remove(); card = null; } }
  function showCard(kind) {
    closeCard();
    const start = kind === 'start';
    card = el(`<div class="tour-card${start ? ' start' : ''}" role="dialog" aria-label="Life Atlas demo">
      <h2>${start ? 'Life Atlas' : 'That\'s Life Atlas'}</h2>
      ${start
    ? '<p>Your photos already know where you lived, where you went and who was there. Life Atlas puts it on a map of your life that you can ask questions.</p><p class="tour-fine">This demo runs on made-up photos. The chat plays back prepared answers.</p>'
    : '<ul><li>Works with any photo folder, Apple Photos or a Google Photos export, on Mac, Windows and Linux.</li><li>Runs on your computer: your photos stay there.</li><li>Chat with Claude, ChatGPT or an AI model on your computer.</li></ul>'}
      <div class="tour-acts">
        <button type="button" class="primary" data-t="${start ? 'play' : 'explore'}">${start ? '▶ Take the 2-minute tour' : 'Look around yourself'}</button>
        <button type="button" data-t="${start ? 'explore' : 'play'}">${start ? 'Look around myself' : 'Watch again'}</button>
        ${SITE}<a href="${REPO}" target="_blank" rel="noopener">Get it on GitHub</a>
      </div></div>`);
    card.addEventListener('click', (e) => {
      const b = e.target.closest('[data-t]');
      if (!b) return;
      if (b.dataset.t === 'play') { resetPage(); play(0); }
      if (b.dataset.t === 'explore') { closeCard(); showPill(); }
    });
    document.body.append(card);
    if (VIDEO) card.querySelector('.tour-acts').outerHTML = `<p class="tour-url">${REPO.replace('https://', '')}</p>`;
  }
  function showPill() {
    if (!pill) {
      pill = el(`<div class="tour-pill"><button type="button" data-t="play">▶ Tour</button>${SITE}<a href="${REPO}" target="_blank" rel="noopener">GitHub</a></div>`);
      pill.querySelector('[data-t="play"]').addEventListener('click', () => { resetPage(); play(0); });
      document.body.append(pill);
    }
    pill.hidden = false;
  }
  /** Back to Home with a fresh chat, the way the tour starts. */
  function resetPage() {
    const n = $('chat-new');
    if (n && !n.hidden) n.click();
    if (!visible($('home-view'))) $('btn-home').click();
    const hv = $('home-view');
    if (hv) hv.scrollTop = 0;
  }

  addEventListener('keydown', (e) => {
    if (!T.on) return;
    if (e.key === ' ' && document.activeElement !== $('chat-input')) { e.preventDefault(); e.stopPropagation(); setPaused(!T.paused); }
  }, true);
  addEventListener('load', () => {
    setTimeout(() => (AUTO ? play(0) : showCard('start')), AUTO ? 1200 : 400);
  });
})();

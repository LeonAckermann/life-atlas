/* Life Atlas website: the moving graph at the top, photos turning into a map, things appearing as you scroll,
   the feature clips, and the demo (the real app, in demo/) over the page. */
(() => {
  'use strict';
  const $ = (id) => document.getElementById(id);
  const reduced = matchMedia('(prefers-reduced-motion: reduce)').matches;
  const css = (name) => getComputedStyle(document.documentElement).getPropertyValue(name).trim();
  const COLORS = { home: css('--home'), trips: css('--trips'), people: css('--people'), activities: css('--activities') };

  // ------------------------------------------------------------ the bar at the top turns solid once you scroll
  const nav = $('nav');
  const onScroll = () => nav.classList.toggle('solid', scrollY > 24);
  addEventListener('scroll', onScroll, { passive: true });
  onScroll();

  // ------------------------------------------------------------ things appear as they scroll into view
  const seen = new IntersectionObserver((entries) => {
    entries.forEach((e) => {
      if (!e.isIntersecting) return;
      e.target.classList.add('in');
      seen.unobserve(e.target);
    });
  }, { threshold: 0.18, rootMargin: '0px 0px -40px 0px' });
  document.querySelectorAll('[data-reveal]').forEach((el) => seen.observe(el));

  // ------------------------------------------------------------ the graph at the top, in the app's style
  function rng(seed) {  // the same layout on every visit
    return () => {
      seed |= 0; seed = (seed + 0x6d2b79f5) | 0;
      let t = Math.imul(seed ^ (seed >>> 15), 1 | seed);
      t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
      return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
    };
  }
  function lifeGraph() {
    const R = rng(11);
    const nodes = [];
    const links = [];
    const add = (kind, label, r) => { nodes.push({ kind, label, r, x: 0, y: 0, vx: 0, vy: 0, ph: R() * 6.28 }); return nodes.length - 1; };
    const link = (a, b, len, k = 0.05, move = false) => links.push({ a, b, len, k, move });
    const homes = [['Leipzig', 12], ['Utrecht', 13], ['Innsbruck', 10], ['Edinburgh', 9], ['Kyoto', 10], ['Bolzano', 9], ['Valencia', 10]]
      .map(([n, r]) => add('home', n, r));
    [[0, 1], [1, 2], [2, 3], [3, 0], [0, 4], [4, 5], [5, 6], [6, 0]].forEach(([a, b]) => link(homes[a], homes[b], 150, 0.02, true));
    const people = {
      0: ['Mom', 'Dad', 'Lena', 'Max'], 1: ['Jonas', 'Sanne', 'Tim'], 2: ['Lukas', 'Hanna', 'Paul'], 3: ['Fiona', 'Callum'],
      4: ['Yui', 'Haruto'], 5: ['Giulia', 'Marco'], 6: ['Lucía', 'Pablo'],
    };
    const byName = {};
    Object.entries(people).forEach(([h, names]) => names.forEach((n) => {
      byName[n] = add('people', n, 4.5 + R() * 2);
      link(byName[n], homes[h], 58 + R() * 20);
    }));
    ['Mom', 'Dad', 'Lena'].forEach((n) => { link(byName[n], homes[6], 120, 0.012); link(byName[n], homes[4], 140, 0.008); });
    link(byName.Jonas, homes[2], 110, 0.015);
    const trips = [[0, 'Świnoujście'], [0, 'Prague'], [1, 'Tønder'], [1, 'Gent'], [1, 'Brugge'], [1, 'Paris'], [2, 'Split'], [2, 'Garda'],
      [2, 'Vienna'], [3, 'Glasgow'], [3, 'Isle of Skye'], [4, 'Tokyo'], [4, 'Hanoi'], [4, 'Sapporo'], [4, 'Hiroshima'], [5, 'Venice'],
      [5, 'Dolomites'], [6, 'Lisbon'], [6, 'Mallorca'], [6, 'Granada'], [0, 'Dresden'], [3, 'St Andrews']];
    const tripIds = trips.map(([h, n]) => {
      const t = add('trips', n, 3 + R() * 2);
      link(t, homes[h], 42 + R() * 22, 0.06);
      const ps = people[h];
      link(t, byName[ps[Math.floor(R() * ps.length)]], 40, 0.03);
      return t;
    });
    const acts = ['Food & drinks', 'Hiking', 'Skiing', 'Beach & sea', 'City & sights', 'Concerts'].map((n) => add('activities', n, 5));
    tripIds.forEach((t, i) => { link(t, acts[i % acts.length], 95, 0.006); if (R() < 0.25) link(t, acts[Math.floor(R() * acts.length)], 110, 0.004); });
    const nb = nodes.map(() => new Set());
    links.forEach((l) => { nb[l.a].add(l.b); nb[l.b].add(l.a); });
    return { nodes, links, nb };
  }

  function heroGraph() {
    const canvas = $('hero-graph');
    const ctx = canvas.getContext('2d');
    const G = lifeGraph();
    let W = 0; let H = 0; let cx = 0; let cy = 0; let s = 1; let dpr = 1;
    let hover = -1; let drag = -1; let running = true; let t0 = performance.now(); let raf = 0;
    const R = rng(5);
    function size() {
      const r = canvas.getBoundingClientRect();
      W = r.width; H = r.height; dpr = Math.min(2, devicePixelRatio || 1);
      canvas.width = Math.round(W * dpr); canvas.height = Math.round(H * dpr);
      const wide = W >= 980;
      cx = wide ? W * 0.67 : W * 0.5;
      cy = wide ? H * 0.52 : H * 0.44;
      s = Math.max(0.55, Math.min(1.25, Math.min(wide ? W * 0.55 : W, H) / 760));
    }
    size();
    G.nodes.forEach((n) => { const a = R() * 6.28; const d = 20 + R() * 60; n.x = cx + Math.cos(a) * d * s; n.y = cy + Math.sin(a) * d * s; });
    function tick() {
      const N = G.nodes;
      for (let i = 0; i < N.length; i++) {
        const a = N[i];
        for (let j = i + 1; j < N.length; j++) {
          const b = N[j];
          const dx = b.x - a.x; const dy = b.y - a.y;
          const d2 = Math.max(dx * dx + dy * dy, 30);
          if (d2 > 160000 * s * s) continue;
          const d = Math.sqrt(d2);
          const f = (950 * s * s) / d2;
          const fx = (dx / d) * f; const fy = (dy / d) * f;
          a.vx -= fx; a.vy -= fy; b.vx += fx; b.vy += fy;
        }
      }
      G.links.forEach((l) => {
        const a = N[l.a]; const b = N[l.b];
        const dx = b.x - a.x; const dy = b.y - a.y;
        const d = Math.sqrt(dx * dx + dy * dy) || 1;
        const f = ((d - l.len * s) / d) * l.k;
        a.vx += dx * f; a.vy += dy * f; b.vx -= dx * f; b.vy -= dy * f;
      });
      const t = performance.now() * 0.00045;
      N.forEach((n, i) => {
        n.vx += (cx - n.x) * 0.0016 + Math.cos(t + n.ph) * 0.03;
        n.vy += (cy - n.y) * 0.0019 + Math.sin(t * 1.3 + n.ph) * 0.03;
        if (i === drag) { n.vx = 0; n.vy = 0; return; }
        n.vx *= 0.84; n.vy *= 0.84;
        n.x += n.vx; n.y += n.vy;
        n.x = Math.max(16, Math.min(W - 16, n.x));
        n.y = Math.max(70, Math.min(H - 24, n.y));
      });
    }
    function draw() {
      const N = G.nodes;
      const grow = reduced ? 1 : Math.min(1, (performance.now() - t0) / 1400);
      ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
      ctx.clearRect(0, 0, W, H);
      const hi = hover >= 0 ? G.nb[hover] : null;
      const lit = (i) => !hi || i === hover || hi.has(i);
      const linkA = reduced ? 1 : Math.max(0, Math.min(1, (performance.now() - t0 - 500) / 900));
      G.links.forEach((l) => {
        const a = N[l.a]; const b = N[l.b];
        const on = hi && (l.a === hover || l.b === hover);
        const alpha = (on ? 0.7 : hi ? 0.04 : l.move ? 0.26 : 0.1) * linkA;
        ctx.strokeStyle = on ? `rgba(220,220,220,${alpha})` : l.move ? `rgba(196,196,196,${alpha})` : `rgba(255,255,255,${alpha})`;
        ctx.lineWidth = l.move ? 1.3 : 1;
        ctx.beginPath(); ctx.moveTo(a.x, a.y); ctx.lineTo(b.x, b.y); ctx.stroke();
      });
      N.forEach((n, i) => {
        const k = Math.max(0, Math.min(1, grow * 1.6 - (i / N.length) * 0.6));
        if (!k) return;
        const r = n.r * s * (0.6 + 0.4 * k) * (i === hover ? 1.25 : 1);
        ctx.globalAlpha = (lit(i) ? 1 : 0.16) * k;
        if (i === hover) { ctx.shadowColor = COLORS[n.kind]; ctx.shadowBlur = 18; }
        ctx.fillStyle = COLORS[n.kind];
        ctx.beginPath(); ctx.arc(n.x, n.y, Math.max(1.5, r), 0, 6.283); ctx.fill();
        ctx.shadowBlur = 0;
        const label = n.kind === 'home' ? 0.85 : n.kind === 'trips' ? 0 : 0.42;
        const show = hi ? lit(i) : label > 0;
        if (show && n.label) {
          ctx.globalAlpha = (hi ? (i === hover ? 1 : 0.85) : label) * k;
          ctx.fillStyle = n.kind === 'home' ? '#d6d6d6' : '#9a9a9a';
          ctx.font = `${n.kind === 'home' ? 600 : 400} ${n.kind === 'home' ? 13 : 11.5}px system-ui, -apple-system, "Segoe UI", sans-serif`;
          ctx.textAlign = 'center';
          ctx.fillText(n.label, n.x, n.y + r + (n.kind === 'home' ? 15 : 13));
        }
      });
      ctx.globalAlpha = 1;
    }
    function loop() {
      raf = 0;
      if (!running) return;
      tick();
      draw();
      raf = requestAnimationFrame(loop);
    }
    function nodeAt(x, y) {
      let best = -1; let bd = 1e9;
      G.nodes.forEach((n, i) => { const d = Math.hypot(n.x - x, n.y - y); if (d < Math.max(14, n.r * s + 8) && d < bd) { bd = d; best = i; } });
      return best;
    }
    const pos = (e) => { const r = canvas.getBoundingClientRect(); return [e.clientX - r.left, e.clientY - r.top]; };
    canvas.addEventListener('pointermove', (e) => {
      const [x, y] = pos(e);
      if (drag >= 0) { G.nodes[drag].x = x; G.nodes[drag].y = y; return; }
      const h = nodeAt(x, y);
      if (h !== hover) { hover = h; canvas.style.cursor = h >= 0 ? 'grab' : ''; if (reduced) draw(); }
    });
    canvas.addEventListener('pointerleave', () => { if (drag < 0) { hover = -1; if (reduced) draw(); } });
    canvas.addEventListener('pointerdown', (e) => {
      if (e.pointerType === 'touch') return;  // touch scrolls the page
      const [x, y] = pos(e);
      drag = nodeAt(x, y);
      if (drag >= 0) { canvas.setPointerCapture(e.pointerId); canvas.style.cursor = 'grabbing'; hover = drag; }
    });
    const up = () => { if (drag >= 0) { drag = -1; canvas.style.cursor = hover >= 0 ? 'grab' : ''; } };
    canvas.addEventListener('pointerup', up);
    canvas.addEventListener('pointercancel', up);
    addEventListener('resize', () => { size(); if (reduced) draw(); });
    if (reduced) {
      for (let i = 0; i < 500; i++) tick();
      draw();
      return;
    }
    new IntersectionObserver(([e]) => {
      running = e.isIntersecting && !document.hidden;
      if (running && !raf) { raf = requestAnimationFrame(loop); }
    }).observe(canvas);
    document.addEventListener('visibilitychange', () => {
      running = !document.hidden;
      if (running && !raf) raf = requestAnimationFrame(loop);
    });
    t0 = performance.now();
    raf = requestAnimationFrame(loop);
  }
  heroGraph();

  // ------------------------------------------------------------ a grid of photos becomes homes, trips and people
  function morph() {
    const fig = $('morph');
    const stage = $('morph-stage');
    const again = $('morph-again');
    const HUES = [20, 35, 90, 110, 130, 190, 200, 205, 215, 225, 270, 300];
    const CL = [
      { label: 'Utrecht', kind: 'home', x: 0.22, y: 0.42, s: 22, w: 0.22 },
      { label: 'Leipzig', kind: 'home', x: 0.47, y: 0.74, s: 20, w: 0.17 },
      { label: 'Kyoto', kind: 'home', x: 0.78, y: 0.4, s: 18, w: 0.14 },
      { label: 'Jonas', kind: 'people', x: 0.45, y: 0.33, s: 13, w: 0.14 },
      { label: 'Mom & Dad', kind: 'people', x: 0.2, y: 0.8, s: 12, w: 0.1 },
      { label: 'Trip to Croatia', kind: 'trips', x: 0.69, y: 0.76, s: 12, w: 0.13 },
      { label: 'Hiking', kind: 'activities', x: 0.9, y: 0.72, s: 11, w: 0.1 },
    ];
    const NARROW = [[0.24, 0.3], [0.36, 0.6], [0.76, 0.48], [0.66, 0.22], [0.2, 0.83], [0.58, 0.8], [0.88, 0.66]];  // a phone: taller
    const LINKS = [[1, 0, true], [0, 2, true], [0, 3], [1, 4], [2, 6], [5, 6], [5, 1], [3, 2]];
    let tiles = [];
    let timers = [];
    let state = 'idle';
    const R = rng(3);
    function build() {
      stage.innerHTML = '';
      const W = stage.clientWidth; const H = stage.clientHeight;
      const cols = W > 900 ? 20 : W > 600 ? 15 : 9;
      const pad = W > 600 ? 26 : 16; const gap = W > 600 ? 6 : 5; const top = 58;
      const t = Math.floor((W - pad * 2 - gap * (cols - 1)) / cols);
      const rows = Math.max(3, Math.floor((H - top - pad + gap) / (t + gap)));
      const x0 = (W - (cols * t + (cols - 1) * gap)) / 2;
      const svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
      CL.forEach((c, i) => { if (c.wx == null) { c.wx = c.x; c.wy = c.y; } [c.x, c.y] = W < 600 ? NARROW[i] : [c.wx, c.wy]; });
      const at = (c) => [c.x * W, c.y * H];
      LINKS.forEach(([a, b, move]) => {
        const [x1, y1] = at(CL[a]); const [x2, y2] = at(CL[b]);
        const mx = (x1 + x2) / 2 + (y2 - y1) * 0.12; const my = (y1 + y2) / 2 - (x2 - x1) * 0.12;
        const p = document.createElementNS('http://www.w3.org/2000/svg', 'path');
        p.setAttribute('d', `M${x1},${y1} Q${mx},${my} ${x2},${y2}`);
        if (move) p.setAttribute('class', 'move');
        svg.append(p);
      });
      stage.append(svg);
      svg.querySelectorAll('path').forEach((p) => p.style.setProperty('--len', p.getTotalLength()));
      CL.forEach((c) => {
        const el = document.createElement('div');
        el.className = 'cluster';
        el.style.left = `${c.x * W}px`; el.style.top = `${c.y * H}px`;
        el.style.setProperty('--s', `${c.s}px`); el.style.setProperty('--c', COLORS[c.kind]);
        el.innerHTML = `<b></b><span>${c.label}</span>`;
        stage.append(el);
      });
      const count = CL.map(() => 0);
      const dot = W < 600 ? Math.max(4, t * 0.22) : Math.max(5, t * 0.3);
      tiles = [];
      for (let r = 0; r < rows; r++) {
        for (let c = 0; c < cols; c++) {
          let pick = R(); let k = 0;
          while (k < CL.length - 1 && pick > CL[k].w) { pick -= CL[k].w; k++; }
          const cl = CL[k]; const n = count[k]++;
          const ang = n * 2.39996; const rad = cl.s * 0.9 + dot * 1.05 * Math.sqrt(n + 1);
          const tx = cl.x * W + Math.cos(ang) * rad; const ty = cl.y * H + Math.sin(ang) * rad;
          const el = document.createElement('div');
          el.className = 'tile';
          const h = HUES[Math.floor(R() * HUES.length)];
          el.style.width = el.style.height = `${t}px`;
          el.style.backgroundColor = COLORS[cl.kind];
          el.innerHTML = `<i style="background:linear-gradient(hsl(${h},45%,66%),hsl(${h},40%,44%))"></i>`;
          const gx = x0 + c * (t + gap); const gy = top + r * (t + gap);
          const tile = { el, grid: `translate(${gx}px,${gy}px)`, dest: `translate(${tx - t / 2}px,${ty - t / 2}px) scale(${dot / t})`, delay: Math.round(R() * 520 + (c / cols) * 260) };
          el.style.transform = tile.grid;
          stage.append(el);
          tiles.push(tile);
        }
      }
      fig.classList.remove('go', 'done');
      if (state === 'done') { tiles.forEach((x) => { x.el.style.transition = 'none'; x.el.style.transform = x.dest; x.el.style.borderRadius = '50%'; }); fig.classList.add('go', 'done'); }
    }
    function countUp(el, to, ms) {
      if (reduced) { el.textContent = to.toLocaleString('en'); return; }
      const t0 = performance.now();
      const step = () => {
        const k = Math.min(1, (performance.now() - t0) / ms);
        el.textContent = Math.round(to * (1 - (1 - k) ** 3)).toLocaleString('en');
        if (k < 1) requestAnimationFrame(step);
      };
      requestAnimationFrame(step);
    }
    function run() {
      state = 'running';
      again.hidden = true;
      countUp(fig.querySelector('[data-count]'), 6358, 1100);
      timers.push(setTimeout(() => {
        fig.classList.add('go');
        tiles.forEach((x) => { x.el.style.transitionDelay = `${x.delay}ms`; x.el.style.transform = x.dest; x.el.style.borderRadius = '50%'; });
      }, reduced ? 0 : 1300));
      timers.push(setTimeout(() => { fig.classList.add('done'); state = 'done'; }, reduced ? 0 : 3000));
      timers.push(setTimeout(() => { again.hidden = false; }, reduced ? 0 : 4200));
    }
    again.addEventListener('click', () => {
      timers.forEach(clearTimeout); timers = [];
      fig.classList.remove('done', 'go');
      tiles.forEach((x) => { x.el.style.transition = ''; x.el.style.transitionDelay = `${Math.round(x.delay / 2)}ms`; x.el.style.transform = x.grid; x.el.style.borderRadius = ''; });
      again.hidden = true;
      timers.push(setTimeout(run, 1500));
    });
    build();
    let resizeT = 0;
    let lastW = stage.clientWidth;
    addEventListener('resize', () => {
      clearTimeout(resizeT);
      resizeT = setTimeout(() => { if (Math.abs(stage.clientWidth - lastW) > 30) { lastW = stage.clientWidth; build(); } }, 200);
    });
    new IntersectionObserver(([e], io) => {
      if (!e.isIntersecting) return;
      io.disconnect();
      setTimeout(run, 300);
    }, { threshold: 0.45 }).observe(fig);
  }
  morph();

  // ------------------------------------------------------------ the clips play while you can see them
  const vids = new IntersectionObserver((entries) => {
    entries.forEach((e) => {
      const v = e.target;
      if (e.isIntersecting) {
        if (!v.src) v.src = v.dataset.src;
        if (!reduced) v.play().catch(() => {});
      } else v.pause();
    });
  }, { threshold: 0.35 });
  document.querySelectorAll('video[data-src]').forEach((v) => {
    if (reduced) v.controls = true;
    vids.observe(v);
  });

  // ------------------------------------------------------------ the demo (or the video) over the page
  const ov = $('overlay');
  const body = $('ov-body');
  let lastFocus = null;
  function open(kind) {
    const demo = kind === 'demo';
    const url = demo ? 'demo/?tour=auto' : 'media/tour.mp4';
    if (demo && innerWidth < 760) { location.href = url; return; }  // the app wants a bigger screen: open it whole
    lastFocus = document.activeElement;
    body.innerHTML = demo
      ? `<iframe src="${url}" title="Life Atlas demo" allow="fullscreen"></iframe>`
      : '<video src="media/tour.mp4" poster="media/tour.jpg" controls autoplay playsinline></video>';
    $('ov-title').textContent = demo ? 'Life Atlas · demo with made-up photos' : 'Life Atlas · the tour, 2 minutes';
    $('ov-tab').href = url;
    ov.hidden = false;
    document.body.classList.add('locked');
    $('ov-close').focus();
  }
  function close() {
    ov.hidden = true;
    body.innerHTML = '';
    document.body.classList.remove('locked');
    if (lastFocus) lastFocus.focus();
  }
  document.querySelectorAll('[data-play]').forEach((b) => b.addEventListener('click', () => open('demo')));
  document.querySelectorAll('[data-video]').forEach((b) => b.addEventListener('click', () => open('video')));
  $('ov-close').addEventListener('click', close);
  ov.addEventListener('click', (e) => { if (e.target === ov) close(); });
  addEventListener('keydown', (e) => { if (e.key === 'Escape' && !ov.hidden) close(); });
  if (location.hash === '#demo') open('demo');
})();

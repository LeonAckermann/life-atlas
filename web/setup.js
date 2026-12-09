/* Life Atlas setup: where your photos are, then the first build. Shown when there's no data yet, and from
   Settings › Photos › Change photos. Talks to setup_api.py through serve.py; nothing is copied or uploaded. */
(() => {
  'use strict';
  const $ = (id) => document.getElementById(id);
  const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  const num = (n) => Number(n || 0).toLocaleString('en');
  function api(path, body) {
    return fetch(`api/${path}`, body === undefined ? { cache: 'no-store' }
      : { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) })
      .then((r) => r.json().catch(() => ({})).then((j) => { if (!r.ok) throw new Error(j.error || `${r.status}`); return j; }));
  }
  const ICON = {
    folder: '<svg viewBox="0 0 16 16" aria-hidden="true"><path d="M1.8 4.2c0-.7.5-1.2 1.2-1.2h3l1.4 1.6h5.6c.7 0 1.2.5 1.2 1.2v6.2c0 .7-.5 1.2-1.2 1.2H3c-.7 0-1.2-.5-1.2-1.2z"></path></svg>',
    apple: '<svg viewBox="0 0 16 16" aria-hidden="true"><circle cx="8" cy="8" r="6"></circle><path d="M8 2v12M2 8h12M3.8 3.8l8.4 8.4M12.2 3.8l-8.4 8.4"></path></svg>',
    zip: '<svg viewBox="0 0 16 16" aria-hidden="true"><path d="M3.5 1.8h6l3 3v9.4h-9z M9.5 1.8v3h3 M7 4h1.2M7 6h1.2M7 8h1.2M6.6 10h2v2h-2z"></path></svg>',
    demo: '<svg viewBox="0 0 16 16" aria-hidden="true"><path d="M8 1.8l1.8 4 4.4.4-3.3 2.9 1 4.3L8 11.2l-3.9 2.2 1-4.3L1.8 6.2l4.4-.4z"></path></svg>',
  };
  const S = { info: null, sources: [], labels: true, view: 'start', mode: 'folder', dir: null, welcome: false, error: '', busy: false };

  function mount() {
    if ($('setup')) return;
    const root = $('root') || document.body;
    root.insertAdjacentHTML('beforeend', `
      <div class="prefs-back setup-back" id="setup" hidden>
        <section class="prefs setup" role="dialog" aria-modal="true" aria-labelledby="setup-title">
          <header class="prefs-head">
            <h2 id="setup-title">Your photos</h2>
            <button type="button" class="tool icon" id="setup-close" title="Close (Esc)" aria-label="Close">
              <svg viewBox="0 0 16 16" aria-hidden="true"><path d="M4 4l8 8M12 4l-8 8"></path></svg>
            </button>
          </header>
          <div class="setup-body" id="setup-body"></div>
          <footer class="prefs-foot setup-foot" id="setup-foot" aria-live="polite"></footer>
        </section>
      </div>`);
    $('setup-close').addEventListener('click', close);
    $('setup').addEventListener('click', onClick);
    $('setup').addEventListener('keydown', (e) => {
      if (e.key === 'Escape' && !S.welcome && S.view !== 'building') close();
      if (e.key === 'Enter' && e.target.id === 'setup-path') { e.preventDefault(); browse(e.target.value.trim()); }
    });
    $('setup').addEventListener('change', (e) => { if (e.target.id === 'setup-labels') S.labels = e.target.checked; });
  }

  function open(opts = {}) {
    mount();
    S.welcome = !!opts.welcome;
    S.view = 'loading';
    S.error = '';
    $('setup').hidden = false;
    $('setup-close').hidden = S.welcome;
    render();
    api('setup').then((info) => {
      S.info = info;
      const src = info.sources || {};
      if (!S.sources.length && !src.demo) {
        S.sources = [
          ...(src.folders || []).map((p) => ({ kind: 'folder', path: p })),
          ...(src.applePhotos || []).map((p) => ({ kind: 'apple', path: p === 'default' ? info.applePhotos?.path : p })),
          ...(src.takeout || []).map((p) => ({ kind: 'takeout', path: p })),
        ];
        S.labels = info.hasData ? !!src.labels : !!(info.labels?.classifier || /download/.test(info.labels?.why || ''));
      }
      S.view = info.build?.state === 'running' ? 'building' : 'start';
      if (S.view === 'building') watch();
      render();
    }, (e) => {
      S.view = e.message === '404' ? 'old' : 'noserver';
      render();
    });
  }
  function close() {
    if (!$('setup')) return;
    $('setup').hidden = true;
  }

  // ------------------------------------------------------------ views
  function render() {
    const body = $('setup-body'), foot = $('setup-foot');
    if (!body) return;
    $('setup-title').textContent = S.welcome ? 'Welcome to Life Atlas' : 'Your photos';
    const v = S.view;
    if (v === 'loading') {
      body.innerHTML = '<p class="setup-wait"><span class="spin"></span> One moment…</p>';
      foot.innerHTML = '';
    } else if (v === 'noserver' || v === 'old') {
      body.innerHTML = `<div class="setup-intro"><h3>Start Life Atlas first</h3>
        <p class="pref-help">${v === 'old' ? 'This copy of serve.py is older than the page. Close the Life Atlas window and start it again.'
          : 'This page needs Life Atlas running on this computer. Double-click the start script in the Life Atlas folder: <b>start.command</b> on a Mac, <b>start.bat</b> on Windows, <b>start.sh</b> on Linux. It opens this page by itself.'}</p></div>`;
      foot.innerHTML = '<span style="flex:1"></span><button type="button" class="pref-btn" data-act="retry">Try again</button>';
    } else if (v === 'start') {
      body.innerHTML = startView();
      foot.innerHTML = startFoot();
    } else if (v === 'browse') {
      body.innerHTML = browseView();
      foot.innerHTML = browseFoot();
    } else if (v === 'apple') {
      body.innerHTML = appleView();
      foot.innerHTML = '<button type="button" class="pref-btn" data-act="home">‹ Back</button><span style="flex:1"></span>'
        + '<button type="button" class="pref-btn" data-act="apple-check">Check again</button>';
    } else if (v === 'building') {
      body.innerHTML = buildView();
      foot.innerHTML = S.info?.build?.state === 'failed'
        ? '<button type="button" class="pref-btn" data-act="home">‹ Back</button>' : '';
    }
  }

  function sourceRow(s, i) {
    const name = s.kind === 'apple' ? 'Apple Photos library' : s.path.split(/[\\/]/).filter(Boolean).pop() || s.path;
    const what = { folder: 'Folder', apple: 'Apple Photos', takeout: 'Google Takeout' }[s.kind];
    return `<div class="pref-row setup-src"><span class="sb-ico">${ICON[s.kind === 'takeout' ? 'zip' : s.kind]}</span>
      <span class="pr-name"><b>${esc(name)}</b> <span class="pr-meta">${esc(what)}</span><br><span class="sb-path">${esc(s.path)}</span></span>
      <span class="pr-acts"><button type="button" class="pref-btn" data-act="remove" data-i="${i}" aria-label="Remove ${esc(name)}">Remove</button></span></div>`;
  }

  function startView() {
    const info = S.info || {};
    const ap = info.applePhotos || {};
    const canRead = info.canReadFolders !== false;
    const card = (act, icon, title, text, off) => `<button type="button" class="setup-card" data-act="${act}"${off ? ' disabled' : ''}>
      <span class="sb-ico">${ICON[icon]}</span><span><b>${title}</b><span class="pref-help">${text}</span></span></button>`;
    const L = info.labels || {};
    const canLabel = L.classifier || /download/.test(L.why || '');
    const labelWhat = L.classifier === 'vision' ? 'with Apple’s Vision' : 'with a small image model (downloaded once, 14 MB)';
    return `<div class="setup-intro">
        ${S.welcome ? '<h3>Where are your photos?</h3>' : '<h3>Where Life Atlas reads your photos</h3>'}
        <p class="pref-help">Life Atlas reads when and where each photo was taken, right where the photos are. Nothing is copied, changed or uploaded. Add as many places as you like.</p>
      </div>
      <div class="setup-cards">
        ${card('add-folder', 'folder', 'A folder', 'Pictures, an external drive, a network drive, OneDrive or Dropbox… with all its subfolders.', !canRead)}
        ${info.platform === 'darwin' ? card('add-apple', 'apple', 'Apple Photos', ap.available ? 'Your Photos library on this Mac, with the names from its People album.' : 'No Photos library found in your Pictures folder. Pick one with “A folder”.', !ap.available) : ''}
        ${card('add-takeout', 'zip', 'Google Photos', 'The .zip files of a Google Takeout export (takeout.google.com), or the folder they unzip to.')}
      </div>
      ${canRead ? '' : '<p class="pref-help bad">Photo folders can’t be read: Pillow isn’t installed. Close this window and run the start script again.</p>'}
      ${S.sources.length ? `<h4>Reading from</h4><div class="pref-list">${S.sources.map(sourceRow).join('')}</div>` : ''}
      ${S.sources.length ? `<label class="setup-check"><input type="checkbox" id="setup-labels"${S.labels && canLabel ? ' checked' : ''}${canLabel ? '' : ' disabled'}>
        <span>Recognize activities in the photos (beach, hiking, food, concerts…), on this computer ${esc(canLabel ? labelWhat : '')}
        ${canLabel ? '' : `<span class="pref-help">Not available: ${esc(L.why || '')}.</span>`}</span></label>` : ''}
      ${S.error ? `<p class="pref-help bad">${esc(S.error)}</p>` : ''}`;
  }
  function startFoot() {
    const demo = S.welcome || S.info?.sources?.demo;
    return `${demo ? `<button type="button" class="pref-btn" data-act="demo">${ICON.demo} Try the demo first</button>` : ''}
      <span style="flex:1"></span>
      ${S.welcome ? '' : '<button type="button" class="pref-btn" data-act="cancel">Cancel</button>'}
      <button type="button" class="pref-btn primary" data-act="build"${S.sources.length ? '' : ' disabled'}>${S.info?.hasData && !S.info?.sources?.demo ? 'Rebuild with these' : 'Build my atlas'}</button>`;
  }

  function browseView() {
    const d = S.dir;
    const places = (S.info?.places || []).map((p) => `<button type="button" class="sb-place${d && d.path === p.path ? ' on' : ''}" data-act="go" data-path="${esc(p.path)}">${esc(p.name)}</button>`).join('');
    let list = '';
    if (d) {
      const row = (ico, name, act, path, extra = '', btn = '') => `<div class="pref-row"><span class="sb-ico">${ICON[ico]}</span>
        <button type="button" class="sb-name" data-act="${act}" data-path="${esc(path)}">${esc(name)}${extra}</button>
        <span class="pr-acts">${btn}</span></div>`;
      const useBtn = (path, kind, label = 'Add') => `<button type="button" class="pref-btn" data-act="pick" data-kind="${kind}" data-path="${esc(path)}">${label}</button>`;
      list = [
        ...(d.libraries || []).map((l) => row('apple', l.name, S.info?.platform === 'darwin' ? 'pick-lib' : 'go', l.path, ' <span class="pr-meta">Photos library</span>',
          S.info?.platform === 'darwin' ? useBtn(l.path, 'apple') : '')),
        ...(d.archives || []).map((a) => row('zip', a.name, 'pick-zip', a.path, ` <span class="pr-meta">${num(a.mb)} MB</span>`, useBtn(a.path, 'takeout'))),
        ...(d.dirs || []).map((f) => row('folder', f.name, 'go', f.path, '', S.mode === 'folder' ? useBtn(f.path, 'folder') : '')),
      ].join('') || '<p class="pref-help sb-empty">No folders here.</p>';
    }
    return `<div class="sb">
      <nav class="sb-places" aria-label="Places">${places}</nav>
      <div class="sb-main">
        <div class="sb-bar">
          <button type="button" class="pref-btn" data-act="up"${d?.parent ? '' : ' disabled'} aria-label="Up one folder" title="Up one folder">↑</button>
          <input id="setup-path" class="pref-search" value="${esc(d?.path || '')}" spellcheck="false" aria-label="Folder path (type or paste one, then Enter)">
        </div>
        ${S.mode === 'takeout' ? '<p class="pref-help">Pick the Takeout .zip files (all parts), or the folder they unzipped to.</p>' : ''}
        <div class="sb-list" role="list">${S.busy ? '<p class="setup-wait"><span class="spin"></span></p>' : list}</div>
        ${S.error ? `<p class="pref-help bad">${esc(S.error)}</p>` : ''}
      </div></div>`;
  }
  function browseFoot() {
    const d = S.dir;
    const zips = (d?.archives || []).length;
    const here = d ? (d.images ? `${num(d.images)}${d.more ? '+' : ''} photos in this folder, plus its subfolders` : 'Subfolders are included') : '';
    return `<button type="button" class="pref-btn" data-act="home">‹ Back</button>
      <span class="sb-count">${esc(here)}</span><span style="flex:1"></span>
      ${S.mode === 'takeout' && zips > 1 ? `<button type="button" class="pref-btn" data-act="pick-all-zips">Add all ${zips} .zip files</button>` : ''}
      <button type="button" class="pref-btn primary" data-act="pick" data-kind="${S.mode}" data-path="${esc(d?.path || '')}"${d ? '' : ' disabled'}>Use this folder</button>`;
  }

  function appleView() {
    const ap = S.info?.applePhotos || {};
    const app = esc(ap.app || 'Terminal');
    return `<div class="setup-intro"><h3>Allow reading your Photos library</h3>
      <p class="pref-help">macOS protects the Photos library, so it needs your OK once. Life Atlas only reads it; it doesn't change anything in Photos.</p>
      <ol class="setup-steps">
        <li>Open <b>System Settings › Privacy &amp; Security › Full Disk Access</b>. <button type="button" class="pref-btn" data-act="open-privacy">Open it</button></li>
        <li>Turn on <b>${app}</b> (the app the start script runs in). If it isn't listed, add it with <b>+</b>.</li>
        <li>Quit ${app} completely (⌘Q) and double-click <b>start.command</b> again. Then come back here.</li>
      </ol>
      ${S.error ? `<p class="pref-help bad">${esc(S.error)}</p>` : ''}</div>`;
  }

  function buildView() {
    const b = S.info?.build || {};
    if (b.state === 'failed') {
      return `<div class="setup-intro"><h3>The build didn't finish</h3><p class="pref-help bad">${esc((b.error || '').split('\n').slice(-1)[0])}</p>
        <details><summary class="pref-help">Details</summary><pre class="setup-log">${esc(b.error || '')}</pre></details></div>`;
    }
    if (b.state === 'done') return '<p class="setup-wait">Done. Opening your atlas…</p>';
    return `<div class="setup-intro"><h3>Building your atlas</h3>
      <p class="pref-help">Reading dates and places${S.labels ? ' and looking at the photos' : ''}. A few seconds for a small library; for tens of thousands of photos, a few minutes the first time (it remembers what it read).</p>
      <p class="setup-wait"><span class="spin"></span> <span>${esc(b.step || 'Starting')}</span></p></div>`;
  }

  // ------------------------------------------------------------ actions
  function browse(path) {
    S.view = 'browse';
    S.busy = true;
    S.error = '';
    render();
    api(`setup/list${path ? `?path=${encodeURIComponent(path)}` : ''}`).then((d) => {
      S.dir = d;
      S.busy = false;
      render();
    }, (e) => {
      S.busy = false;
      S.error = e.message;
      render();
    });
  }
  function add(kind, path) {
    if (!path || S.sources.some((s) => s.path === path)) return;
    if (kind === 'folder') {  // a folder inside one already picked (or around it) would be read twice
      const sep = S.info?.sep || '/';
      const inside = (a, b) => a === b || a.startsWith(b.endsWith(sep) ? b : b + sep);
      S.sources = S.sources.filter((s) => !(s.kind === 'folder' && inside(s.path, path)));
      if (S.sources.some((s) => s.kind === 'folder' && inside(path, s.path))) return;
    }
    S.sources.push({ kind, path });
  }
  function onClick(e) {
    const b = e.target.closest('[data-act]');
    if (!b || b.disabled) return;
    const act = b.dataset.act, path = b.dataset.path;
    S.error = '';
    if (act === 'retry') open({ welcome: S.welcome });
    else if (act === 'cancel') close();
    else if (act === 'home') { S.view = 'start'; render(); }
    else if (act === 'add-folder') { S.mode = 'folder'; browse(S.dir?.path || (S.info?.places || []).find((p) => /Pictures/.test(p.name))?.path); }
    else if (act === 'add-takeout') { S.mode = 'takeout'; browse((S.info?.places || []).find((p) => p.name === 'Downloads')?.path || S.dir?.path); }
    else if (act === 'add-apple') {
      const ap = S.info?.applePhotos || {};
      if (ap.access === 'ok') { add('apple', ap.path); render(); } else { S.view = 'apple'; render(); }
    } else if (act === 'apple-check') {
      api('setup').then((info) => {
        S.info = info;
        if (info.applePhotos?.access === 'ok') { add('apple', info.applePhotos.path); S.view = 'start'; } else S.error = `Still no access. Quit ${info.applePhotos?.app || 'Terminal'} and start Life Atlas again after turning it on.`;
        render();
      });
    } else if (act === 'open-privacy') api('setup/open-privacy', {}).catch((err) => { S.error = err.message; render(); });
    else if (act === 'go') browse(path);
    else if (act === 'up') browse(S.dir?.parent);
    else if (act === 'pick' || act === 'pick-zip' || act === 'pick-lib') {
      const kind = act === 'pick-zip' ? 'takeout' : act === 'pick-lib' ? 'apple' : b.dataset.kind;
      add(kind, path);
      S.view = 'start';
      render();
    } else if (act === 'pick-all-zips') {
      (S.dir?.archives || []).forEach((a) => add('takeout', a.path));
      S.view = 'start';
      render();
    } else if (act === 'remove') { S.sources.splice(Number(b.dataset.i), 1); render(); }
    else if (act === 'build' || act === 'demo') build(act === 'demo');
  }

  function build(demo) {
    const body = demo ? { demo: true } : {
      folders: S.sources.filter((s) => s.kind === 'folder').map((s) => s.path),
      takeout: S.sources.filter((s) => s.kind === 'takeout').map((s) => s.path),
      applePhotos: S.sources.find((s) => s.kind === 'apple')?.path || false,
      labels: !!S.labels && !!$('setup-labels') && !$('setup-labels').disabled,
    };
    api('setup/build', body).then((st) => {
      S.info.build = st;
      S.view = 'building';
      render();
      watch();
    }, (err) => { S.error = err.message; render(); });
  }
  function watch() {
    clearTimeout(S.timer);
    S.timer = setTimeout(() => api('setup/build').then((st) => {
      S.info.build = st;
      render();
      if (st.state === 'running') watch();
      else if (st.state === 'done') setTimeout(() => location.reload(), 600);
    }, () => watch()), 700);
  }

  window.LifeAtlasSetup = { open, close };
})();

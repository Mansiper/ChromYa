(() => {
  const $ = (id) => document.getElementById(id);
  const stage = $('stage');
  const view = $('view');
  const flow = $('flow');
  const THEMES = ['light', 'sepia', 'dark'];
  const DEFAULTS = { theme: 'light', fontSize: 19, font: 'serif', spread: 0 }; // spread 0 = auto

  let S = { ...DEFAULTS };
  let book = null;
  let bookId = null;
  let loadingId = null;
  let starts = [];
  let tocPages = [];
  let totalW = 0;
  let N = 1;
  let colW = 600;
  let gap = 48;
  let step = 648;
  let ncols = 1;
  let spreads = 1;
  let page = 0;
  let returnPage = null;
  let saveTimer = null;
  let curChap = -2;
  let tocItems = [];

  // ------------------------------------------------------------ storage
  const idbReady = new Promise((res, rej) => {
    const r = indexedDB.open('books', 1);
    r.onupgradeneeded = () => r.result.createObjectStore('files');
    r.onsuccess = () => res(r.result);
    r.onerror = () => rej(r.error);
  });
  const idb = async (mode, fn) => {
    const db = await idbReady;
    return new Promise((res, rej) => {
      const tx = db.transaction('files', mode);
      const rq = fn(tx.objectStore('files'));
      tx.oncomplete = () => res(rq && rq.result);
      tx.onerror = () => rej(tx.error);
    });
  };
  const idbGet = (k) => idb('readonly', (s) => s.get(k));
  const idbPut = (k, v) => idb('readwrite', (s) => s.put(v, k));
  const idbDel = (k) => idb('readwrite', (s) => s.delete(k));

  const getLib = async () => (await chrome.storage.local.get({ library: {} })).library;
  async function touchLib(id, patch) {
    const lib = await getLib();
    lib[id] = { ...(lib[id] || {}), ...patch, t: Date.now() };
    const ids = Object.keys(lib).sort((a, b) => lib[b].t - lib[a].t);
    for (const old of ids.slice(30)) {
      delete lib[old];
      idbDel(old).catch(() => {});
    }
    await chrome.storage.local.set({ library: lib });
  }
  const saveSettings = () => chrome.storage.local.set({ reader: S });

  // ------------------------------------------------------------ UI helpers
  function showMsg(text, isError) {
    const m = $('msg');
    m.textContent = text;
    m.className = isError ? 'error' : '';
    m.hidden = false;
  }
  const hideMsg = () => ($('msg').hidden = true);

  function applySettings() {
    document.body.dataset.theme = S.theme;
    document.body.dataset.font = S.font;
    document.documentElement.style.setProperty('--fs', S.fontSize + 'px');
    document.body.classList.toggle('nobars', !!S.hideBars);
    $('b-font').value = S.font;
  }

  function nameOf(id) {
    const last = id.split('|')[0].split('?')[0].split('/').pop();
    try {
      return decodeURIComponent(last);
    } catch {
      return last;
    }
  }

  const clamp = (v, a, b) => Math.max(a, Math.min(b, v));

  // ------------------------------------------------------------ pagination
  function metrics() {
    const sw = stage.clientWidth;
    const sh = stage.clientHeight;
    N = S.spread || (sw >= 1000 ? 2 : 1);
    const base = N === 2 ? Math.max(40, Math.round(sw * 0.05)) : 48;
    const padX = Math.max(70, Math.round(base / 3)); // side margins
    const padY = 24;
    gap = Math.round(base / 2); // gap between columns is half of it
    colW = clamp(Math.floor((sw - 2 * padX - (N - 1) * gap) / N), 200, N === 2 ? 1000 : 700);
    const V = N * colW + (N - 1) * gap;
    const H = Math.max(200, sh - 2 * padY);
    step = V + gap;
    Object.assign(view.style, {
      left: Math.round((sw - V) / 2) + 'px',
      top: padY + 'px',
      width: V + 'px',
      height: H + 'px',
    });
    flow.style.setProperty('--colw', colW + 'px');
    flow.style.setProperty('--gap', gap + 'px');
    flow.style.setProperty('--h', H - 8 + 'px');
  }

  function imagesReady() {
    const imgs = [...flow.querySelectorAll('img')].filter((i) => !i.complete);
    if (!imgs.length) return Promise.resolve();
    const all = Promise.all(
      imgs.map(
        (i) =>
          new Promise((r) => {
            i.addEventListener('load', r, { once: true });
            i.addEventListener('error', r, { once: true });
          })
      )
    );
    return Promise.race([all, new Promise((r) => setTimeout(r, 8000))]);
  }

  const leftOf = (el) => {
    const r = el.getClientRects()[0];
    return r ? r.left - flow.getBoundingClientRect().left : null;
  };

  function measure() {
    starts = book.units.map((u) => leftOf(u) ?? 0);
    totalW = flow.scrollWidth;
    ncols = Math.max(1, Math.round((totalW + gap) / (colW + gap)));
    spreads = Math.ceil(ncols / N);
    tocPages = book.toc.map((t) => {
      const el = document.getElementById(t.id);
      const x = el ? leftOf(el) : null;
      return x == null ? 0 : clamp(Math.floor((x + 1) / step), 0, spreads - 1);
    });
  }

  function currentAnchor() {
    if (!starts.length) return null;
    const x = page * step;
    let u = 0;
    for (let i = 0; i < starts.length; i++) {
      if (starts[i] <= x + 1) u = i;
      else break;
    }
    const end = u + 1 < starts.length ? starts[u + 1] : totalW;
    const span = Math.max(1, end - starts[u]);
    return { u, f: clamp((x - starts[u]) / span, 0, 1) };
  }

  // exact text position at the top-left of the visible page (survives any re-layout)
  function caretAnchor() {
    const r = view.getBoundingClientRect();
    const range = document.caretRangeFromPoint(r.left + 3, r.top + 3);
    return range && flow.contains(range.startContainer) && range.startContainer !== flow ? range : null;
  }

  function pageFromAnchor(a) {
    if (a.range) {
      const rc = a.range.getClientRects()[0] || a.range.getBoundingClientRect();
      if (rc && (rc.width || rc.height)) {
        const x = rc.left - flow.getBoundingClientRect().left;
        return clamp(Math.floor((x + 1) / step), 0, spreads - 1);
      }
    }
    const u = clamp(a.u, 0, starts.length - 1);
    const end = u + 1 < starts.length ? starts[u + 1] : totalW;
    const x = starts[u] + a.f * Math.max(1, end - starts[u]);
    return clamp(Math.floor((x + 1) / step), 0, spreads - 1);
  }

  async function layout(anchor) {
    if (!book) return;
    metrics();
    view.scrollLeft = 0;
    await imagesReady();
    measure();
    if (anchor) page = pageFromAnchor(anchor);
    apply(false);
    buildTocHighlight();
  }

  function apply(animate) {
    page = clamp(page, 0, spreads - 1);
    // scrolling a clipped box avoids promoting the whole book to one giant compositor layer
    view.scrollLeft = page * step;

    const first = page * N + 1;
    $('b-seek').max = String(Math.max(0, spreads - 1));
    $('b-seek').value = String(page);
    $('b-pg').value = String(first);
    $('b-pg').max = String(ncols);
    $('b-total').textContent = String(ncols);
    $('b-pct').textContent = Math.round((100 * page) / Math.max(1, spreads - 1)) + '%';

    let cur = -1;
    for (let i = 0; i < tocPages.length; i++) {
      if (tocPages[i] <= page) cur = i;
    }
    if (cur !== curChap) {
      curChap = cur;
      $('b-chap').textContent = cur >= 0 ? book.toc[cur].title : '';
      tocItems.forEach((el, i) => el.classList.toggle('current', i === cur));
    }
    scheduleSave();
  }

  const go = (d) => {
    const np = clamp(page + d, 0, spreads - 1);
    if (np === page) return;
    page = np;
    apply(true);
  };

  function gotoId(id) {
    const el = document.getElementById(id);
    if (!el) return;
    const x = leftOf(el);
    if (x == null) return;
    returnPage = page;
    $('b-back').hidden = false;
    page = clamp(Math.floor((x + 1) / step), 0, spreads - 1);
    apply(true);
  }

  function scheduleSave() {
    clearTimeout(saveTimer);
    saveTimer = setTimeout(flushSave, 500);
  }
  function flushSave() {
    clearTimeout(saveTimer);
    if (!book || !bookId) return;
    const a = currentAnchor();
    if (a) touchLib(bookId, { u: a.u, f: a.f, pct: Math.round((100 * page) / Math.max(1, spreads - 1)) });
  }

  // ------------------------------------------------------------ contents
  function buildToc() {
    const list = $('toc-list');
    list.replaceChildren();
    curChap = -2;
    book.toc.forEach((t) => {
      const d = document.createElement('div');
      d.className = 'toc-item';
      d.style.paddingLeft = 14 + t.depth * 16 + 'px';
      d.textContent = t.title;
      d.addEventListener('click', () => {
        $('toc').hidden = true;
        returnPage = null;
        $('b-back').hidden = true;
        const el = document.getElementById(t.id);
        const x = el && leftOf(el);
        if (x != null) {
          page = clamp(Math.floor((x + 1) / step), 0, spreads - 1);
          apply(true);
        }
      });
      list.append(d);
    });
    tocItems = [...list.children];
  }
  function buildTocHighlight() {
    const cur = document.querySelector('.toc-item.current');
    if (cur && !$('toc').hidden) cur.scrollIntoView({ block: 'center' });
  }
  function toggleToc() {
    $('toc').hidden = !$('toc').hidden;
    buildTocHighlight();
  }

  // ------------------------------------------------------------ opening books
  function showHome() {
    flushSave();
    book = null;
    bookId = null;
    flow.replaceChildren();
    window.__smartReader?.stop();
    document.title = 'Books';
    document.body.classList.add('home');
    hideMsg();
    renderRecent();
  }

  async function renderRecent() {
    const lib = await getLib();
    const box = $('recent');
    box.replaceChildren();
    const ids = Object.keys(lib).sort((a, b) => lib[b].t - lib[a].t);
    if (!ids.length) {
      box.textContent = 'Nothing yet.';
      return;
    }
    ids.forEach((id, i) => {
      const b = lib[id];
      const row = document.createElement('div');
      row.className = 'item' + (i === 0 ? ' first' : '');
      const meta = document.createElement('div');
      meta.className = 'meta';
      const t = document.createElement('div');
      t.className = 't';
      t.textContent = (i === 0 ? '▶ ' : '') + (b.title || nameOf(id));
      const a = document.createElement('div');
      a.className = 'a';
      a.textContent = [b.author, b.pct != null ? b.pct + '%' : ''].filter(Boolean).join(' · ');
      meta.append(t, a);
      const del = document.createElement('button');
      del.textContent = '✕';
      del.title = 'Remove from library';
      del.addEventListener('click', async (e) => {
        e.stopPropagation();
        const l = await getLib();
        delete l[id];
        await chrome.storage.local.set({ library: l });
        idbDel(id).catch(() => {});
        renderRecent();
      });
      row.append(meta, del);
      row.addEventListener('click', () => (location.hash = '#' + encodeURIComponent(id)));
      box.append(row);
    });
  }

  async function openById(id) {
    if (loadingId === id) return;
    loadingId = id;
    showMsg('Loading…');
    try {
      const rec = await idbGet(id);
      let blob = rec && rec.blob;
      if (!blob) {
        if (!/^(https?|file|ftp):/i.test(id)) throw new Error('The file is no longer in the library. Open it again.');
        let res;
        try {
          res = await fetch(id);
        } catch {
          throw new Error(
            id.startsWith('file:')
              ? 'Cannot read the local file. Enable "Allow access to file URLs" for this extension on chrome://extensions.'
              : 'Download failed.'
          );
        }
        if (!res.ok) throw new Error('HTTP ' + res.status);
        blob = await res.blob();
        await idbPut(id, { blob });
      }
      const parsed = await BookFormats.parseBook(await blob.arrayBuffer());
      const lib = await getLib();
      const saved = lib[id];

      flushSave();
      book = parsed;
      bookId = id;
      returnPage = null;
      $('b-back').hidden = true;
      $('toc').hidden = true;
      const name = nameOf(id);
      document.title = book.title || name || 'Book';
      $('b-title').textContent = [book.title, book.author].filter(Boolean).join(' — ') || name;
      flow.lang = book.lang || '';
      document.documentElement.lang = book.lang || 'en'; // used by translate / read aloud to pick the language
      window.__smartReader?.stop();
      flow.replaceChildren(...book.units);
      buildToc();
      document.body.classList.remove('home');
      page = 0;
      await new Promise((r) => requestAnimationFrame(r));
      await layout(saved && saved.u != null ? { u: saved.u, f: saved.f } : null);
      hideMsg();
      await touchLib(id, { title: book.title || name, author: book.author });
    } catch (e) {
      console.error(e);
      showMsg('Cannot open the book: ' + (e.message || e), true);
      document.body.classList.remove('home');
      setTimeout(() => {
        if ($('msg').className === 'error') {
          location.hash = '';
        }
      }, 4000);
    } finally {
      loadingId = null;
    }
  }

  function route() {
    const id = decodeURIComponent(location.hash.slice(1));
    if (!id) return showHome();
    if (id === bookId && book) return;
    openById(id);
  }

  async function openFile(file) {
    const id = `${file.name}|${file.size}`;
    await idbPut(id, { blob: file });
    const hash = '#' + encodeURIComponent(id);
    if (location.hash === hash) {
      bookId = null;
      route();
    } else location.hash = hash;
  }

  // ------------------------------------------------------------ events
  window.addEventListener('hashchange', route);
  window.addEventListener('pagehide', flushSave);
  document.addEventListener('visibilitychange', () => document.hidden && flushSave());

  let resizeTimer;
  window.addEventListener('resize', () => {
    clearTimeout(resizeTimer);
    resizeTimer = setTimeout(() => book && layout(currentAnchor()), 150);
  });

  $('open').addEventListener('click', () => $('file').click());
  $('file').addEventListener('change', () => {
    const f = $('file').files[0];
    if (f) openFile(f);
    $('file').value = '';
  });
  window.addEventListener('dragover', (e) => {
    e.preventDefault();
    $('drop').classList.add('over');
  });
  window.addEventListener('dragleave', () => $('drop').classList.remove('over'));
  window.addEventListener('drop', (e) => {
    e.preventDefault();
    $('drop').classList.remove('over');
    const f = e.dataTransfer.files[0];
    if (f) openFile(f);
  });

  $('b-lib').addEventListener('click', () => (location.hash = ''));
  $('b-toc').addEventListener('click', toggleToc);
  $('toc-close').addEventListener('click', () => ($('toc').hidden = true));
  $('b-back').addEventListener('click', () => {
    if (returnPage == null) return;
    page = returnPage;
    returnPage = null;
    $('b-back').hidden = true;
    apply(true);
  });

  const reflow = () => {
    const a = currentAnchor();
    if (a) a.range = caretAnchor();
    saveSettings();
    applySettings();
    layout(a);
  };
  $('b-view').addEventListener('click', () => {
    S.spread = N === 2 ? 1 : 2;
    reflow();
  });
  $('b-fminus').addEventListener('click', () => {
    S.fontSize = clamp(S.fontSize - 1, 12, 36);
    reflow();
  });
  $('b-fplus').addEventListener('click', () => {
    S.fontSize = clamp(S.fontSize + 1, 12, 36);
    reflow();
  });
  $('b-font').addEventListener('change', () => {
    S.font = $('b-font').value;
    reflow();
  });
  const toggleBars = () => {
    const a = currentAnchor();
    if (a) a.range = caretAnchor();
    peek(false);
    S.hideBars = !S.hideBars;
    saveSettings();
    applySettings();
    if (book) layout(a);
  };
  $('b-hide').addEventListener('click', toggleBars);
  $('b-show').addEventListener('click', () => {
    peek(false);
    toggleBars();
  });

  // hover the corner button for 1s: panels slide over the text (no re-layout); leave the panel: they hide
  let peekTimer = 0;
  const peek = (on) => {
    clearTimeout(peekTimer);
    document.body.classList.toggle('peek', on);
  };
  $('b-show').addEventListener('mouseenter', () => {
    clearTimeout(peekTimer);
    peekTimer = setTimeout(() => peek(true), 1000);
  });
  $('b-show').addEventListener('mouseleave', () => clearTimeout(peekTimer));
  const peekLeave = (e) => {
    if (!document.body.classList.contains('peek')) return;
    const to = e.relatedTarget;
    if (to && (to.closest?.('#top') || to.closest?.('#bottom'))) return;
    if (document.activeElement && document.activeElement.matches('select, input')) return;
    peek(false);
  };
  $('top').addEventListener('mouseleave', peekLeave);
  $('bottom').addEventListener('mouseleave', peekLeave);
  const nextTheme = () => {
    S.theme = THEMES[(THEMES.indexOf(S.theme) + 1) % THEMES.length];
    saveSettings();
    applySettings();
  };
  $('b-theme').addEventListener('click', nextTheme);
  $('b-fs').addEventListener('click', () =>
    document.fullscreenElement ? document.exitFullscreen() : document.documentElement.requestFullscreen()
  );

  $('b-seek').addEventListener('input', () => {
    page = Number($('b-seek').value);
    apply(false);
  });
  $('b-seek').addEventListener('change', () => $('b-seek').blur());
  $('b-pg').addEventListener('change', () => {
    page = Math.floor((clamp(Number($('b-pg').value) || 1, 1, ncols) - 1) / N);
    apply(true);
    $('b-pg').blur();
  });

  // links work (footnotes); clicking the text itself does nothing
  stage.addEventListener('click', (e) => {
    const a = e.target.closest && e.target.closest('a');
    if (a) {
      e.preventDefault();
      if (a.dataset.goto) gotoId(a.dataset.goto);
      return;
    }
    $('toc').hidden = true;
  });

  let wheelLock = 0;
  stage.addEventListener(
    'wheel',
    (e) => {
      e.preventDefault();
      const now = Date.now();
      if (now - wheelLock < 220 || !e.deltaY) return;
      wheelLock = now;
      go(e.deltaY > 0 ? 1 : -1);
    },
    { passive: false }
  );

  document.addEventListener('keydown', (e) => {
    if (!book || e.ctrlKey || e.metaKey || e.altKey) return;
    if (e.target.matches && e.target.matches('input[type=number], select')) return;
    const k = e.key;
    if (k === 'ArrowRight' || k === 'PageDown' || k === 'ArrowDown' || (k === ' ' && !e.shiftKey)) go(1);
    else if (k === 'ArrowLeft' || k === 'PageUp' || k === 'ArrowUp' || (k === ' ' && e.shiftKey)) go(-1);
    else if (k === 'Home') {
      page = 0;
      apply(true);
    } else if (k === 'End') {
      page = spreads - 1;
      apply(true);
    } else if (k === '+' || k === '=') $('b-fplus').click();
    else if (k === '-') $('b-fminus').click();
    else if (k === 't' || k === 'T') nextTheme();
    else if (k === 'c' || k === 'C') toggleToc();
    else if (k === 'h' || k === 'H') toggleBars();
    else if (k === 'Escape') $('toc').hidden = true;
    else return;
    e.preventDefault();
  });

  // ------------------------------------------------------------ translate / read aloud
  // Paragraphs from the current page to the end of the book (used by reader.js).
  window.__bookParagraphs = () => {
    if (!book) return [];
    const x = page * step;
    const left = flow.getBoundingClientRect().left;
    const out = [];
    for (const el of flow.querySelectorAll('h1,h2,h3,h4,h5,h6,p,li,pre')) {
      if (el.tagName === 'LI' && el.querySelector('p')) continue;
      if (![...el.getClientRects()].some((r) => r.right - left > x + 1)) continue;
      const t = el.textContent.replace(/\s+/g, ' ').trim();
      if (t.length > 1) out.push(t);
    }
    return out;
  };

  function toggleReadAloud() {
    if (!book) return;
    if (window.__smartReader) return window.__smartReader.toggle();
    const s = document.createElement('script');
    s.src = 'reader.js'; // starts reading as soon as it loads
    document.head.append(s);
  }

  chrome.runtime.onMessage.addListener((msg) => {
    if (msg?.type === 'book-translate') window.__smartTranslate.show(msg.text);
    else if (msg?.type === 'book-read') toggleReadAloud();
  });

  // ------------------------------------------------------------ start
  (async () => {
    const stored = (await chrome.storage.local.get({ reader: {} })).reader;
    S = { ...DEFAULTS, ...stored };
    applySettings();
    route();
  })();
})();

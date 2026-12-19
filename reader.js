// Injected on demand (toolbar button / Alt+Shift+L). Extracts the article, removes ads, reads it aloud
// with the browser's speech engine or a remote / local voice engine chosen in Options (see tts.js).
(() => {
  if (window.__smartReader) return window.__smartReader.toggle();

  const AD_RE =
    /^(advertisement|advertising|sponsored( content)?|реклама|на правах рекламы|подпишитесь|подписаться на|читайте также|читайте еще|читайте ещё|read also|read more:|related (articles|stories)|sign up for|subscribe to|share this|follow us|click here to)/i;

  let active = false;
  let session = 0;
  let paras = [];
  let chunks = [];
  let pos = 0;
  let paused = false;
  let rate = 1;
  let lang = 'en-US';
  let engine = 'browser'; // 'browser' | 'remote' (any engine served by the background worker)
  let voiceLabel = '';
  let maxChunk = 700;
  let notice = '';
  let host = null;
  let ui = null;
  let cur = null; // current <audio> controller (remote engine)
  let needGesture = false;
  const audioCache = new Map();


  function buildUI() {
    host = document.createElement('div');
    host.style.cssText = 'all:initial;position:fixed;right:16px;bottom:16px;z-index:2147483647;';
    const root = host.attachShadow({ mode: 'open' });
    const css = `
      .box{font:13px system-ui,sans-serif;color:#fff;background:rgba(25,27,33,.96);border-radius:12px;padding:10px 12px;width:300px;box-shadow:0 6px 24px rgba(0,0,0,.4)}
      .row{display:flex;gap:6px;align-items:center}
      button,select{background:#3a3e4a;color:#fff;border:0;border-radius:6px;padding:5px 9px;font-size:13px;cursor:pointer}
      button:hover{background:#4d5262}
      .txt{margin-top:8px;max-height:5.2em;overflow:hidden;opacity:.85;line-height:1.3;white-space:pre-wrap}
      .sp{flex:1}
    `;
    try {
      const sheet = new CSSStyleSheet();
      sheet.replaceSync(css);
      root.adoptedStyleSheets = [sheet];
    } catch {
      const st = document.createElement('style');
      st.textContent = css;
      root.append(st);
    }
    const mk = (tag, props = {}, ...kids) => {
      const e = document.createElement(tag);
      Object.assign(e, props);
      e.append(...kids);
      return e;
    };
    const prev = mk('button', { textContent: '⏮', title: 'Previous paragraph' });
    const play = mk('button', { textContent: '❚❚', title: 'Pause / resume' });
    const next = mk('button', { textContent: '⏭', title: 'Next paragraph' });
    const speed = mk('select', { title: 'Speech rate' });
    [0.75, 1, 1.25, 1.5, 1.75, 2, 2.5].forEach((r) => speed.append(mk('option', { value: r, textContent: `${r}×` })));
    const close = mk('button', { textContent: '✕', title: 'Stop' });
    const text = mk('div', { className: 'txt', textContent: 'Getting the text…' });
    const box = mk('div', { className: 'box' }, mk('div', { className: 'row' }, prev, play, next, speed, mk('div', { className: 'sp' }), close), text);
    root.append(box);
    document.documentElement.append(host);

    prev.onclick = () => jump(-1);
    next.onclick = () => jump(1);
    close.onclick = stop;
    play.onclick = () => {
      if (needGesture && cur) {
        needGesture = false;
        paused = false;
        cur.a.play().catch(() => {});
        play.textContent = '❚❚';
        return;
      }
      paused = !paused;
      if (engine === 'remote') {
        if (cur) paused ? cur.a.pause() : cur.a.play().catch(() => {});
      } else {
        paused ? speechSynthesis.pause() : speechSynthesis.resume();
      }
      play.textContent = paused ? '▶' : '❚❚';
    };
    speed.onchange = () => {
      rate = Number(speed.value);
      chrome.storage.local.set({ rate });
      if (engine === 'remote') {
        if (cur) cur.a.playbackRate = rate;
      } else if (chunks.length) playFrom(pos);
    };
    ui = { play, speed, text };
    speed.value = String(rate);
    if (speed.value !== String(rate)) speed.value = '1';
  }

  const setStatus = (t) => ui && (ui.text.textContent = (notice ? notice + '\n' : '') + t);

  function stopAudio() {
    if (cur) cur.stop();
    cur = null;
  }

  function stop() {
    session++;
    stopAudio();
    speechSynthesis.cancel();
    audioCache.clear();
    host?.remove();
    host = ui = null;
    active = false;
    chunks = [];
  }

  function toggle() {
    if (active) stop();
    else start();
  }

  // ---- text preparation ----
  function extractParagraphs() {
    if (window.__bookParagraphs) return window.__bookParagraphs(); // book reader: text from the current page onward
    const art = new Readability(document.cloneNode(true)).parse();
    if (!art) return [];
    let list = [];
    try {
      const doc = new DOMParser().parseFromString(art.content, 'text/html');
      list = [...doc.body.querySelectorAll('h1,h2,h3,h4,h5,h6,p,li,pre')]
        .filter((el) => !(el.tagName === 'LI' && el.querySelector('p')))
        .map((el) => el.textContent);
    } catch {
      list = (art.textContent || '').split(/\n+/);
    }
    list = list.map((t) => t.replace(/\s+/g, ' ').trim()).filter((t) => t.length > 1);
    if (art.title && list[0] !== art.title) list.unshift(art.title);
    return list;
  }

  // Split a paragraph into pieces of at most `max` characters, at sentence boundaries.
  function splitText(p, max) {
    const parts = p.match(/[^.!?…]+[.!?…]*["»”)]*\s*/g) || [p];
    const out = [];
    let cur = '';
    for (const s of parts) {
      if ((cur + s).length > max && cur) {
        out.push(cur.trim());
        cur = '';
      }
      cur += s;
    }
    if (cur.trim()) out.push(cur.trim());
    const hard = max + 80;
    return out.flatMap((s) => (s.length > hard ? s.match(new RegExp(`.{1,${max}}(\\s|$)`, 'g')) || [s] : [s]));
  }

  const buildChunks = () =>
    paras.flatMap((p, i) => splitText(p, engine === 'remote' ? maxChunk : 220).map((text) => ({ text, para: i })));

  function detectLang(text) {
    const sample = text.slice(0, 2000);
    const cyr = (sample.match(/[Ѐ-ӿ]/g) || []).length;
    if (cyr / Math.max(1, sample.length) > 0.3) return 'ru-RU';
    return document.documentElement.lang || navigator.language || 'en-US';
  }

  function pickVoice() {
    const prefix = lang.slice(0, 2).toLowerCase();
    const voices = speechSynthesis.getVoices().filter((v) => v.lang.toLowerCase().startsWith(prefix));
    return voices.find((v) => /natural|online|google/i.test(v.name)) || voices[0] || null;
  }

  // ---- remote / local voice (OpenAI, custom server, ElevenLabs, Google, Kokoro) ----
  function fetchAudio(i) {
    if (i >= chunks.length) return null;
    if (!audioCache.has(i)) {
      const p = chrome.runtime.sendMessage({ type: 'tts', text: chunks[i].text, lang }).then((r) => {
        if (!r || r.error) throw new Error((r && r.error) || 'no response');
        const bin = atob(r.audio);
        const bytes = new Uint8Array(bin.length);
        for (let k = 0; k < bin.length; k++) bytes[k] = bin.charCodeAt(k);
        return { bytes, mime: r.mime || 'audio/mpeg' };
      });
      p.catch(() => audioCache.delete(i));
      audioCache.set(i, p);
    }
    return audioCache.get(i);
  }

  function fallbackToBrowser(reason) {
    engine = 'browser';
    notice = `${voiceLabel} unavailable (${String(reason).slice(0, 90)}). Using the browser voice.`;
    const para = chunks[Math.min(pos, chunks.length - 1)].para;
    chunks = buildChunks();
    const idx = chunks.findIndex((c) => c.para >= para);
    playFrom(idx < 0 ? 0 : idx);
  }

  async function stepRemote(my) {
    if (my !== session) return;
    if (pos >= chunks.length) {
      setStatus('Done.');
      setTimeout(() => my === session && stop(), 1500);
      return;
    }
    const ready = audioCache.has(pos);
    if (!ready) setStatus(pos === 0 ? `Sending text to ${voiceLabel}…` : 'Generating speech…');
    fetchAudio(pos + 1);
    fetchAudio(pos + 2);
    let clip;
    try {
      clip = await fetchAudio(pos);
    } catch (e) {
      if (my === session) fallbackToBrowser(e.message || e);
      return;
    }
    if (my !== session) return;
    setStatus(chunks[pos].text);

    const url = URL.createObjectURL(new Blob([clip.bytes], { type: clip.mime }));
    const a = new Audio(url);
    a.playbackRate = rate;
    a.preservesPitch = true;
    cur = {
      a,
      stop() {
        a.onended = a.onerror = null;
        a.pause();
        a.removeAttribute('src');
        URL.revokeObjectURL(url);
      },
    };
    a.onended = () => {
      if (my !== session) return;
      URL.revokeObjectURL(url);
      audioCache.delete(pos);
      pos++;
      stepRemote(my);
    };
    a.onerror = () => my === session && fallbackToBrowser('audio blocked by this page');
    if (!paused) {
      a.play().catch((e) => {
        if (my !== session) return;
        if (e && e.name === 'NotAllowedError') {
          needGesture = true;
          paused = true;
          if (ui) ui.play.textContent = '▶';
          setStatus('Press ▶ to start (the browser needs a click first).');
        } else fallbackToBrowser(e && e.message);
      });
    }
  }

  // ---- browser voice ----
  function stepBrowser(my, voice) {
    if (my !== session) return;
    if (pos >= chunks.length) {
      setStatus('Done.');
      setTimeout(() => my === session && stop(), 1500);
      return;
    }
    const c = chunks[pos];
    setStatus(c.text);
    const u = new SpeechSynthesisUtterance(c.text);
    u.lang = lang;
    if (voice) u.voice = voice;
    u.rate = rate;
    u.onend = () => {
      if (my !== session) return;
      pos++;
      stepBrowser(my, voice);
    };
    u.onerror = (e) => {
      if (my !== session || e.error === 'interrupted' || e.error === 'canceled') return;
      pos++;
      stepBrowser(my, voice);
    };
    speechSynthesis.speak(u);
  }

  // ---- playback control ----
  function playFrom(i) {
    const my = ++session;
    stopAudio();
    speechSynthesis.cancel();
    paused = false;
    needGesture = false;
    if (ui) ui.play.textContent = '❚❚';
    pos = Math.max(0, Math.min(i, chunks.length - 1));
    if (engine === 'remote') stepRemote(my);
    else stepBrowser(my, pickVoice());
  }

  function jump(dir) {
    if (!chunks.length) return;
    let p = chunks[pos].para + dir;
    p = Math.max(0, p);
    const target = chunks.findIndex((c) => c.para >= p);
    playFrom(target < 0 ? chunks.length - 1 : target);
  }

  async function start() {
    active = true;
    notice = '';
    // Load the saved speed before the panel is built, so the selector shows (and playback uses) the real value.
    const my0 = session;
    try {
      rate = Number((await chrome.storage.local.get({ rate: 1 })).rate) || 1;
    } catch {
      /* keep the current rate */
    }
    if (my0 !== session || !active) return;
    // If text is selected, read (and analyze) only that; otherwise extract the whole article.
    const selected = (window.getSelection()?.toString() || '').trim();
    const useSelection = selected.length > 0;
    buildUI();
    if (useSelection) {
      paras = selected
        .split(/\n+/)
        .map((t) => t.replace(/\s+/g, ' ').trim())
        .filter((t) => t.length > 1);
    } else {
      try {
        paras = extractParagraphs();
      } catch (e) {
        console.warn(e);
        paras = [];
      }
    }
    if (!paras.length) {
      setStatus(useSelection ? 'Nothing readable in the selection.' : 'No article found on this page.');
      setTimeout(stop, 2500);
      return;
    }

    const my = session;
    const { rawSelection } = await chrome.storage.local.get({ rawSelection: false });
    if (my !== session || !active) return;
    // Selected text goes straight to the voice if chosen in Options; book text is never sent for ad removal.
    const raw = (useSelection && rawSelection) || !!window.__bookParagraphs;

    if (!raw) paras = paras.filter((p) => !AD_RE.test(p));

    if (!raw) setStatus(useSelection ? 'Analyzing the selected text…' : 'Analyzing the article and removing ads…');
    try {
      if (!raw) {
      const res = await chrome.runtime.sendMessage({ type: 'clean-article', paras });
      if (my !== session || !active) return;
      if (res?.error) notice = `AI ad removal failed (${res.error.slice(0, 80)}).`;
      else if (res?.remove?.length) {
        const drop = new Set(res.remove);
        paras = paras.filter((_, i) => !drop.has(i));
      }
      }
    } catch (e) {
      console.warn(e);
    }
    if (my !== session || !active) return;

    lang = detectLang(paras.join(' '));
    // The background worker knows which engine is chosen in Options and whether it is set up.
    let eng = { engine: 'browser' };
    try {
      eng = (await chrome.runtime.sendMessage({ type: 'tts-engine' })) || eng;
    } catch (e) {
      console.warn(e);
    }
    engine = eng.engine === 'browser' ? 'browser' : 'remote';
    voiceLabel = eng.label || '';
    maxChunk = eng.maxChunk || 700;
    if (eng.notice) notice = eng.notice;
    chunks = buildChunks();
    if (!chunks.length) return stop();

    if (engine === 'browser' && !speechSynthesis.getVoices().length) {
      await new Promise((r) => {
        speechSynthesis.addEventListener('voiceschanged', r, { once: true });
        setTimeout(r, 500);
      });
    }
    if (my !== session || !active) return;
    playFrom(0);
  }

  window.__smartReader = { toggle, stop };
  start();
})();

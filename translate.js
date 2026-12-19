// Injected on demand (hotkey / context menu). Shows a small popup with a translation of the selected text,
// using Chrome's built-in on-device Translator API (free, no key). Buttons: copy, listen, improve with AI.
(() => {
  if (window.__smartTranslate) return;

  let host = null;
  let token = 0;
  let audio = null;
  let onDocDown = null;
  let onKey = null;

  const CSS = `
    .box{font:13px/1.4 system-ui,sans-serif;color:#fff;background:rgba(25,27,33,.98);border-radius:12px;padding:12px 14px;
      width:340px;max-width:calc(100vw - 24px);box-shadow:0 8px 28px rgba(0,0,0,.45);box-sizing:border-box}
    .hd{display:flex;align-items:center;gap:8px;margin-bottom:8px;font-size:12px;opacity:.7}
    .sp{flex:1}
    .out{max-height:260px;overflow:auto;white-space:pre-wrap;font-size:14px;user-select:text}
    .msg{opacity:.85}
    .err{color:#ffb4a8}
    .row{display:flex;gap:6px;margin-top:10px;flex-wrap:wrap}
    select{background:#3a3e4a;color:#fff;border:0;border-radius:6px;padding:3px 4px;font-size:12px;max-width:105px}
    button{background:#3a3e4a;color:#fff;border:0;border-radius:6px;padding:5px 10px;font-size:13px;cursor:pointer}
    button:hover{background:#4d5262}button:disabled{opacity:.5;cursor:default}
  `;

  const selectedText = () => {
    const s = (window.getSelection()?.toString() || '').trim();
    if (s) return s;
    const a = document.activeElement;
    if (a && typeof a.selectionStart === 'number' && a.selectionEnd > a.selectionStart)
      return a.value.slice(a.selectionStart, a.selectionEnd).trim();
    return '';
  };

  function anchorRect() {
    try {
      const sel = window.getSelection();
      if (sel && sel.rangeCount) {
        const r = sel.getRangeAt(0).getBoundingClientRect();
        if (r.width || r.height) return r;
      }
    } catch {
      /* ignore */
    }
    return null;
  }

  function close() {
    token++;
    stopAudio();
    host?.remove();
    host = null;
    if (onDocDown) document.removeEventListener('mousedown', onDocDown, true);
    if (onKey) document.removeEventListener('keydown', onKey, true);
    onDocDown = onKey = null;
  }

  function stopAudio() {
    if (audio) {
      audio.onended = null;
      audio.pause();
      audio = null;
    }
    speechSynthesis.cancel();
  }

  function place(rect) {
    const w = 340;
    const hh = host.getBoundingClientRect().height || 120;
    let x = rect ? rect.left : (innerWidth - w) / 2;
    let y = rect ? rect.bottom + 8 : innerHeight * 0.25;
    if (rect && y + hh > innerHeight - 8) y = Math.max(8, rect.top - hh - 8);
    x = Math.max(12, Math.min(x, innerWidth - w - 12));
    host.style.left = x + 'px';
    host.style.top = Math.max(8, y) + 'px';
  }

  async function detect(text) {
    try {
      if ('LanguageDetector' in self && (await LanguageDetector.availability()) === 'available') {
        const d = await LanguageDetector.create();
        const r = await d.detect(text.slice(0, 1000));
        if (r[0] && r[0].confidence > 0.4 && r[0].detectedLanguage !== 'und') return r[0].detectedLanguage;
      }
    } catch {
      /* fall through to the heuristic */
    }
    const sample = text.slice(0, 1000);
    const count = (re) => (sample.match(re) || []).length;
    if (count(/[Ѐ-ӿ]/g) / sample.length > 0.3) return 'ru';
    if (count(/[一-鿿]/g) / sample.length > 0.3) return 'zh';
    return (document.documentElement.lang || 'en').slice(0, 2).toLowerCase();
  }

  async function show(passed) {
    close();
    const my = ++token;
    const text = ((passed || selectedText()) + '').trim().slice(0, 5000);
    const rect = anchorRect();

    host = document.createElement('div');
    host.style.cssText = 'all:initial;position:fixed;z-index:2147483647;left:0;top:0;';
    const root = host.attachShadow({ mode: 'open' });
    const st = document.createElement('style');
    st.textContent = CSS;
    root.append(st);
    const el = (tag, props = {}, ...kids) => {
      const e = Object.assign(document.createElement(tag), props);
      e.append(...kids);
      return e;
    };
    const LANGS = ['en', 'ru', 'uk', 'de', 'fr', 'es', 'it', 'pt', 'nl', 'pl', 'cs', 'tr', 'ar', 'hi', 'zh', 'ja', 'ko'];
    let names = null;
    try {
      names = new Intl.DisplayNames(['en'], { type: 'language' });
    } catch {
      /* show codes */
    }
    const langName = (c) => {
      try {
        return (names && names.of(c)) || c;
      } catch {
        return c;
      }
    };
    const makeSelect = (withAuto) => {
      const s = el('select', { disabled: !text });
      if (withAuto) s.append(el('option', { value: 'auto', textContent: 'Auto-detect' }));
      LANGS.forEach((c) => s.append(el('option', { value: c, textContent: langName(c) })));
      return s;
    };
    const setSelect = (s, code) => {
      if (![...s.options].some((o) => o.value === code)) s.append(el('option', { value: code, textContent: langName(code) }));
      s.value = code;
    };
    const srcSel = makeSelect(true);
    const tgtSel = makeSelect(false);
    const swapBtn = el('button', { textContent: '⇄', title: 'Swap languages', disabled: !text });
    swapBtn.style.padding = '3px 7px';
    const langLabel = el('span', { textContent: '' });
    const closeBtn = el('button', { textContent: '✕', title: 'Close (Esc)' });
    const out = el('div', { className: 'out msg', textContent: text ? 'Translating…' : 'Select some text first.' });
    const copyBtn = el('button', { textContent: 'Copy', disabled: true });
    const listenBtn = el('button', { textContent: '🔊 Listen', disabled: true });
    const aiBtn = el('button', { textContent: '✨ Improve with AI', disabled: !text });
    const row = el('div', { className: 'row' }, copyBtn, listenBtn, aiBtn);
    const box = el('div', { className: 'box' }, el('div', { className: 'hd' }, srcSel, swapBtn, tgtSel, langLabel, el('div', { className: 'sp' }), closeBtn), out, row);
    root.append(box);
    document.documentElement.append(host);
    place(rect);

    closeBtn.onclick = close;
    onDocDown = (e) => {
      if (host && !e.composedPath().includes(host)) close();
    };
    onKey = (e) => e.key === 'Escape' && close();
    document.addEventListener('mousedown', onDocDown, true);
    document.addEventListener('keydown', onKey, true);
    if (!text) return;

    let result = '';
    let tgt = 'ru';
    const setResult = (t, label) => {
      result = t;
      out.className = 'out';
      out.textContent = t;
      langLabel.textContent = label || '';
      copyBtn.disabled = listenBtn.disabled = false;
      place(rect);
    };
    const setMsg = (t, err) => {
      out.className = 'out ' + (err ? 'err' : 'msg');
      out.textContent = t;
      place(rect);
    };

    copyBtn.onclick = async () => {
      try {
        await navigator.clipboard.writeText(result);
      } catch {
        const ta = document.createElement('textarea');
        ta.value = result;
        document.body.append(ta);
        ta.select();
        document.execCommand('copy');
        ta.remove();
      }
      copyBtn.textContent = 'Copied ✓';
      setTimeout(() => host && (copyBtn.textContent = 'Copy'), 1200);
    };

    listenBtn.onclick = async () => {
      if (audio || speechSynthesis.speaking) {
        stopAudio();
        listenBtn.textContent = '🔊 Listen';
        return;
      }
      listenBtn.textContent = '■ Stop';
      const done = () => host && (listenBtn.textContent = '🔊 Listen');
      try {
        // Same voice engine as read-aloud (Options); the translation is spoken in the target language.
        const eng = await chrome.runtime.sendMessage({ type: 'tts-engine' });
        if (!eng || eng.engine === 'browser') throw new Error('browser voice');
        const r = await chrome.runtime.sendMessage({ type: 'tts', text: result, lang: tgt });
        if (!r || r.error) throw new Error((r && r.error) || 'no response');
        if (my !== token) return;
        audio = new Audio(`data:${r.mime || 'audio/mpeg'};base64,${r.audio}`);
        audio.onended = () => {
          audio = null;
          done();
        };
        await audio.play();
      } catch {
        // Browser voice chosen, or the remote voice failed: use the browser voice.
        audio = null;
        const u = new SpeechSynthesisUtterance(result);
        u.lang = tgt;
        u.onend = u.onerror = done;
        speechSynthesis.speak(u);
      }
    };

    aiBtn.onclick = async () => {
      aiBtn.disabled = true;
      aiBtn.textContent = '✨ Working…';
      try {
        const r = await chrome.runtime.sendMessage({ type: 'translate-ai', text, target: tgt });
        if (my !== token) return;
        if (!r || r.error) throw new Error((r && r.error) || 'no response');
        setResult(r.text, 'AI');
        aiBtn.textContent = '✨ Done';
      } catch (e) {
        if (my !== token) return;
        setMsg(`AI translation failed: ${String(e.message || e).slice(0, 160)}`, true);
        aiBtn.disabled = false;
        aiBtn.textContent = '✨ Improve with AI';
      }
    };

    // ---- built-in translator ----
    const cfg = await chrome.storage.local.get({ translateTo: 'ru' });
    if (my !== token) return;
    tgt = (cfg.translateTo || 'ru').trim().toLowerCase();
    let src = await detect(text);
    if (my !== token) return;
    // Text already in the target language: translate it into English instead (or Russian if English is the target).
    if (src === tgt) tgt = tgt === 'en' ? 'ru' : 'en';
    setSelect(srcSel, src);
    setSelect(tgtSel, tgt);

    let dl = null;
    let rid = 0;
    const translateNow = async () => {
      const myRun = ++rid;
      const live = () => my === token && myRun === rid;
      dl?.remove();
      dl = null;
      result = '';
      copyBtn.disabled = listenBtn.disabled = true;
      langLabel.textContent = '';
      aiBtn.disabled = false;
      aiBtn.textContent = '✨ Improve with AI';
      stopAudio();
      listenBtn.textContent = '🔊 Listen';
      setMsg('Translating…');

      if (src === tgt) {
        setResult(text, '');
        return;
      }
      if (!('Translator' in self)) {
        setMsg(
          "Chrome's built-in translator is not available on this page (it needs Chrome 138+ and a secure https:// page). You can still try “Improve with AI”.",
          true
        );
        return;
      }

      const run = async (withProgress) => {
        const opts = { sourceLanguage: src, targetLanguage: tgt };
        if (withProgress)
          opts.monitor = (m) =>
            m.addEventListener('downloadprogress', (e) => live() && setMsg(`Downloading language pack… ${Math.round(e.loaded * 100)}%`));
        const tr = await Translator.create(opts);
        return tr.translate(text);
      };

      try {
        const avail = await Translator.availability({ sourceLanguage: src, targetLanguage: tgt });
        if (!live()) return;
        if (avail === 'unavailable') {
          setMsg(`The built-in translator does not support ${src} → ${tgt}. Try “Improve with AI”.`, true);
        } else if (avail === 'available') {
          const t = await run(false);
          if (live()) setResult(t, '');
        } else {
          // Language pack not downloaded yet: Chrome needs a click to start the download.
          setMsg(`The ${src} → ${tgt} language pack must be downloaded once (small, then works offline).`);
          dl = el('button', { textContent: 'Download and translate' });
          row.prepend(dl);
          dl.onclick = async () => {
            dl.remove();
            dl = null;
            try {
              const t = await run(true);
              if (live()) setResult(t, '');
            } catch (e) {
              if (live()) setMsg(`Translation failed: ${String(e.message || e).slice(0, 160)}`, true);
            }
          };
        }
      } catch (e) {
        if (live()) setMsg(`Translation failed: ${String(e.message || e).slice(0, 160)}`, true);
      }
    };

    srcSel.onchange = async () => {
      if (srcSel.value === 'auto') {
        src = await detect(text);
        if (my !== token) return;
        setSelect(srcSel, 'auto');
      } else src = srcSel.value;
      translateNow();
    };
    tgtSel.onchange = () => {
      tgt = tgtSel.value;
      chrome.storage.local.set({ translateTo: tgt }).catch(() => {}); // remembered for the next popup (same as the Options setting)
      translateNow();
    };
    swapBtn.onclick = () => {
      [src, tgt] = [tgt, src];
      setSelect(srcSel, src);
      setSelect(tgtSel, tgt);
      translateNow();
    };

    translateNow();
  }

  window.__smartTranslate = { show };
})();

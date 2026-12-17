const flag = async (name) => (await chrome.storage.local.get({ [name]: true }))[name];
const NEWTAB_URL = chrome.runtime.getURL('newtab.html');
const isBlank = (tab) =>
  [tab.url, tab.pendingUrl].some(
    (u) =>
      u &&
      (u === NEWTAB_URL ||
        u.startsWith('chrome://newtab') ||
        u.startsWith('chrome://new-tab-page') ||
        u.startsWith('chrome-search://local-ntp'))
  );

// ---- Keep zero blank new tabs, except the one you are looking at ----
let sweeping = false;
let again = false;
async function sweep(attempt = 0) {
  if (sweeping) {
    again = true;
    return;
  }
  sweeping = true;
  try {
    if (!(await flag('sweepBlank'))) return;
    const tabs = await chrome.tabs.query({});
    const stale = tabs.filter((t) => !t.active && isBlank(t)).map((t) => t.id);
    if (stale.length) await chrome.tabs.remove(stale);
  } catch (e) {
    // Clicking a tab with the mouse puts Chrome in "tab drag" state where edits fail
    // ("Tabs cannot be edited right now"). Retry until the mouse button is released.
    if (attempt < 20) setTimeout(() => sweep(attempt + 1), 150);
  } finally {
    sweeping = false;
    if (again) {
      again = false;
      sweep();
    }
  }
}
chrome.tabs.onActivated.addListener(() => sweep());
chrome.tabs.onCreated.addListener(() => setTimeout(sweep, 150));
chrome.tabs.onUpdated.addListener((id, info) => (info.url || info.status) && sweep());
chrome.windows.onFocusChanged.addListener(() => sweep());
chrome.runtime.onStartup.addListener(() => sweep());
chrome.runtime.onInstalled.addListener(() => sweep());

// ---- Open .epub / .fb2 links and files in the built-in reader instead of downloading them ----
chrome.webNavigation.onBeforeNavigate.addListener(
  async (d) => {
    if (d.frameId !== 0 || !(await flag('bookReader'))) return;
    chrome.tabs.update(d.tabId, { url: chrome.runtime.getURL('book.html') + '#' + encodeURIComponent(d.url) });
  },
  { url: [{ urlMatches: '\\.([eE][pP][uU][bB]|[fF][bB]2(\\.[zZ][iI][pP])?)(\\?.*)?$' }] }
);

// Activate a tab and focus its window. Both calls are sequential and retried, because Chrome rejects
// tab edits while the mouse button is still down ("Tabs cannot be edited right now").
async function focusTab(tab, attempt = 0) {
  try {
    await chrome.windows.update(tab.windowId, { focused: true });
    await chrome.tabs.update(tab.id, { active: true });
  } catch (e) {
    if (attempt < 20) setTimeout(() => focusTab(tab, attempt + 1), 150);
    else console.warn('Cannot focus tab:', e);
  }
}

// ---- Translate selection: context menu item + hotkey ----
chrome.runtime.onInstalled.addListener(async () => {
  await chrome.contextMenus.removeAll();
  chrome.contextMenus.create({
    id: 'translate-selection',
    title: 'Translate selection',
    contexts: ['selection'],
    visible: await flag('translate'),
  });
  chrome.contextMenus.create({
    id: 'read-selection',
    title: 'Read selection aloud',
    contexts: ['selection'],
    visible: await flag('readAloud'),
  });
});
chrome.storage.onChanged.addListener((c) => {
  if (c.translate) chrome.contextMenus.update('translate-selection', { visible: c.translate.newValue !== false }).catch?.(() => {});
  if (c.readAloud) chrome.contextMenus.update('read-selection', { visible: c.readAloud.newValue !== false }).catch?.(() => {});
});

// The book reader is an extension page, where scripts cannot be injected from outside: it has translate.js and
// reader.js built in and is driven by messages instead.
const isBook = (tab) => !!tab?.url && tab.url.startsWith(chrome.runtime.getURL('book.html'));

async function showTranslation(tabId, frameId, text, tab) {
  if (!(await flag('translate'))) return;
  if (isBook(tab)) {
    chrome.tabs.sendMessage(tabId, { type: 'book-translate', text: text || '' }).catch((e) => console.warn('Book reader not ready:', e));
    return;
  }
  try {
    const target = { tabId, frameIds: [frameId || 0] };
    await chrome.scripting.executeScript({ target, files: ['translate.js'] });
    await chrome.scripting.executeScript({ target, func: (t) => window.__smartTranslate.show(t), args: [text || ''] });
  } catch (e) {
    console.warn('Cannot translate on this page:', e);
  }
}
async function readSelection(tab, frameId) {
  if (!(await flag('readAloud'))) return;
  if (isBook(tab)) {
    chrome.tabs.sendMessage(tab.id, { type: 'book-read' }).catch((e) => console.warn('Book reader not ready:', e));
    return;
  }
  try {
    // reader.js reads the selection of the frame it runs in
    await chrome.scripting.executeScript({
      target: { tabId: tab.id, frameIds: [frameId || 0] },
      files: ['vendor/Readability.js', 'reader.js'],
    });
  } catch (e) {
    console.warn('Cannot read aloud on this page:', e);
  }
}
chrome.contextMenus.onClicked.addListener((info, tab) => {
  if (!tab) return;
  if (info.menuItemId === 'translate-selection') showTranslation(tab.id, info.frameId, info.selectionText, tab);
  else if (info.menuItemId === 'read-selection') readSelection(tab, info.frameId);
});
chrome.commands.onCommand.addListener(async (command) => {
  if (command !== 'translate-selection') return;
  const [tab] = await chrome.tabs.query({ active: true, lastFocusedWindow: true });
  if (tab) showTranslation(tab.id, 0, '', tab);
});

async function aiTranslate(text, target) {
  const cfg = await chrome.storage.local.get({
    provider: 'anthropic',
    apiKey: '',
    model: 'claude-haiku-5-5',
    openaiKey: '',
    openaiModel: 'gpt-4o-mini',
  });
  const openai = cfg.provider === 'openai';
  const key = openai ? cfg.openaiKey : cfg.apiKey;
  if (!key) throw new Error('No API key for the selected provider (see Options)');
  let lang = target;
  try {
    lang = new Intl.DisplayNames(['en'], { type: 'language' }).of(target) || target;
  } catch {
    /* keep the code */
  }
  const system =
    `Translate the user's text into ${lang}. Preserve meaning, tone and formatting.\n` +
    `If the text is a single word or a short phrase (up to about 3 words), act as a dictionary: give ALL its main distinct meanings, ` +
    `grouped by part of speech (e.g. noun, verb, adjective), each group on its own line in the form "part of speech: translation 1, translation 2, ...", ` +
    `with the most common meaning first. Write the part-of-speech labels in ${lang} and keep the answer compact (no examples or explanations). ` +
    `For longer text, reply with ONLY the translation.`;
  const res = openai
    ? await fetch('https://api.openai.com/v1/chat/completions', {
        method: 'POST',
        headers: { 'content-type': 'application/json', authorization: `Bearer ${key}` },
        body: JSON.stringify({
          model: cfg.openaiModel || 'gpt-4o-mini',
          messages: [
            { role: 'system', content: system },
            { role: 'user', content: text },
          ],
        }),
      })
    : await fetch('https://api.anthropic.com/v1/messages', {
        method: 'POST',
        headers: {
          'content-type': 'application/json',
          'x-api-key': key,
          'anthropic-version': '2023-06-01',
          'anthropic-dangerous-direct-browser-access': 'true',
        },
        body: JSON.stringify({
          model: cfg.model || 'claude-haiku-5-5',
          max_tokens: 4096,
          system,
          messages: [{ role: 'user', content: text }],
        }),
      });
  if (!res.ok) throw new Error(`API ${res.status}: ${(await res.text()).slice(0, 160)}`);
  const data = await res.json();
  return openai ? data.choices?.[0]?.message?.content || '' : (data.content || []).map((p) => p.text || '').join('');
}

// ---- Messages from content scripts / pages ----
chrome.runtime.onMessage.addListener((msg, sender, sendResponse) => {
  const tab = sender.tab;
  switch (msg?.type) {
    case 'gesture':
      if (!tab) break;
      if (msg.action === 'close') chrome.tabs.remove(tab.id);
      else if (msg.action === 'new') chrome.tabs.create({});
      else if (msg.action === 'reload') chrome.tabs.reload(tab.id);
      else if (msg.action === 'back') chrome.tabs.goBack(tab.id).catch(() => {});
      else if (msg.action === 'forward') chrome.tabs.goForward(tab.id).catch(() => {});
      break;
    case 'focus-tab':
      if (!tab) break;
      focusTab(tab);
      break;
    case 'tab-active':
      // Is the sender still the selected tab of its window? (false = the user switched tabs)
      if (!tab) break;
      chrome.tabs.get(tab.id).then((t) => sendResponse({ active: !!t.active }), () => sendResponse({ active: true }));
      return true; // async response
    case 'tts':
      ttsRequest(msg.text).then(sendResponse, (e) => sendResponse({ error: String(e.message || e) }));
      return true; // async response
    case 'translate-ai':
      aiTranslate(msg.text, msg.target).then((t) => sendResponse({ text: t.trim() }), (e) => sendResponse({ error: String(e.message || e) }));
      return true; // async response
    case 'clean-article':
      cleanArticle(msg.paras).then(sendResponse, (e) => sendResponse({ error: String(e.message || e) }));
      return true; // async response
  }
});

// ---- Read aloud: toolbar button / Alt+Shift+L injects the reader into the page ----
chrome.action.onClicked.addListener(async (tab) => {
  if (!(await flag('readAloud'))) return;
  if (isBook(tab)) {
    chrome.tabs.sendMessage(tab.id, { type: 'book-read' }).catch((e) => console.warn('Book reader not ready:', e));
    return;
  }
  try {
    await chrome.scripting.executeScript({
      target: { tabId: tab.id },
      files: ['vendor/Readability.js', 'reader.js'],
    });
  } catch (e) {
    console.warn('Cannot run reader on this page:', e);
  }
});

// ---- Ad / promo removal through Claude ----
importScripts('defaults.js', 'audiocache.js');

async function cleanArticle(paras) {
  const cfg = await chrome.storage.local.get({
    provider: 'anthropic',
    apiKey: '',
    model: 'claude-haiku-5-5',
    openaiKey: '',
    openaiModel: 'gpt-4o-mini',
    cleanPrompt: '',
  });
  const CLEAN_SYSTEM = (cfg.cleanPrompt.trim() || DEFAULT_CLEAN_RULES) + '\n\n' + CLEAN_FORMAT;
  const openai = cfg.provider === 'openai';
  const key = openai ? cfg.openaiKey : cfg.apiKey;
  if (!key) return { noKey: true, remove: [] };

  const limited = paras.slice(0, 400);
  const content = limited.map((t, i) => `[${i}] ${t.slice(0, 300)}`).join('\n');

  let res;
  if (openai) {
    res = await fetch('https://api.openai.com/v1/chat/completions', {
      method: 'POST',
      headers: { 'content-type': 'application/json', authorization: `Bearer ${key}` },
      body: JSON.stringify({
        model: cfg.openaiModel || 'gpt-4o-mini',
        response_format: { type: 'json_object' },
        messages: [
          { role: 'system', content: CLEAN_SYSTEM },
          { role: 'user', content },
        ],
      }),
    });
  } else {
    res = await fetch('https://api.anthropic.com/v1/messages', {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        'x-api-key': key,
        'anthropic-version': '2023-06-01',
        'anthropic-dangerous-direct-browser-access': 'true',
      },
      body: JSON.stringify({
        model: cfg.model || 'claude-haiku-5-5',
        max_tokens: 1024,
        system: CLEAN_SYSTEM,
        messages: [{ role: 'user', content }],
      }),
    });
  }
  if (!res.ok) throw new Error(`API ${res.status}: ${(await res.text()).slice(0, 200)}`);
  const data = await res.json();
  const text = openai
    ? data.choices?.[0]?.message?.content || ''
    : (data.content || []).map((p) => p.text || '').join('');
  const m = text.match(/\{[\s\S]*\}/);
  if (!m) throw new Error('Unexpected model reply');
  const parsed = JSON.parse(m[0]);
  const remove = (parsed.remove || []).filter((n) => Number.isInteger(n) && n >= 0 && n < limited.length);
  return { remove };
}

// ---- OpenAI text-to-speech (mp3 returned to the page as base64) ----
async function ttsRequest(text) {
  const cfg = await chrome.storage.local.get({
    openaiKey: '',
    ttsModel: 'gpt-4o-mini-tts',
    ttsVoice: 'coral',
    cacheAudio: true,
  });
  if (!cfg.openaiKey) throw new Error('No OpenAI key');
  const model = cfg.ttsModel || 'gpt-4o-mini-tts';
  const voice = cfg.ttsVoice || 'coral';
  const input = text.slice(0, 4000);

  let k = null;
  if (cfg.cacheAudio) {
    try {
      k = await AudioCache.key(model, voice, input);
      const hit = await AudioCache.get(k);
      if (hit) return { audio: hit };
    } catch (e) {
      console.warn('Audio cache unavailable:', e);
    }
  }

  const res = await fetch('https://api.openai.com/v1/audio/speech', {
    method: 'POST',
    headers: { 'content-type': 'application/json', authorization: `Bearer ${cfg.openaiKey}` },
    body: JSON.stringify({ model, voice, input, response_format: 'mp3' }),
  });
  if (!res.ok) throw new Error(`API ${res.status}: ${(await res.text()).slice(0, 160)}`);
  const bytes = new Uint8Array(await res.arrayBuffer());
  let bin = '';
  for (let i = 0; i < bytes.length; i += 0x8000) bin += String.fromCharCode.apply(null, bytes.subarray(i, i + 0x8000));
  const audio = btoa(bin);
  if (k) AudioCache.put(k, audio).catch((e) => console.warn('Audio cache write failed:', e));
  return { audio };
}

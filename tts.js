// Text-to-speech engines. Loaded by background.js (importScripts). Pages never see keys: they ask the background
// worker which engine is active ('tts-engine') and then request audio for each chunk ('tts').
// Every engine returns { audio: <base64>, mime }.
const TTS = (() => {
  const LABELS = {
    openai: 'OpenAI voice',
    custom: 'the custom voice server',
    elevenlabs: 'ElevenLabs',
    google: 'Google Cloud voice',
    kokoro: 'Kokoro (local)',
  };
  // Is the engine configured well enough to try?
  const READY = {
    openai: (c) => !!c.openaiKey,
    custom: (c) => !!c.ttsCustomUrl,
    elevenlabs: (c) => !!c.elevenKey,
    google: (c) => !!c.googleKey,
    kokoro: () => true,
  };
  // Largest text piece (characters) the reader should send per request.
  const CHUNK = { openai: 700, custom: 700, elevenlabs: 700, google: 700, kokoro: 300 };

  const DEFAULTS = {
    ttsEngine: null,
    cacheAudio: true,
    openaiKey: '',
    ttsModel: 'gpt-4o-mini-tts',
    ttsVoice: 'coral',
    ttsCustomUrl: '',
    ttsCustomKey: '',
    ttsCustomModel: 'kokoro',
    ttsCustomVoice: 'af_heart',
    elevenKey: '',
    elevenVoice: '21m00Tcm4TlvDq8ikWAM',
    elevenModel: 'eleven_multilingual_v2',
    googleKey: '',
    googleVoice: '',
    kokoroVoice: 'af_heart',
  };

  const load = () => chrome.storage.local.get(DEFAULTS);

  // The engine to use: the one chosen in Options; an OpenAI key alone (engine never chosen) still means OpenAI.
  function resolve(cfg) {
    const want = cfg.ttsEngine || (cfg.openaiKey ? 'openai' : 'browser');
    if (want === 'browser' || !READY[want]) return { engine: 'browser' };
    if (!READY[want](cfg)) return { engine: 'browser', notice: `${LABELS[want]} is not set up in Options. Using the browser voice.` };
    return { engine: want, label: LABELS[want], maxChunk: CHUNK[want] };
  }

  async function status() {
    return resolve(await load());
  }

  function toBase64(buf) {
    const bytes = new Uint8Array(buf);
    let bin = '';
    for (let i = 0; i < bytes.length; i += 0x8000) bin += String.fromCharCode.apply(null, bytes.subarray(i, i + 0x8000));
    return btoa(bin);
  }

  async function post(url, headers, body, what) {
    const res = await fetch(url, { method: 'POST', headers: { 'content-type': 'application/json', ...headers }, body: JSON.stringify(body) });
    if (!res.ok) throw new Error(`${what} ${res.status}: ${(await res.text()).slice(0, 160)}`);
    return res;
  }

  // ---- providers ----
  // OpenAI and any server with the same /audio/speech API (Kokoro-FastAPI, LocalAI, openedai-speech, Groq, ...).
  async function openaiStyle(base, key, model, voice, input) {
    const headers = key ? { authorization: `Bearer ${key}` } : {};
    const res = await post(`${base.replace(/\/+$/, '')}/audio/speech`, headers, { model, voice, input, response_format: 'mp3' }, 'API');
    return { audio: toBase64(await res.arrayBuffer()), mime: 'audio/mpeg' };
  }

  async function elevenlabs(cfg, input) {
    const voice = encodeURIComponent(cfg.elevenVoice);
    const res = await post(
      `https://api.elevenlabs.io/v1/text-to-speech/${voice}?output_format=mp3_44100_128`,
      { 'xi-api-key': cfg.elevenKey },
      { text: input, model_id: cfg.elevenModel },
      'ElevenLabs'
    );
    return { audio: toBase64(await res.arrayBuffer()), mime: 'audio/mpeg' };
  }

  // Google wants a full BCP-47 code ("ru-RU"); pages usually give "ru".
  const GOOGLE_LANG = { en: 'en-US', zh: 'cmn-CN', ar: 'ar-XA', pt: 'pt-BR', uk: 'uk-UA', cs: 'cs-CZ', ja: 'ja-JP', ko: 'ko-KR', hi: 'hi-IN' };
  function googleLang(lang, voice) {
    const m = /^([a-z]{2,3}-[A-Za-z]{2,4})-/.exec(voice || '');
    if (m) return m[1]; // "ru-RU-Wavenet-A" -> "ru-RU"
    const l = (lang || 'en-US').replace('_', '-');
    if (l.includes('-')) return l;
    return GOOGLE_LANG[l.toLowerCase()] || `${l.toLowerCase()}-${l.toUpperCase()}`;
  }
  async function google(cfg, input, lang) {
    const languageCode = googleLang(lang, cfg.googleVoice);
    const voice = cfg.googleVoice ? { languageCode, name: cfg.googleVoice } : { languageCode };
    const res = await post(
      `https://texttospeech.googleapis.com/v1/text:synthesize?key=${encodeURIComponent(cfg.googleKey)}`,
      {},
      { input: { text: input }, voice, audioConfig: { audioEncoding: 'MP3' } },
      'Google'
    );
    const data = await res.json();
    if (!data.audioContent) throw new Error('Google returned no audio');
    return { audio: data.audioContent, mime: 'audio/mpeg' };
  }

  // Kokoro-82M runs in an offscreen document (vendor/kokoro-offscreen.js); the model (~90 MB) downloads on first use.
  async function kokoro(cfg, input, lang) {
    if (lang && !/^en/i.test(lang)) throw new Error('Kokoro supports English only');
    const open = await chrome.runtime.getContexts({ contextTypes: ['OFFSCREEN_DOCUMENT'] });
    if (!open.length) {
      await chrome.offscreen.createDocument({
        url: 'offscreen.html',
        reasons: ['WORKERS'],
        justification: 'Runs the local Kokoro text-to-speech model (WebAssembly).',
      });
    }
    const r = await chrome.runtime.sendMessage({ target: 'offscreen', type: 'kokoro-speak', text: input, voice: cfg.kokoroVoice });
    if (!r || r.error) throw new Error((r && r.error) || 'Local voice did not answer');
    return r;
  }

  async function speak(text, lang) {
    const cfg = await load();
    const { engine } = resolve(cfg);
    if (engine === 'browser') throw new Error('No voice engine is set up (see Options)');
    const input = text.slice(0, 4000);

    // Local synthesis is cheap to repeat and the clips are large, so only paid / remote engines are cached.
    const cacheable = cfg.cacheAudio && engine !== 'kokoro';
    const model = { openai: cfg.ttsModel, custom: `${cfg.ttsCustomUrl}|${cfg.ttsCustomModel}`, elevenlabs: cfg.elevenModel, google: 'google' }[engine];
    const voice = { openai: cfg.ttsVoice, custom: cfg.ttsCustomVoice, elevenlabs: cfg.elevenVoice, google: `${cfg.googleVoice}|${lang || ''}` }[engine];
    let k = null;
    if (cacheable) {
      try {
        k = await AudioCache.key(`${engine}:${model}`, voice, input);
        const hit = await AudioCache.get(k);
        if (hit) return { audio: hit, mime: 'audio/mpeg' };
      } catch (e) {
        console.warn('Audio cache unavailable:', e);
      }
    }

    let out;
    if (engine === 'openai') out = await openaiStyle('https://api.openai.com/v1', cfg.openaiKey, cfg.ttsModel, cfg.ttsVoice, input);
    else if (engine === 'custom') out = await openaiStyle(cfg.ttsCustomUrl, cfg.ttsCustomKey, cfg.ttsCustomModel, cfg.ttsCustomVoice, input);
    else if (engine === 'elevenlabs') out = await elevenlabs(cfg, input);
    else if (engine === 'google') out = await google(cfg, input, lang);
    else out = await kokoro(cfg, input, lang);

    if (k) AudioCache.put(k, out.audio).catch((e) => console.warn('Audio cache write failed:', e));
    return out;
  }

  return { status, speak };
})();

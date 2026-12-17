const $ = (id) => document.getElementById(id);

const DEFAULTS = {
  pipMode: 'custom',
  ttsEngine: 'browser',
  ttsModel: 'gpt-4o-mini-tts',
  ttsVoice: 'coral',
  provider: 'anthropic',
  openaiKey: '',
  openaiModel: 'gpt-4o-mini',
  apiKey: '',
  model: 'claude-haiku-5-5',
  cleanPrompt: '',
  rawSelection: false,
  cacheAudio: true,
  translateTo: 'ru',
};
const FEATURES = ['gestures', 'autoPip', 'readAloud', 'bookReader', 'sweepBlank', 'translate'];
FEATURES.forEach((f) => (DEFAULTS[f] = true));

const showCache = () =>
  AudioCache.count().then(
    (n) => ($('cacheInfo').textContent = `${n} cached clip${n === 1 ? '' : 's'}.`),
    () => {}
  );
showCache();
$('clearCache').addEventListener('click', () => AudioCache.clear().then(showCache));

chrome.storage.local.get(DEFAULTS).then((s) => {
  $('pip').value = s.pipMode;
  $('engine').value = s.ttsEngine;
  $('ttsModel').value = s.ttsModel;
  $('ttsVoice').value = s.ttsVoice;
  $('provider').value = s.provider;
  $('okey').value = s.openaiKey;
  $('omodel').value = s.openaiModel;
  $('key').value = s.apiKey;
  $('model').value = s.model;
  $('cleanPrompt').value = s.cleanPrompt;
  $('rawSel').checked = s.rawSelection;
  $('cacheAudio').checked = s.cacheAudio;
  $('translateTo').value = s.translateTo;
  FEATURES.forEach((f) => ($('f_' + f).checked = s[f]));
});

$('fillDefault').addEventListener('click', () => ($('cleanPrompt').value = DEFAULT_CLEAN_RULES));

$('save').addEventListener('click', async () => {
  await chrome.storage.local.set({
    pipMode: $('pip').value,
    ttsEngine: $('engine').value,
    ttsModel: $('ttsModel').value.trim() || DEFAULTS.ttsModel,
    ttsVoice: $('ttsVoice').value.trim() || DEFAULTS.ttsVoice,
    provider: $('provider').value,
    openaiKey: $('okey').value.trim(),
    openaiModel: $('omodel').value.trim() || DEFAULTS.openaiModel,
    apiKey: $('key').value.trim(),
    model: $('model').value.trim() || DEFAULTS.model,
    cleanPrompt: $('cleanPrompt').value.trim(),
    rawSelection: $('rawSel').checked,
    cacheAudio: $('cacheAudio').checked,
    translateTo: $('translateTo').value.trim().toLowerCase() || DEFAULTS.translateTo,
    ...Object.fromEntries(FEATURES.map((f) => [f, $('f_' + f).checked])),
  });
  $('ok').textContent = 'Saved';
  setTimeout(() => ($('ok').textContent = ''), 1500);
});

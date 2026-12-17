// Persistent cache of generated speech (IndexedDB, extension origin). Shared by background.js and options.js.
// Key = sha-256 of model + voice + text, so re-reading the same text costs nothing.
const AudioCache = (() => {
  const MAX = 400; // entries; the oldest are evicted first
  const open = () =>
    new Promise((res, rej) => {
      const r = indexedDB.open('audio-cache', 1);
      r.onupgradeneeded = () => r.result.createObjectStore('a').createIndex('t', 't');
      r.onsuccess = () => res(r.result);
      r.onerror = () => rej(r.error);
    });
  const req = (r) =>
    new Promise((res, rej) => {
      r.onsuccess = () => res(r.result);
      r.onerror = () => rej(r.error);
    });
  async function withStore(mode, fn) {
    const db = await open();
    try {
      return await fn(db.transaction('a', mode).objectStore('a'));
    } finally {
      db.close();
    }
  }
  async function key(model, voice, text) {
    const buf = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(`${model}\n${voice}\n${text}`));
    return [...new Uint8Array(buf)].map((b) => b.toString(16).padStart(2, '0')).join('');
  }
  return {
    key,
    async get(k) {
      const v = await withStore('readonly', (s) => req(s.get(k)));
      return v ? v.audio : null;
    },
    async put(k, audio) {
      await withStore('readwrite', async (s) => {
        await req(s.put({ audio, t: Date.now() }, k));
        const extra = (await req(s.count())) - MAX;
        if (extra > 0) {
          let n = 0;
          await new Promise((res, rej) => {
            const c = s.index('t').openCursor();
            c.onsuccess = () => {
              const cur = c.result;
              if (!cur || n >= extra) return res();
              cur.delete();
              n++;
              cur.continue();
            };
            c.onerror = () => rej(c.error);
          });
        }
      });
    },
    async clear() {
      await withStore('readwrite', (s) => req(s.clear()));
    },
    async count() {
      return withStore('readonly', (s) => req(s.count()));
    },
  };
})();

// Mouse gestures (hold right button and drag) + bridge for messages from pip.js (MAIN world).
(() => {
  if (window.__smartGestures) return;
  window.__smartGestures = true;

  const MIN_STEP = 25; // px of movement before a new direction is registered
  const ACTIONS = {
    DR: ['close', 'Close tab'],
    UR: ['new', 'New tab'],
    UD: ['reload', 'Reload'],
    D: ['pageDown', 'Page down'],
    U: ['pageUp', 'Page up'],
    L: ['back', 'Back'],
    R: ['forward', 'Forward'],
  };

  let tracking = false;
  let dirs = [];
  let last = null;
  let trail = [];
  let startTarget = null;
  let suppressMenu = false;
  let gesturesOn = true;

  const send = (msg) => {
    try {
      chrome.runtime.sendMessage(msg);
    } catch {
      /* extension reloaded */
    }
  };

  function endTracking() {
    tracking = false;
  }

  function scrollParent(el) {
    for (let n = el; n && n !== document.documentElement && n !== document.body; n = n.parentElement) {
      if (n.nodeType !== 1) continue;
      const oy = getComputedStyle(n).overflowY;
      if ((oy === 'auto' || oy === 'scroll') && n.scrollHeight > n.clientHeight + 1) return n;
    }
    return document.scrollingElement || document.documentElement;
  }

  function run(name) {
    if (name === 'pageDown' || name === 'pageUp') {
      const el = scrollParent(startTarget);
      const sign = name === 'pageDown' ? 1 : -1;
      el.scrollBy({ top: sign * el.clientHeight * 0.9, behavior: 'smooth' });
    } else {
      send({ type: 'gesture', action: name });
    }
  }

  window.addEventListener(
    'mousedown',
    (e) => {
      if (e.button !== 2 || !gesturesOn) return;
      tracking = true;
      dirs = [];
      last = { x: e.clientX, y: e.clientY };
      trail = [last];
      startTarget = e.target;
    },
    true
  );

  window.addEventListener(
    'mousemove',
    (e) => {
      if (!tracking) return;
      if (!(e.buttons & 2)) return endTracking();
      const p = { x: e.clientX, y: e.clientY };
      trail.push(p);
      const dx = p.x - last.x;
      const dy = p.y - last.y;
      if (Math.abs(dx) >= MIN_STEP || Math.abs(dy) >= MIN_STEP) {
        const d = Math.abs(dx) > Math.abs(dy) ? (dx > 0 ? 'R' : 'L') : dy > 0 ? 'D' : 'U';
        if (dirs[dirs.length - 1] !== d && dirs.length < 4) dirs.push(d);
        last = p;
      }
    },
    true
  );

  window.addEventListener(
    'mouseup',
    (e) => {
      if (e.button !== 2 || !tracking) return;
      const moved = trail.length > 1 && Math.hypot(e.clientX - trail[0].x, e.clientY - trail[0].y) > 8;
      const action = ACTIONS[dirs.join('')];
      endTracking();
      if (moved) {
        // A drag with the right button must never open the context menu.
        suppressMenu = true;
        setTimeout(() => (suppressMenu = false), 200);
      }
      if (action) run(action[0]);
    },
    true
  );

  window.addEventListener(
    'contextmenu',
    (e) => {
      if (suppressMenu) {
        e.preventDefault();
        e.stopImmediatePropagation();
      }
    },
    true
  );

  window.addEventListener('blur', endTracking);

  // Pass the PiP mode setting to pip.js (MAIN world cannot read chrome.storage).
  const pushMode = (mode) => window.postMessage({ smartExt: 'pip-mode', mode }, '*');
  const pushPipOn = (on) => window.postMessage({ smartExt: 'pip-enabled', on }, '*');
  try {
    chrome.storage.local.get({ pipMode: 'custom', autoPip: true, gestures: true, pipSize: null }).then((s) => {
      if (s.pipSize) window.postMessage({ smartExt: 'pip-size', size: s.pipSize }, '*');
      pushMode(s.pipMode);
      pushPipOn(s.autoPip);
      gesturesOn = s.gestures;
    });
    chrome.storage.onChanged.addListener((c) => {
      if (c.pipMode) pushMode(c.pipMode.newValue);
      if (c.autoPip) pushPipOn(c.autoPip.newValue);
      if (c.gestures) {
        gesturesOn = c.gestures.newValue;
        if (!gesturesOn) endTracking();
      }
    });
  } catch {
    /* extension reloaded */
  }

  // Bridge: pip.js lives in the page (MAIN world) and cannot use chrome.* APIs.
  window.addEventListener('message', (e) => {
    if (e.source !== window || !e.data) return;
    const d = e.data;
    if (d.smartExt === 'focus-tab') send({ type: 'focus-tab' });
    else if (d.smartExt === 'pip-save-size') {
      try {
        chrome.storage.local.set({ pipSize: { width: d.width, height: d.height } });
      } catch {
        /* extension reloaded */
      }
    } else if (d.smartExt === 'tab-active?') {
      const reply = (active) => window.postMessage({ smartExt: 'tab-active', id: d.id, active }, '*');
      try {
        chrome.runtime.sendMessage({ type: 'tab-active' }).then((r) => reply(!r || r.active !== false), () => reply(true));
      } catch {
        reply(true);
      }
    }
  });
})();

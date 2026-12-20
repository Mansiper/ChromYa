// Runs in the page (MAIN world). Registers Chrome's "automatic picture-in-picture" media-session
// handler, which Chrome invokes (with a valid user gesture) when you switch away from a tab that
// is playing a video. We answer with a Document PiP window that has custom controls.
(() => {
  if (window.__smartPip) return;
  window.__smartPip = true;
  // Don't run inside our own Document PiP window (a top-level about:blank opened by a page): no hover button there.
  if (window.top === window && (location.href === 'about:blank' || location.protocol === 'about:')) return;
  if (!('mediaSession' in navigator) || typeof MediaSession === 'undefined') return;

  // Sites (YouTube, ...) register their own handler; ignore theirs so ours always wins.
  const origSet = MediaSession.prototype.setActionHandler;
  let siteHandler = null; // the page's own handler, used when our auto-PiP is switched off
  let pipOn = true;
  MediaSession.prototype.setActionHandler = function (action, handler) {
    if (action === 'enterpictureinpicture') {
      siteHandler = handler;
      return;
    }
    return origSet.call(this, action, handler);
  };

  const SPEEDS = [0.5, 0.75, 1, 1.25, 1.5, 1.75, 2, 2.5, 3];
  const CSS = `
    html,body{margin:0;height:100%;background:#000;overflow:hidden;font-family:system-ui,sans-serif;color:#fff;user-select:none}
    video{position:absolute!important;inset:0!important;left:0!important;top:0!important;right:auto!important;bottom:auto!important;width:100%!important;height:100%!important;max-width:none!important;max-height:none!important;min-width:0!important;min-height:0!important;margin:0!important;padding:0!important;transform:none!important;object-fit:contain!important;background:#000!important}
    .bar{position:absolute;left:0;right:0;bottom:0;padding:8px 10px 10px;display:flex;flex-direction:column;gap:6px;
      background:linear-gradient(transparent,rgba(0,0,0,.8));transition:opacity .25s}
    .title{position:absolute;left:0;top:0;right:0;padding:10px 12px 22px;font-size:14px;font-weight:600;
      background:linear-gradient(rgba(0,0,0,.75),transparent);white-space:nowrap;overflow:hidden;text-overflow:ellipsis;
      transition:opacity .25s;pointer-events:none}
    .idle .bar,.idle .title{opacity:0}.idle{cursor:none}
    .row{display:flex;align-items:center;gap:6px}
    .sp{flex:1}
    button{background:rgba(255,255,255,.14);border:0;color:#fff;border-radius:6px;padding:5px 9px;font-size:13px;cursor:pointer;min-width:34px}
    button:hover{background:rgba(255,255,255,.3)}
    input[type=range]{width:100%;margin:0;accent-color:#fff}
    .volwrap{position:relative;display:flex}
    .volpop{position:absolute;left:50%;bottom:100%;transform:translateX(-50%);padding:0 0 6px;display:none}
    .volwrap:hover .volpop{display:block}
    .volpop div{background:rgba(20,22,28,.92);border-radius:6px;padding:10px 6px;display:flex}
    input.vol{writing-mode:vertical-lr;direction:rtl;width:16px;height:90px;margin:0}
  `;

  let pip = null;
  let mode = 'custom'; // 'native' = Chrome's own PiP window (draggable anywhere); 'custom' = Document PiP with our controls
  window.addEventListener('message', (e) => {
    if (e.source !== window || !e.data) return;
    if (e.data.smartExt === 'pip-mode') mode = e.data.mode;
    else if (e.data.smartExt === 'pip-enabled') pipOn = e.data.on;
    else if (e.data.smartExt === 'pip-size') savedSize = e.data.size;
    else if (e.data.smartExt === 'tab-active' && activeWaiters.has(e.data.id)) {
      activeWaiters.get(e.data.id)(e.data.active);
      activeWaiters.delete(e.data.id);
    }
  });

  let savedSize = null; // {width,height} of the PiP window the last time it was closed
  const activeWaiters = new Map();
  let reqId = 0;
  // Ask the background whether this tab is still the selected one (tab switch vs. just another window on top).
  const isTabStillActive = () =>
    new Promise((resolve) => {
      const id = ++reqId;
      activeWaiters.set(id, resolve);
      window.postMessage({ smartExt: 'tab-active?', id }, '*');
      setTimeout(() => {
        if (activeWaiters.delete(id)) resolve(true);
      }, 1000);
    });

  const h = (doc, tag, attrs = {}, ...kids) => {
    const e = doc.createElement(tag);
    for (const [k, v] of Object.entries(attrs)) {
      if (k === 'text') e.textContent = v;
      else if (k.startsWith('on')) e.addEventListener(k.slice(2), v);
      else e.setAttribute(k, v);
    }
    kids.forEach((c) => e.append(c));
    return e;
  };

  function pickVideo() {
    const list = [...document.querySelectorAll('video')].filter(
      (v) => !v.paused && !v.ended && v.readyState > 2
    );
    // Instagram (and others) mark videos disablePictureInPicture to block the native button. Document PiP
    // only moves the element, so the flag is irrelevant there; nativeFallback clears it when needed.
    const area = (v) => {
      const r = v.getBoundingClientRect();
      return r.width * r.height;
    };
    list.sort((a, b) => area(b) - area(a));
    return list[0] || null;
  }

  let hiddenAt = 0; // when the tab was last hidden
  // While a PiP window is open, hide "tab hidden" events from the site so it does not pause the video.
  window.addEventListener(
    'visibilitychange',
    (e) => {
      if (document.visibilityState === 'hidden') {
        hiddenAt = Date.now();
        if (pip || document.pictureInPictureElement) e.stopImmediatePropagation();
      }
    },
    true
  );
  let nativeManual = false; // native PiP opened with the hover button: stays open when the tab becomes visible
  async function nativeFallback(video, manual = false) {
    const wasDisabled = video.disablePictureInPicture;
    try {
      if (wasDisabled) video.disablePictureInPicture = false;
      await video.requestPictureInPicture();
      nativeManual = manual;
      hideHover();
      // Native window: Chrome's own pause button is indistinguishable from the site pausing, so only undo a
      // pause that happens right after the tab was hidden (the site reacting to the tab switch).
      const onPause = () => {
        if (Date.now() - hiddenAt < 1500 && !video.ended) setTimeout(() => video.paused && video.play().catch(() => {}), 0);
      };
      video.addEventListener('pause', onPause);
      video.addEventListener(
        'leavepictureinpicture',
        () => {
          nativeManual = false;
          video.removeEventListener('pause', onPause);
        },
        { once: true }
      );
    } catch {
      /* needs gesture / not allowed */
      if (wasDisabled) video.disablePictureInPicture = true;
    }
  }

  // manual = opened with the hover button on a given video (not by switching tabs).
  async function enter(manualVideo) {
    const manual = !!manualVideo;
    if (pip || (window.documentPictureInPicture && documentPictureInPicture.window)) return;
    const video = manual ? manualVideo : pickVideo();
    if (!video) return;
    // Only a real tab switch opens PiP; another window covering the still-selected tab does not.
    if (!manual && (await isTabStillActive())) return;
    if (pip || (window.documentPictureInPicture && documentPictureInPicture.window)) return;
    if (mode === 'native' || !window.documentPictureInPicture) return nativeFallback(video, manual);
    const r = video.getBoundingClientRect();
    const w = Math.max(360, Math.min(720, Math.round(r.width || 480)));
    const ratio = video.videoWidth && video.videoHeight ? video.videoHeight / video.videoWidth : 9 / 16;
    const size = savedSize && savedSize.width > 0 && savedSize.height > 0 ? savedSize : { width: w, height: Math.round(w * ratio) };
    let win;
    try {
      win = await documentPictureInPicture.requestWindow(size);
    } catch {
      return nativeFallback(video, manual);
    }
    if (pip) return win.close();

    const doc = win.document;
    const wasPlaying = !video.paused;
    // Track whether the video *should* be playing. Moving the element between documents makes the
    // browser fire a spurious "pause", so pauses during a move are ignored.
    let wantPlay = wasPlaying;
    let moving = true;
    const settle = () => setTimeout(() => (moving = false), 150);
    const trackPlay = () => (wantPlay = true);
    // Some sites (Instagram) pause the video when the tab is hidden or the video leaves the page. While it is
    // in our window, undo pauses that did not come from our own controls.
    let userPaused = false;
    const trackPause = () => {
      if (moving) return;
      if (!userPaused && !video.ended) {
        setTimeout(() => {
          if (pip && pip.video === video && video.paused && !userPaused && !video.ended) video.play().catch(() => {});
        }, 0);
        return;
      }
      wantPlay = false;
    };
    const trackEnded = () => (wantPlay = false);
    video.addEventListener('play', trackPlay);
    video.addEventListener('pause', trackPause);
    video.addEventListener('ended', trackEnded);
    const saved = { style: video.getAttribute('style'), controls: video.controls };
    const placeholder = document.createComment('smart-pip');
    video.parentNode.insertBefore(placeholder, video);

    try {
      const sheet = new win.CSSStyleSheet();
      sheet.replaceSync(CSS);
      doc.adoptedStyleSheets = [sheet];
    } catch {
      doc.head.append(h(doc, 'style', { text: CSS }));
    }

    // ---- controls ----
    const playBtn = h(doc, 'button', { text: '❚❚', title: 'Play / pause (Space)' });
    const speedBtn = h(doc, 'button', { text: '1×', title: 'Speed (click, or < >)' });
    const seek = h(doc, 'input', { type: 'range', min: '0', max: '1000', value: '0' });
    let seeking = false;
    const muteBtn = h(doc, 'button', { text: '🔊', title: 'Mute (M)' });
    const vol = h(doc, 'input', { type: 'range', min: '0', max: '100', value: '100', class: 'vol', title: 'Volume (↑ ↓)' });
    muteBtn.addEventListener('click', () => (video.muted = !video.muted));
    vol.addEventListener('input', () => {
      video.volume = vol.value / 100;
      if (video.muted && video.volume > 0) video.muted = false;
    });

    const togglePlay = () => {
      userPaused = !video.paused;
      return video.paused ? video.play() : video.pause();
    };
    const skip = (s) => {
      if (isFinite(video.duration)) video.currentTime = Math.max(0, Math.min(video.duration, video.currentTime + s));
    };
    const setSpeed = (dir) => {
      let i = SPEEDS.findIndex((s) => Math.abs(s - video.playbackRate) < 0.01);
      if (i < 0) i = SPEEDS.indexOf(1);
      video.playbackRate = SPEEDS[(i + dir + SPEEDS.length) % SPEEDS.length];
    };
    // Chrome refuses real fullscreen in a Document PiP window, so F returns the video to its tab and
    // fullscreens it there. Fullscreen needs a user gesture on the page; if Chrome denies it, the next
    // click or key press in the tab completes it.
    const toggleFs = () => {
      window.postMessage({ smartExt: 'focus-tab' }, '*');
      win.close();
      const enterFs = () => video.requestFullscreen();
      setTimeout(() => {
        if (document.fullscreenElement) return;
        enterFs().catch(() => {
          const once = () => {
            ['pointerdown', 'keydown'].forEach((ev) => document.removeEventListener(ev, once, true));
            if (!document.fullscreenElement) enterFs().catch(() => {});
          };
          ['pointerdown', 'keydown'].forEach((ev) => document.addEventListener(ev, once, true));
        });
      }, 200);
    };
    const backToTab = () => {
      window.postMessage({ smartExt: 'focus-tab' }, '*');
      win.close();
    };

    playBtn.addEventListener('click', togglePlay);
    speedBtn.addEventListener('click', () => setSpeed(1));
    seek.addEventListener('input', () => {
      seeking = true;
      if (isFinite(video.duration)) video.currentTime = (seek.value / 1000) * video.duration;
    });
    seek.addEventListener('change', () => (seeking = false));

    const bar = h(
      doc,
      'div',
      { class: 'bar' },
      seek,
      h(
        doc,
        'div',
        { class: 'row' },
        h(doc, 'button', { text: '−10', title: 'Back 10 s', onclick: () => skip(-10) }),
        playBtn,
        h(doc, 'button', { text: '+10', title: 'Forward 10 s', onclick: () => skip(10) }),
        speedBtn,
        h(doc, 'div', { class: 'volwrap' }, muteBtn, h(doc, 'div', { class: 'volpop' }, h(doc, 'div', {}, vol))),
        h(doc, 'div', { class: 'sp' }),
        h(doc, 'button', { text: '⛶', title: 'Fullscreen (F)', onclick: toggleFs }),
        h(doc, 'button', { text: '↩', title: 'Back to tab', onclick: backToTab }),
        h(doc, 'button', { text: '✕', title: 'Close (video keeps playing)', onclick: () => win.close() })
      )
    );

    const titleEl = h(doc, 'div', { class: 'title' });
    const updateTitle = () => {
      const md = navigator.mediaSession && navigator.mediaSession.metadata;
      titleEl.textContent = (md && md.title) || document.title || '';
    };
    updateTitle();

    // ---- move the real <video> into the PiP window ----
    video.controls = false;
    video.style.cssText = '';
    doc.body.append(video, titleEl, bar);
    if (wasPlaying && video.paused) video.play().catch(() => {});
    settle();

    const sync = () => {
      playBtn.textContent = video.paused ? '▶' : '❚❚';
      speedBtn.textContent = `${video.playbackRate}×`;
      muteBtn.textContent = video.muted || video.volume === 0 ? '🔇' : '🔊';
      vol.value = String(video.muted ? 0 : Math.round(video.volume * 100));
      if (!seeking && isFinite(video.duration) && video.duration > 0)
        seek.value = String(Math.round((video.currentTime / video.duration) * 1000));
    };
    ['play', 'pause', 'ratechange', 'timeupdate', 'durationchange', 'volumechange'].forEach((ev) => video.addEventListener(ev, sync));
    sync();

    // Video ended and nothing new started within 20 s -> close the PiP window (pausing by hand does not count).
    let stopTimer;
    const armStop = () => {
      clearTimeout(stopTimer);
      if (!manual && video.ended) stopTimer = setTimeout(() => win.close(), 20000);
    };
    const STOP_EVENTS = ['play', 'playing', 'ended'];
    STOP_EVENTS.forEach((ev) => video.addEventListener(ev, armStop));
    armStop();

    // ---- mouse / keyboard inside the PiP window ----
    video.addEventListener('click', togglePlay);
    video.addEventListener('dblclick', toggleFs);
    let idleTimer;
    const wake = () => {
      updateTitle();
      doc.body.classList.remove('idle');
      clearTimeout(idleTimer);
      idleTimer = setTimeout(() => doc.body.classList.add('idle'), 2500);
    };
    doc.addEventListener('mousemove', wake);
    doc.addEventListener('mousedown', () => win.focus()); // make sure hotkeys go to the PiP window
    wake();

    win.addEventListener('keydown', (e) => {
      const step = e.shiftKey ? 10 : 5;
      const key = e.key;
      const code = e.code; // physical key: works in any keyboard layout (e.g. Russian)
      if (key === ' ' || code === 'KeyK') togglePlay();
      else if (key === 'ArrowLeft') skip(-step);
      else if (key === 'ArrowRight') skip(step);
      else if (key === 'ArrowUp') video.volume = Math.min(1, video.volume + 0.05);
      else if (key === 'ArrowDown') video.volume = Math.max(0, video.volume - 0.05);
      else if (code === 'KeyF') toggleFs();
      else if (code === 'KeyM') video.muted = !video.muted;
      else if (code === 'Period') setSpeed(1); // > (or .)
      else if (code === 'Comma') setSpeed(-1); // < (or ,)
      else return;
      e.preventDefault();
    });

    // ---- closing: put the video back (it keeps playing) ----
    // Remember the window size (last non-fullscreen size seen) so the next PiP opens the same.
    let lastSize = null;
    const trackSize = () => {
      if (!doc.fullscreenElement && win.innerWidth > 0 && win.innerHeight > 0)
        lastSize = { width: win.innerWidth, height: win.innerHeight };
    };
    win.addEventListener('resize', trackSize);
    trackSize();

    win.addEventListener('pagehide', () => {
      if (!pip) return;
      pip = null;
      if (lastSize) {
        savedSize = lastSize;
        window.postMessage({ smartExt: 'pip-save-size', width: lastSize.width, height: lastSize.height }, '*');
      }
      clearTimeout(idleTimer);
      clearTimeout(stopTimer);
      STOP_EVENTS.forEach((ev) => video.removeEventListener(ev, armStop));
      ['play', 'pause', 'ratechange', 'timeupdate', 'durationchange', 'volumechange'].forEach((ev) => video.removeEventListener(ev, sync));
      video.removeEventListener('click', togglePlay);
      video.removeEventListener('dblclick', toggleFs);
      moving = true;
      const playingNow = wantPlay && !video.ended;
      video.removeEventListener('play', trackPlay);
      video.removeEventListener('pause', trackPause);
      video.removeEventListener('ended', trackEnded);
      if (placeholder.parentNode) placeholder.parentNode.insertBefore(video, placeholder);
      placeholder.remove();
      if (saved.style === null) video.removeAttribute('style');
      else video.setAttribute('style', saved.style);
      video.controls = saved.controls;
      if (playingNow && video.paused) video.play().catch(() => {});
      else if (!playingNow && !video.paused) video.pause();
    });

    pip = { win, video, manual };
    hideHover();
    win.focus?.();
  }

  // Coming back to the tab puts the video back into the page.
  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState !== 'visible') return;
    if (pip) {
      if (!pip.manual) pip.win.close();
    } else if (document.pictureInPictureElement && !nativeManual) document.exitPictureInPicture().catch(() => {});
  });

  // ---- hover button: shows over any video; click = open it in PiP and keep it open ----
  let hbHost = null;
  let hbBtn = null;
  let hbVideo = null;
  let hbHide = 0;
  let hbDragging = false;
  let suppressClick = false;
  let hbCorner = 'tr'; // t/b + l/r
  try {
    const c = localStorage.getItem('smartPipCorner');
    if (/^[tb][lr]$/.test(c)) hbCorner = c;
  } catch {}
  function placeHover(r) {
    const x = hbCorner[1] === 'r' ? r.right - 42 : r.left + 8;
    const y = hbCorner[0] === 'b' ? r.bottom - 42 : r.top + 8;
    hbHost.style.left = Math.max(4, Math.min(x, innerWidth - 42)) + 'px';
    hbHost.style.top = Math.max(4, Math.min(y, innerHeight - 42)) + 'px';
  }
  function hoverButton() {
    if (hbHost) return hbBtn;
    hbHost = document.createElement('div');
    hbHost.style.cssText = 'all:initial;position:fixed;z-index:2147483647;left:0;top:0;display:none;';
    const root = hbHost.attachShadow({ mode: 'closed' });
    const st = document.createElement('style');
    st.textContent = `button{all:initial;box-sizing:border-box;width:34px;height:34px;display:flex;align-items:center;justify-content:center;
      background:rgba(20,22,28,.78);color:#fff;border-radius:8px;cursor:pointer;font:16px system-ui,sans-serif;
      box-shadow:0 2px 8px rgba(0,0,0,.4)}button:hover{background:rgba(60,64,78,.95)}`;
    hbBtn = document.createElement('button');
    hbBtn.textContent = '⧉';
    hbBtn.title = 'Picture in picture';
    const swallow = (e) => {
      e.stopPropagation();
      e.preventDefault();
    };
    ['mousedown', 'mouseup', 'dblclick', 'contextmenu'].forEach((t) => hbBtn.addEventListener(t, swallow));
    // Drag the button to move it; on release it snaps to the nearest corner of the video (remembered).
    let drag = null;
    hbBtn.addEventListener('pointerdown', (e) => {
      swallow(e);
      if (e.button !== 0) return;
      const hr = hbHost.getBoundingClientRect();
      drag = { dx: e.clientX - hr.left, dy: e.clientY - hr.top, sx: e.clientX, sy: e.clientY, moved: false };
      hbBtn.setPointerCapture(e.pointerId);
    });
    hbBtn.addEventListener('pointermove', (e) => {
      if (!drag) return;
      if (!drag.moved && Math.hypot(e.clientX - drag.sx, e.clientY - drag.sy) < 5) return;
      drag.moved = hbDragging = true;
      hbHost.style.left = Math.max(0, Math.min(e.clientX - drag.dx, innerWidth - 34)) + 'px';
      hbHost.style.top = Math.max(0, Math.min(e.clientY - drag.dy, innerHeight - 34)) + 'px';
    });
    hbBtn.addEventListener('pointerup', (e) => {
      swallow(e);
      const d = drag;
      drag = null;
      if (!d || !d.moved) return;
      if (hbVideo) {
        const r = hbVideo.getBoundingClientRect();
        const hr = hbHost.getBoundingClientRect();
        hbCorner = (hr.top + 17 < (r.top + r.bottom) / 2 ? 't' : 'b') + (hr.left + 17 < (r.left + r.right) / 2 ? 'l' : 'r');
        try {
          localStorage.setItem('smartPipCorner', hbCorner);
        } catch {}
        placeHover(r);
      }
      // the click that follows a drag must not open PiP
      suppressClick = true;
      setTimeout(() => (suppressClick = false), 0);
      hbDragging = false;
    });
    hbBtn.addEventListener('click', (e) => {
      swallow(e);
      if (suppressClick) return;
      const v = hbVideo;
      hideHover();
      if (v) enter(v);
    });
    root.append(st, hbBtn);
    document.documentElement.append(hbHost);
    return hbBtn;
  }
  function hideHover() {
    clearTimeout(hbHide);
    if (hbHost) hbHost.style.display = 'none';
    hbVideo = null;
    hbDragging = false;
  }
  let hoverQueued = false;
  let lastX = 0;
  let lastY = 0;
  function updateHover() {
    hoverQueued = false;
    if (hbDragging) return;
    if (!pipOn || pip || document.pictureInPictureElement || document.fullscreenElement) return hideHover();
    let best = null;
    let bestArea = Infinity;
    for (const v of document.querySelectorAll('video')) {
      const r = v.getBoundingClientRect();
      if (r.width < 120 || r.height < 70) continue;
      if (lastX < r.left || lastX > r.right || lastY < r.top || lastY > r.bottom) continue;
      const area = r.width * r.height;
      if (area < bestArea) {
        best = v;
        bestArea = area;
      }
    }
    if (!best) {
      // Leaving the video: hide shortly after (not at once, so a quick drift onto the button is fine).
      if (hbVideo && !hbHide) hbHide = setTimeout(() => ((hbHide = 0), hideHover()), 350);
      return;
    }
    clearTimeout(hbHide);
    hbHide = 0;
    hoverButton();
    hbVideo = best;
    const r = best.getBoundingClientRect();
    placeHover(r);
    hbHost.style.display = 'block';
  }
  document.addEventListener(
    'mousemove',
    (e) => {
      lastX = e.clientX;
      lastY = e.clientY;
      if (!hoverQueued) {
        hoverQueued = true;
        requestAnimationFrame(updateHover);
      }
    },
    { capture: true, passive: true }
  );
  document.addEventListener('fullscreenchange', () => document.fullscreenElement && hideHover());
  document.addEventListener('scroll', () => hbVideo && hideHover(), { capture: true, passive: true });

  try {
    origSet.call(navigator.mediaSession, 'enterpictureinpicture', (d) => (pipOn ? enter() : siteHandler && siteHandler(d)));
  } catch {
    /* Chrome < 134: auto-PiP handler unsupported */
  }
})();

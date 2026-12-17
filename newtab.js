// Chrome focuses the address bar on the built-in new-tab URL, which would swallow Alt+number.
// Re-opening our own page under its extension URL gives the page keyboard focus.
if (location.protocol !== 'chrome-extension:') {
  location.replace(chrome.runtime.getURL('newtab.html'));
} else {
  init();
}

function init() {
  const DEFAULT_LINKS = [
    { title: 'YouTube', url: 'https://www.youtube.com/' },
    { title: 'Gmail', url: 'https://mail.google.com/' },
    { title: 'GitHub', url: 'https://github.com/' },
    { title: 'Wikipedia', url: 'https://www.wikipedia.org/' },
  ];

  const $ = (id) => document.getElementById(id);
  const grid = $('grid');
  const dlg = $('dlg');
  let links = [];
  let editing = false;
  let editIndex = -1;
  let dragFrom = -1;

  const save = () => chrome.storage.local.set({ links });

  const normalize = (raw) => {
    const s = raw.trim();
    return /^[a-z][a-z0-9+.-]*:/i.test(s) ? s : `https://${s}`;
  };

  function faviconUrl(url) {
    const u = new URL(chrome.runtime.getURL('/_favicon/'));
    u.searchParams.set('pageUrl', url);
    u.searchParams.set('size', '64');
    return u.toString();
  }

  function render() {
    document.body.classList.toggle('editing', editing);
    grid.replaceChildren();
    links.forEach((link, i) => {
      const a = document.createElement('a');
      a.className = 'tile';
      a.href = link.url;
      a.draggable = editing;

      const ico = document.createElement('div');
      ico.className = 'ico';
      const img = document.createElement('img');
      img.src = faviconUrl(link.url);
      img.alt = '';
      img.addEventListener('error', () => {
        img.remove();
        ico.textContent = (link.title || '?').charAt(0).toUpperCase();
      });
      ico.append(img);

      const name = document.createElement('div');
      name.className = 'name';
      name.textContent = link.title;

      const tools = document.createElement('div');
      tools.className = 'tools';
      const ed = document.createElement('button');
      ed.type = 'button';
      ed.textContent = '✎';
      ed.title = 'Edit';
      ed.addEventListener('click', (e) => {
        e.preventDefault();
        openDialog(i);
      });
      const del = document.createElement('button');
      del.type = 'button';
      del.textContent = '✕';
      del.title = 'Delete';
      del.addEventListener('click', (e) => {
        e.preventDefault();
        links.splice(i, 1);
        save();
        render();
      });
      tools.append(ed, del);

      a.addEventListener('click', (e) => {
        if (editing) e.preventDefault();
      });
      a.addEventListener('dragstart', () => {
        dragFrom = i;
        a.classList.add('dragging');
      });
      a.addEventListener('dragend', () => a.classList.remove('dragging'));
      a.addEventListener('dragover', (e) => {
        if (editing && dragFrom >= 0) e.preventDefault();
      });
      a.addEventListener('drop', (e) => {
        e.preventDefault();
        if (dragFrom < 0 || dragFrom === i) return;
        const [moved] = links.splice(dragFrom, 1);
        links.splice(i, 0, moved);
        dragFrom = -1;
        save();
        render();
      });

      a.append(ico, name, tools);
      grid.append(a);
    });

    const add = document.createElement('button');
    add.type = 'button';
    add.className = 'add';
    add.textContent = '+';
    add.title = 'Add link';
    add.addEventListener('click', () => openDialog(-1));
    grid.append(add);
  }

  // ---- add / edit dialog ----
  function openDialog(i) {
    editIndex = i;
    $('dlgtitle').textContent = i < 0 ? 'Add link' : 'Edit link';
    $('f-title').value = i < 0 ? '' : links[i].title;
    $('f-url').value = i < 0 ? '' : links[i].url;
    dlg.showModal();
    $('f-url').focus();
  }
  $('cancel').addEventListener('click', () => dlg.close());
  $('linkform').addEventListener('submit', () => {
    let url;
    try {
      url = new URL(normalize($('f-url').value)).toString();
    } catch {
      return;
    }
    const title = $('f-title').value.trim() || new URL(url).hostname.replace(/^www\./, '');
    if (editIndex < 0) links.push({ title, url });
    else links[editIndex] = { title, url };
    save();
    render();
  });

  $('edit').addEventListener('click', () => {
    editing = !editing;
    render();
  });

  // ---- keyboard: Alt+1..9 opens the link ----
  document.addEventListener('keydown', (e) => {
    if (!e.altKey || e.ctrlKey || e.metaKey || dlg.open) return;
    const m = /^(?:Digit|Numpad)([1-9])$/.exec(e.code);
    if (!m) return;
    const link = links[Number(m[1]) - 1];
    if (link) {
      e.preventDefault();
      location.href = link.url;
    }
  });

  // ---- search box ----
  $('search').addEventListener('submit', (e) => {
    e.preventDefault();
    const text = $('q').value.trim();
    if (!text) return;
    if (/^[a-z][a-z0-9+.-]*:\/\//i.test(text) || (/^[^\s]+\.[a-z]{2,}(\/\S*)?$/i.test(text) && !/\s/.test(text))) {
      location.href = normalize(text);
    } else {
      chrome.search.query({ text, disposition: 'CURRENT_TAB' });
    }
  });

  // ---- background image ----
  const bgEl = $('bg');
  function applyBg(dataUrl, dim) {
    const shade = `linear-gradient(rgba(0,0,0,${dim / 100}), rgba(0,0,0,${dim / 100}))`;
    bgEl.style.backgroundImage = dataUrl ? `${shade}, url("${dataUrl}")` : '';
    bgEl.style.backgroundSize = 'cover';
    bgEl.style.backgroundPosition = 'center';
  }
  let bg = '';
  let dim = 25;

  $('bgbtn').addEventListener('click', () => {
    $('bgpanel').hidden = !$('bgpanel').hidden;
  });
  $('booksbtn').addEventListener('click', () => chrome.tabs.create({ url: chrome.runtime.getURL('book.html') }));
  $('pick').addEventListener('click', () => $('file').click());
  $('file').addEventListener('change', async () => {
    const file = $('file').files[0];
    if (!file) return;
    const bmp = await createImageBitmap(file);
    const scale = Math.min(1, 2560 / Math.max(bmp.width, bmp.height));
    const c = document.createElement('canvas');
    c.width = Math.round(bmp.width * scale);
    c.height = Math.round(bmp.height * scale);
    c.getContext('2d').drawImage(bmp, 0, 0, c.width, c.height);
    bg = c.toDataURL('image/jpeg', 0.88);
    await chrome.storage.local.set({ bg });
    applyBg(bg, dim);
    $('file').value = '';
  });
  $('clearbg').addEventListener('click', async () => {
    bg = '';
    await chrome.storage.local.remove('bg');
    applyBg('', dim);
  });
  $('dim').addEventListener('input', () => {
    dim = Number($('dim').value);
    applyBg(bg, dim);
    chrome.storage.local.set({ dim });
  });

  // ---- load ----
  chrome.storage.local.get({ links: null, bg: '', dim: 25 }).then((s) => {
    links = s.links || DEFAULT_LINKS;
    if (!s.links) save();
    bg = s.bg;
    dim = s.dim;
    $('dim').value = dim;
    applyBg(bg, dim);
    render();
  });
}

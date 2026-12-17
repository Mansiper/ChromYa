// EPUB / FB2 parsers. Output: { title, author, lang, units: [<section class="unit" id="uN">], toc: [{title, id, depth}] }
// Book markup is never inserted as-is: it is rebuilt element by element from a whitelist (scripts, styles, forms… are dropped).
(() => {
  const XLINK = 'http://www.w3.org/1999/xlink';
  const els = (n, name) => [...n.getElementsByTagNameNS('*', name)];
  const first = (n, name) => (n ? n.getElementsByTagNameNS('*', name)[0] || null : null);
  const txt = (n) => (n ? n.textContent.replace(/\s+/g, ' ').trim() : '');
  const hrefOf = (n) =>
    n.getAttributeNS(XLINK, 'href') || n.getAttribute('xlink:href') || n.getAttribute('href') || '';
  const mimeOf = (p) =>
    ({ jpg: 'image/jpeg', jpeg: 'image/jpeg', png: 'image/png', gif: 'image/gif', svg: 'image/svg+xml', webp: 'image/webp' })[
      p.split('.').pop().toLowerCase()
    ] || 'application/octet-stream';
  const safeDecode = (s) => {
    try {
      return decodeURIComponent(s);
    } catch {
      return s;
    }
  };
  const resolvePath = (base, rel) => {
    const u = new URL(rel, 'http://x/' + base);
    return { path: safeDecode(u.pathname.slice(1)), hash: safeDecode(u.hash.slice(1)) };
  };
  const external = (a, href) => {
    a.href = href;
    a.target = '_blank';
    a.rel = 'noopener noreferrer';
  };

  // ---------------------------------------------------------------- EPUB
  const SKIP = new Set(['script', 'style', 'head', 'title', 'link', 'meta', 'object', 'embed', 'iframe', 'form', 'input',
    'button', 'select', 'textarea', 'audio', 'video', 'canvas', 'map', 'noscript', 'template', 'base']);
  const KEEP = new Set(['p', 'div', 'span', 'h1', 'h2', 'h3', 'h4', 'h5', 'h6', 'em', 'i', 'strong', 'b', 'u', 's', 'strike',
    'del', 'ins', 'sub', 'sup', 'br', 'hr', 'a', 'ul', 'ol', 'li', 'dl', 'dt', 'dd', 'blockquote', 'pre', 'code', 'table',
    'thead', 'tbody', 'tfoot', 'tr', 'td', 'th', 'caption', 'colgroup', 'col', 'figure', 'figcaption', 'small', 'big',
    'cite', 'q', 'abbr', 'section', 'article', 'aside', 'header', 'footer', 'center', 'font', 'kbd', 'samp', 'var', 'tt',
    'mark', 'time', 'address', 'nav', 'main', 'ruby', 'rt', 'rp', 'dfn', 'details', 'summary']);

  function parseMarkup(text) {
    let doc = new DOMParser().parseFromString(text, 'application/xhtml+xml');
    if (doc.getElementsByTagName('parsererror').length) doc = new DOMParser().parseFromString(text, 'text/html');
    return doc;
  }

  function convertHtml(node, ctx, out) {
    for (const ch of node.childNodes) {
      if (ch.nodeType === 3) {
        out.append(document.createTextNode(ch.nodeValue));
      } else if (ch.nodeType === 1) {
        const name = ch.localName.toLowerCase();
        if (SKIP.has(name)) continue;
        if (name === 'img') {
          out.append(ctx.image(hrefOf(ch) || ch.getAttribute('src') || '', ch.getAttribute('alt')));
          continue;
        }
        if (name === 'svg') {
          for (const im of els(ch, 'image')) out.append(ctx.image(hrefOf(im)));
          continue;
        }
        if (!KEEP.has(name)) {
          convertHtml(ch, ctx, out); // unknown element: keep its content only
          continue;
        }
        const el = document.createElement(name);
        const id = ch.getAttribute('id');
        if (id) el.id = ctx.prefix + id;
        for (const a of ['title', 'colspan', 'rowspan']) if (ch.hasAttribute(a)) el.setAttribute(a, ch.getAttribute(a));
        if (name === 'a') ctx.link(el, ch.getAttribute('href') || '');
        convertHtml(ch, ctx, el);
        out.append(el);
      }
    }
  }

  async function parseEpub(zip) {
    const file = (p) => zip.file(p) || zip.file(safeDecode(p));
    const read = async (p) => {
      const f = file(p);
      return f ? f.async('string') : null;
    };
    const xml = (s) => new DOMParser().parseFromString(s, 'application/xml');

    const container = xml(await read('META-INF/container.xml'));
    const opfPath = first(container, 'rootfile').getAttribute('full-path');
    const opf = xml(await read(opfPath));

    const items = {};
    for (const it of els(opf, 'item')) {
      items[it.getAttribute('id')] = {
        path: resolvePath(opfPath, it.getAttribute('href')).path,
        type: it.getAttribute('media-type') || '',
        props: it.getAttribute('properties') || '',
      };
    }
    const spine = els(first(opf, 'spine'), 'itemref')
      .map((r) => items[r.getAttribute('idref')])
      .filter(Boolean);
    const chapterIndex = new Map(spine.map((it, i) => [it.path, i]));

    const imgCache = new Map();
    const pending = [];
    const units = [];

    for (let i = 0; i < spine.length; i++) {
      const it = spine[i];
      const unit = document.createElement('section');
      unit.className = 'unit';
      unit.id = 'u' + i;
      const ctx = {
        prefix: `c${i}_`,
        image(href, alt) {
          const img = document.createElement('img');
          if (alt) img.alt = alt;
          if (href && !/^data:/i.test(href)) pending.push({ img, path: resolvePath(it.path, href).path });
          else if (/^data:image\//i.test(href)) img.src = href;
          return img;
        },
        link(a, href) {
          if (!href) return;
          if (/^(https?:|mailto:)/i.test(href)) return external(a, href);
          if (href.startsWith('#')) {
            a.dataset.goto = `c${i}_${safeDecode(href.slice(1))}`;
            a.href = '#';
            return;
          }
          const r = resolvePath(it.path, href);
          const idx = chapterIndex.get(r.path);
          if (idx != null) {
            a.dataset.goto = r.hash ? `c${idx}_${r.hash}` : `u${idx}`;
            a.href = '#';
          }
        },
      };
      if (it.type.startsWith('image/')) {
        unit.append(ctx.image(it.path.split('/').pop()));
        pending[pending.length - 1].path = it.path;
      } else {
        const text = await read(it.path);
        if (text) {
          const doc = parseMarkup(text);
          const body = doc.getElementsByTagNameNS('*', 'body')[0] || doc.documentElement;
          convertHtml(body, ctx, unit);
        }
      }
      units.push(unit);
    }

    await Promise.all(
      pending.map(async ({ img, path }) => {
        if (!imgCache.has(path)) {
          const f = file(path);
          imgCache.set(
            path,
            f ? f.async('uint8array').then((b) => URL.createObjectURL(new Blob([b], { type: mimeOf(path) }))) : null
          );
        }
        const url = await imgCache.get(path);
        if (url) img.src = url;
        else img.remove();
      })
    );

    // ---- table of contents (EPUB3 nav, then EPUB2 ncx, then headings) ----
    const entries = [];
    const navItem = Object.values(items).find((it) => /\bnav\b/.test(it.props));
    const ncxItem = Object.values(items).find((it) => it.type === 'application/x-dtbncx+xml');
    let tocBase = '';
    if (navItem) {
      tocBase = navItem.path;
      const doc = parseMarkup((await read(navItem.path)) || '');
      const navs = els(doc, 'nav');
      const nav =
        navs.find((n) => [...n.attributes].some((a) => a.localName === 'type' && /toc/.test(a.value))) || navs[0];
      const walk = (ol, depth) => {
        for (const li of [...ol.children].filter((c) => c.localName === 'li')) {
          const a = [...li.children].find((c) => c.localName === 'a' || c.localName === 'span');
          if (a) entries.push({ title: txt(a), href: a.getAttribute('href'), depth });
          const sub = [...li.children].find((c) => c.localName === 'ol');
          if (sub) walk(sub, depth + 1);
        }
      };
      const ol = first(nav, 'ol');
      if (ol) walk(ol, 0);
    }
    if (!entries.length && ncxItem) {
      tocBase = ncxItem.path;
      const ncx = xml((await read(ncxItem.path)) || '');
      const walk = (parent, depth) => {
        for (const np of [...parent.children].filter((c) => c.localName === 'navPoint')) {
          const content = first(np, 'content');
          entries.push({ title: txt(first(first(np, 'navLabel'), 'text')), href: content && content.getAttribute('src'), depth });
          walk(np, depth + 1);
        }
      };
      const map = first(ncx, 'navMap');
      if (map) walk(map, 0);
    }

    const toc = [];
    for (const e of entries) {
      if (!e.href || !e.title) continue;
      const r = resolvePath(tocBase, e.href);
      const idx = chapterIndex.get(r.path);
      if (idx == null) continue;
      let id = `u${idx}`;
      if (r.hash && units[idx].querySelector(`[id="${CSS.escape(`c${idx}_${r.hash}`)}"]`)) id = `c${idx}_${r.hash}`;
      toc.push({ title: e.title, id, depth: e.depth });
    }
    if (!toc.length) {
      units.forEach((u, i) => {
        const h = u.querySelector('h1,h2,h3');
        if (h || u.textContent.length > 1500) toc.push({ title: txt(h) || `Part ${i + 1}`, id: u.id, depth: 0 });
      });
    }

    return {
      title: txt(first(opf, 'title')),
      author: els(opf, 'creator').map(txt).join(', '),
      lang: txt(first(opf, 'language')),
      units,
      toc,
    };
  }

  // ---------------------------------------------------------------- FB2
  async function parseFb2(bytes) {
    const head = new TextDecoder('latin1').decode(bytes.subarray(0, 300));
    const enc = (/encoding=["']([\w-]+)["']/i.exec(head) || [])[1] || 'utf-8';
    let text;
    try {
      text = new TextDecoder(enc).decode(bytes);
    } catch {
      text = new TextDecoder('utf-8').decode(bytes);
    }
    const doc = new DOMParser().parseFromString(text, 'application/xml');
    if (doc.getElementsByTagName('parsererror').length) throw new Error('Not a valid FB2 file');

    const bins = new Map();
    for (const b of els(doc, 'binary')) bins.set(b.getAttribute('id'), { type: b.getAttribute('content-type') || 'image/jpeg', b64: b.textContent });
    const blobUrls = new Map();
    const binUrl = (id) => {
      if (blobUrls.has(id)) return blobUrls.get(id);
      const b = bins.get(id);
      if (!b) return null;
      const s = atob(b.b64.replace(/\s+/g, ''));
      const arr = new Uint8Array(s.length);
      for (let i = 0; i < s.length; i++) arr[i] = s.charCodeAt(i);
      const url = URL.createObjectURL(new Blob([arr], { type: b.type }));
      blobUrls.set(id, url);
      return url;
    };

    const ids = new Map();
    let secN = 0;
    const setId = (node, el) => {
      const id = node.getAttribute('id');
      if (id) el.id = 'fb_' + id;
    };
    const inline = (src, dst, depth) => {
      for (const c of src.childNodes) {
        if (c.nodeType === 3) dst.append(document.createTextNode(c.nodeValue));
        else if (c.nodeType === 1) {
          const e = conv(c, depth);
          if (e) dst.append(e);
        }
      }
    };
    const simple = (node, depth, tag, cls) => {
      const e = document.createElement(tag);
      if (cls) e.className = cls;
      setId(node, e);
      inline(node, e, depth);
      return e;
    };

    function conv(node, depth) {
      switch (node.localName) {
        case 'section': {
          const e = document.createElement('section');
          e.className = 'fbsec';
          const sid = node.getAttribute('id');
          e.id = sid ? 'fb_' + sid : 'fbs' + ++secN;
          ids.set(node, e.id);
          for (const c of node.children) {
            const x = conv(c, c.localName === 'section' ? depth + 1 : depth);
            if (x) e.append(x);
          }
          return e;
        }
        case 'title': {
          const h = document.createElement('h' + Math.max(1, Math.min(2 + depth, 4)));
          const kids = [...node.children];
          if (!kids.length) inline(node, h, depth);
          kids.forEach((p, i) => {
            if (i) h.append(document.createElement('br'));
            inline(p, h, depth);
          });
          return h;
        }
        case 'subtitle': return simple(node, depth, 'p', 'subtitle');
        case 'epigraph': return simple(node, depth, 'blockquote', 'epigraph');
        case 'cite': return simple(node, depth, 'blockquote');
        case 'poem': return simple(node, depth, 'div', 'poem');
        case 'stanza': return simple(node, depth, 'div', 'stanza');
        case 'v': return simple(node, depth, 'p', 'v');
        case 'text-author': return simple(node, depth, 'p', 'author');
        case 'annotation': return simple(node, depth, 'div', 'annotation');
        case 'empty-line': return simple(node, depth, 'div', 'empty');
        case 'p': return simple(node, depth, 'p');
        case 'emphasis': return simple(node, depth, 'em');
        case 'strong': return simple(node, depth, 'strong');
        case 'strikethrough': return simple(node, depth, 's');
        case 'sub': return simple(node, depth, 'sub');
        case 'sup': return simple(node, depth, 'sup');
        case 'code': return simple(node, depth, 'code');
        case 'style': return simple(node, depth, 'span');
        case 'table': return simple(node, depth, 'table');
        case 'tr': return simple(node, depth, 'tr');
        case 'th': return simple(node, depth, 'th');
        case 'td': return simple(node, depth, 'td');
        case 'image': {
          const url = binUrl(hrefOf(node).replace(/^#/, ''));
          if (!url) return null;
          const img = document.createElement('img');
          img.src = url;
          return img;
        }
        case 'a': {
          const e = document.createElement('a');
          const h = hrefOf(node);
          if (h.startsWith('#')) {
            e.dataset.goto = 'fb_' + h.slice(1);
            e.href = '#';
          } else if (/^(https?:|mailto:)/i.test(h)) external(e, h);
          inline(node, e, depth);
          return e;
        }
        case 'binary':
        case 'stylesheet':
          return null;
        default: return simple(node, depth, 'span');
      }
    }

    const desc = first(doc, 'description');
    const ti = desc && first(desc, 'title-info');
    const title = txt(first(ti, 'book-title'));
    const author = ti
      ? els(ti, 'author')
          .map((a) => ['first-name', 'middle-name', 'last-name'].map((n) => txt(first(a, n))).filter(Boolean).join(' '))
          .join(', ')
      : '';

    const units = [];
    const toc = [];
    const addUnit = (el) => {
      const u = document.createElement('section');
      u.className = 'unit';
      u.id = 'u' + units.length;
      if (el) u.append(el);
      units.push(u);
      return u;
    };
    const directTitle = (sec) => [...sec.children].find((c) => c.localName === 'title');

    // title page
    const front = document.createElement('div');
    front.className = 'front';
    const cover = ti && first(first(ti, 'coverpage'), 'image');
    if (cover) {
      const im = conv(cover, 0);
      if (im) front.append(im);
    }
    const h1 = document.createElement('h1');
    h1.textContent = title;
    front.append(h1);
    if (author) {
      const p = document.createElement('p');
      p.className = 'author';
      p.textContent = author;
      front.append(p);
    }
    const ann = ti && first(ti, 'annotation');
    if (ann) front.append(conv(ann, 0));
    const u0 = addUnit(front);
    toc.push({ title: title || 'Title page', id: u0.id, depth: 0 });

    const bodies = els(doc, 'body');
    const ordered = [...bodies.filter((b) => b.getAttribute('name') !== 'notes'), ...bodies.filter((b) => b.getAttribute('name') === 'notes')];
    const walkSubs = (sec, depth) => {
      for (const sub of [...sec.children].filter((c) => c.localName === 'section')) {
        const t = txt(directTitle(sub));
        if (t && depth <= 2) toc.push({ title: t, id: ids.get(sub), depth });
        walkSubs(sub, depth + 1);
      }
    };

    for (const body of ordered) {
      const isNotes = body.getAttribute('name') === 'notes';
      const secs = [...body.children].filter((c) => c.localName === 'section');
      const headKids = [...body.children].filter((c) => ['title', 'epigraph', 'image'].includes(c.localName));
      if (headKids.length || !secs.length) {
        const wrap = document.createElement('div');
        for (const c of secs.length ? headKids : [...body.children]) {
          const x = conv(c, -1);
          if (x) wrap.append(x);
        }
        const bt = txt(directTitle(body));
        if (isNotes && !bt) {
          const h = document.createElement('h2');
          h.textContent = 'Notes';
          wrap.prepend(h);
        }
        const u = addUnit(wrap);
        if (bt || isNotes) toc.push({ title: bt || 'Notes', id: u.id, depth: 0 });
      }
      secs.forEach((sec, i) => {
        const u = addUnit(conv(sec, 0));
        if (isNotes) {
          if (i === 0 && !toc.some((t) => t.title === 'Notes')) toc.push({ title: 'Notes', id: u.id, depth: 0 });
          return;
        }
        toc.push({ title: txt(directTitle(sec)) || `Section ${i + 1}`, id: u.id, depth: 0 });
        walkSubs(sec, 1);
      });
    }

    return { title, author, lang: txt(first(ti, 'lang')), units, toc };
  }

  // ---------------------------------------------------------------- entry point
  async function parseBook(buf) {
    const u8 = new Uint8Array(buf);
    let book;
    if (u8[0] === 0x50 && u8[1] === 0x4b) {
      const zip = await JSZip.loadAsync(buf);
      if (zip.file('META-INF/container.xml')) book = await parseEpub(zip);
      else {
        const files = Object.values(zip.files).filter((f) => !f.dir);
        const f = files.find((x) => /\.fb2$/i.test(x.name)) || files[0];
        if (!f) throw new Error('Empty archive');
        book = await parseFb2(await f.async('uint8array'));
      }
    } else {
      book = await parseFb2(u8);
    }
    if (!book.units.length) throw new Error('The book has no content');
    return book;
  }

  window.BookFormats = { parseBook };
})();

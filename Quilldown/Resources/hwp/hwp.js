// Quilldown HWP/HWPX viewer. Engine: rhwp (Rust + WASM, see README.md). Shared by macOS and Android.
// Pages are drawn as SVG when they come near the screen and released when they are far, so large documents stay light.
const QDHwp = (() => {
  const $ = id => document.getElementById(id);
  const scroller = $('scroller'), docEl = $('doc');
  const native = {
    pref: (k, d) => { try { const v = window.QD && window.QD.getPref ? window.QD.getPref(k) : localStorage.getItem('qd.' + k); return v === null || v === undefined || v === '' ? d : v; } catch (e) { return d; } },
    setPref: (k, v) => { try { if (window.QD && window.QD.setPref) window.QD.setPref(k, String(v)); else localStorage.setItem('qd.' + k, String(v)); } catch (e) {} },
    page: (i, n) => { try { if (window.QD && window.QD.pageChanged) window.QD.pageChanged(i, n); } catch (e) {} },
    toast: t => {
      if (window.__qdMac) { const el = $('toast'); el.textContent = t; el.classList.add('show'); clearTimeout(native._tt); native._tt = setTimeout(() => el.classList.remove('show'), 2600); return; }
      try { if (window.QD && window.QD.toast) window.QD.toast(t); } catch (e) {}
    },
  };
  function msg(t) { $('msg').textContent = t || ''; }

  let rhwp = null, doc = null, pages = [], key = '', cur = 0, zoom = 1, offsets = [], fmt = 'hwp';

  // rhwp measures text through this hook. A canvas gives the same widths the browser will use to draw the SVG.
  const mctx = document.createElement('canvas').getContext('2d');
  globalThis.measureTextWidth = (font, text) => { mctx.font = font; return mctx.measureText(text).width; };

  async function ensureEngine() {
    if (rhwp) return;
    const mod = await import('./rhwp.js');
    const bytes = await (await fetch('rhwp_bg.wasm')).arrayBuffer();
    await mod.default({ module_or_path: bytes });
    rhwp = mod;
  }

  // ---------------------------------------------------------------- open
  async function open(opts) {
    key = opts.key || '';
    msg('Loading...');
    try { await ensureEngine(); } catch (e) { msg(''); native.toast('Could not start the HWP engine'); return false; }
    let bytes;
    try { bytes = new Uint8Array(await (await fetch(opts.url)).arrayBuffer()); } catch (e) { msg(''); native.toast('Could not read this file'); return false; }
    fmt = bytes[0] === 0x50 && bytes[1] === 0x4B ? 'hwpx' : 'hwp'; // zip = HWPX, otherwise the OLE2 .hwp
    try {
      if (window.QDHwpEdit) QDHwpEdit.reset();
      if (doc) { try { doc.free(); } catch (e) {} }
      doc = new rhwp.HwpDocument(bytes);
    } catch (e) { msg(''); native.toast('This document could not be opened'); return false; }
    build();
    msg('');
    const pos = JSON.parse(native.pref('pos.' + key, 'null') || 'null');
    if (pos && pos.p > 0 && pos.p < pages.length) goTo(pos.p + 1, pos.f || 0);
    return true;
  }

  function pageDim(i) {
    try { const info = JSON.parse(doc.getPageInfo(i)); if (info.width > 0) return { w: info.width, h: info.height }; } catch (e) {}
    return { w: 793.7, h: 1122.5 };
  }
  const SVGNS = 'http://www.w3.org/2000/svg';
  // A page is a drawing layer (the SVG from the engine) under an overlay (selection and caret, used by the editor).
  function makePage(i, dim) {
    const div = document.createElement('div'); div.className = 'page'; div.dataset.i = i;
    div.style.paddingTop = (dim.h / dim.w * 100) + '%';
    const sv = document.createElement('div'); sv.className = 'sv';
    const ov = document.createElementNS(SVGNS, 'svg'); ov.setAttribute('class', 'ov');
    ov.setAttribute('viewBox', `0 0 ${dim.w} ${dim.h}`);
    div.append(sv, ov);
    pages[i] = { div, sv, ov, drawn: false, w: dim.w, h: dim.h };
    return div;
  }

  function build() {
    io.disconnect();
    docEl.replaceChildren(); pages = []; cur = 0; zoom = 1; docEl.style.width = '';
    const n = doc.pageCount();
    for (let i = 0; i < n; i++) {
      const dim = pageDim(i);
      docEl.append(makePage(i, dim));
      io.observe(pages[i].div);
    }
    $('pt').textContent = '/ ' + n; $('pn').value = '1';
    layoutOffsets();
    native.page(1, n);
  }

  // ---------------------------------------------------------------- drawing pages
  // Every page's SVG uses the same ids (body-clip-8 ...). In one document they would clash, so each page gets its own prefix.
  function uniqueIds(svg, i) {
    const ids = new Set(); svg.replace(/\bid="([^"]+)"/g, (_, id) => (ids.add(id), ''));
    if (!ids.size) return svg;
    return svg.replace(/\bid="([^"]+)"/g, (_, id) => `id="p${i}-${id}"`)
      .replace(/url\(#([^)]+)\)/g, (m, id) => ids.has(id) ? `url(#p${i}-${id})` : m)
      .replace(/(xlink:href|href)="#([^"]+)"/g, (m, a, id) => ids.has(id) ? `${a}="#p${i}-${id}"` : m);
  }
  function draw(i) {
    const p = pages[i]; if (!p || p.drawn) return;
    try { p.sv.innerHTML = uniqueIds(doc.renderPageSvg(i), i); p.drawn = true; }
    catch (e) { p.sv.textContent = ''; }
  }
  function release(i) { const p = pages[i]; if (!p || !p.drawn) return; p.sv.replaceChildren(); p.drawn = false; }

  const NEAR = 1600;      // draw pages within this many px of the screen
  const FAR = 4200;       // release pages beyond this
  const io = new IntersectionObserver(entries => {
    for (const e of entries) {
      const i = +e.target.dataset.i;
      if (e.isIntersecting) draw(i);
    }
    sweep();
  }, { root: scroller, rootMargin: NEAR + 'px 0px' });

  let sweepT = 0;
  function sweep() {
    if (sweepT) return;
    sweepT = setTimeout(() => {
      sweepT = 0;
      const top = scroller.scrollTop, bot = top + scroller.clientHeight;
      for (let i = 0; i < pages.length; i++) {
        const p = pages[i]; if (!p.drawn) continue;
        const t = p.div.offsetTop, b = t + p.div.offsetHeight;
        if (b < top - FAR || t > bot + FAR) release(i);
      }
    }, 300);
  }

  // ---------------------------------------------------------------- after an edit
  // Text may have moved between pages and the page count may have changed. Pages near the caret are drawn at once,
  // the other drawn pages follow one per tick so typing stays responsive in long documents.
  let resyncT = 0;
  function resync(focusPage) {
    const n = doc.pageCount();
    while (pages.length > n) { const p = pages.pop(); io.unobserve(p.div); p.div.remove(); }
    while (pages.length < n) { const i = pages.length; docEl.append(makePage(i, pageDim(i))); io.observe(pages[i].div); }
    $('pt').textContent = '/ ' + n;
    layoutOffsets();
    const order = pages.map((p, i) => i).filter(i => pages[i].drawn).sort((a, b) => Math.abs(a - focusPage) - Math.abs(b - focusPage));
    clearTimeout(resyncT);
    const step = () => {
      const i = order.shift(); if (i === undefined) return;
      if (pages[i] && pages[i].drawn) { pages[i].drawn = false; draw(i); }
      if (order.length) resyncT = setTimeout(step, 0);
    };
    for (let k = 0; k < 3 && order.length; k++) { const i = order.shift(); if (pages[i]) { pages[i].drawn = false; draw(i); } }
    if (order.length) resyncT = setTimeout(step, 0);
  }

  // ---------------------------------------------------------------- scrolling, current page, go to page
  function layoutOffsets() { offsets = pages.map(p => p.div.offsetTop); }
  let raf = 0, saveT = 0;
  scroller.addEventListener('scroll', () => {
    if (raf) return;
    raf = requestAnimationFrame(() => {
      raf = 0;
      const mid = scroller.scrollTop + scroller.clientHeight * 0.35;
      let lo = 0, hi = offsets.length - 1, idx = 0;
      while (lo <= hi) { const m = (lo + hi) >> 1; if (offsets[m] <= mid) { idx = m; lo = m + 1; } else hi = m - 1; }
      if (idx !== cur) { cur = idx; $('pn').value = String(cur + 1); native.page(cur + 1, pages.length); }
      clearTimeout(saveT);
      saveT = setTimeout(() => {
        const p = pages[cur]; if (!p) return;
        const f = Math.max(0, Math.min(1, (scroller.scrollTop - p.div.offsetTop) / Math.max(1, p.div.offsetHeight)));
        native.setPref('pos.' + key, JSON.stringify({ p: cur, f: +f.toFixed(3) }));
      }, 500);
      sweep();
    });
  });
  function goTo(n, frac) {
    n = Math.round(+n);
    if (!(n >= 1 && n <= pages.length)) { $('pn').value = String(cur + 1); return; }
    layoutOffsets();
    scroller.scrollTop = offsets[n - 1] + (frac || 0) * pages[n - 1].div.offsetHeight - 4;
  }
  $('pn').addEventListener('keydown', e => { if (e.key === 'Enter') { goTo($('pn').value); $('pn').blur(); } });
  $('pn').addEventListener('focus', e => e.target.select());
  window.addEventListener('resize', () => { layoutOffsets(); });

  // ---------------------------------------------------------------- pinch zoom (pages are vector, so nothing is redrawn)
  let pinch = null;
  scroller.addEventListener('touchstart', e => {
    if (e.touches.length === 2) {
      const [a, b] = e.touches;
      pinch = { d: Math.hypot(a.clientX - b.clientX, a.clientY - b.clientY), z: zoom };
    }
  }, { passive: true });
  scroller.addEventListener('touchmove', e => {
    if (!pinch || e.touches.length !== 2) return;
    e.preventDefault();
    const [a, b] = e.touches;
    const d = Math.hypot(a.clientX - b.clientX, a.clientY - b.clientY);
    const z = Math.min(5, Math.max(1, pinch.z * d / pinch.d));
    const cx = (a.clientX + b.clientX) / 2, cy = (a.clientY + b.clientY) / 2;
    const fx = (scroller.scrollLeft + cx) / docEl.clientWidth, fy = (scroller.scrollTop + cy) / docEl.scrollHeight;
    zoom = z; docEl.style.width = (z * 100) + '%';
    scroller.scrollLeft = fx * docEl.clientWidth - cx;
    scroller.scrollTop = fy * docEl.scrollHeight - cy;
  }, { passive: false });
  scroller.addEventListener('touchend', e => { if (pinch && e.touches.length < 2) { pinch = null; layoutOffsets(); } }, { passive: true });

  const internals = {
    scroller, native, resync, pageCount: () => pages.length,
    doc: () => doc, page: i => pages[i], pages: () => pages, layoutOffsets, goTo,
    zoom: () => zoom, rhwp: () => rhwp, format: () => fmt,
  };
  return { internals, open, goTo, count: () => pages.length, text: i => { try { return doc.getPageText ? doc.getPageText(i) : ''; } catch (e) { return ''; } }, drawnCount: () => pages.filter(p => p.drawn).length, current: () => cur };
})();

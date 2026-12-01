// Quilldown PDF viewer (pdf.js in a WebView). Pages render lazily; markup (highlighter, pen, pencil)
// is stored per document in the app (not inside the PDF) and drawn on an overlay canvas.
const QDPdf = (() => {
  pdfjsLib.GlobalWorkerOptions.workerSrc = 'pdfjs/pdf.worker.min.js';
  const $ = id => document.getElementById(id);
  const scroller = $('scroller'), docEl = $('doc'), bars = $('bars');
  // Page heights change after layout (see setSize), and the scroll position is corrected here, not by the browser.
  scroller.style.overflowAnchor = 'none';
  const bridge = window.QD || { loadState: () => '', saveState() {}, pageChanged() {}, exportPage() {}, exportDone() {}, toast() {}, markState() {}, saveBegin() {}, saveChunk() {}, saveEnd() {} };
  // Device pixel ratio for page bitmaps. (Measured: pdf.js render time does not depend on the bitmap size, so a lower
  // ratio would only save memory, and text was visibly softer at 2 on a 2.6x screen.)
  const DPR = Math.min(window.devicePixelRatio || 1, 2.5);
  // Widest page bitmap (zoomed in): 2048 x ~2900 is about 24 MB a page, where 3000 was about 51 MB.
  const MAX_CANVAS_W = 2048;
  const SETTLE_MS = 150;         // a scroll that has been quiet this long is over
  const FAST = 1.2;              // scroll speed (CSS px per ms) from which pages are drawn where the view is heading
  const AHEAD = 3;               // pages drawn ahead of the view in the scroll direction (fewer when zoomed in)
  const CACHE_PX = 16e6;         // page bitmap pixels kept (about 64 MB), oldest out of view dropped first
  // Shared pdf.js worker, started with the page so its script is parsed before the first document is opened.
  const pdfWorker = new pdfjsLib.PDFWorker();
  // Timing marks for measurements, only when localStorage.qdperf is "1".
  const perf = (() => { try { return localStorage.getItem('qdperf') === '1'; } catch (e) { return false; } })();

  let pdf = null, key = '', pages = [], cur = 0, zoom = 1, gen = 0;
  let state = { bookmarks: [], ann: {} };
  let tool = 'hand', color = '#000000';
  let undo = [], saveTimer = null, zoomTimer = null, posTimer = null;
  let docUrl = '', auto = false, dirty = false, saving = false, again = false, autoTimer = null, worker = null, jobId = 0;
  let searchToken = 0, matches = [], matchIdx = -1;
  let textCache = {};

  const PALETTE = {
    hl: ['#ffe14d', '#7be37b', '#ff9ccf', '#ffb347'],
    pen: ['#000000', '#d32f2f', '#1976d2', '#2e7d32'],
  };
  const STROKE_W = { pen: 0.004, pencil: 0.0026, hl: 0.03 };
  const ALPHA = { pen: 1, pencil: 0.7, hl: 0.4 };

  function layout() {}
  window.addEventListener('resize', () => { layout(); restore(); unbad(); schedule(); });

  function msg(t) { $('msg').textContent = t || ''; }

  // ---------------------------------------------------------------- open
  // Only the first page (and the page to return to) is asked for before the document shows. Every other page starts
  // with the first page's shape and gets its real size when it comes near the view, or from a pass in the background.

  async function open(opts) {
    writePos();
    const g = ++gen;
    $('pwPanel').classList.remove('show'); // a password prompt of the previous document must not stay over this one
    restorePos = null; fix = null;
    if (perf) window.__perf = { t0: opts.t0 || 0, js: Date.now(), first: 0, done: 0, sizes: 0 };
    if (pdf) { const old = pdf; pdf = null; old.destroy().catch(() => {}); }
    cancelRender();
    key = opts.key || ''; docUrl = opts.url || ''; auto = !!opts.auto; dirty = false; again = false; clearTimeout(autoTimer);
    state = { bookmarks: [], ann: {} };
    try { const s = JSON.parse(bridge.loadState(key) || '{}'); state = { bookmarks: s.bookmarks || [], ann: s.ann || {} }; } catch (e) {}
    undo = []; updateUndo();
    docEl.replaceChildren(); pages = []; cur = 0; scroller.scrollTop = 0; zoom = 1; docEl.style.width = '100%'; textCache = {};
    matches = []; matchIdx = -1; $('cnt').textContent = '';
    msg('Loading...');
    layout();
    // The file is read once. A "-qd" copy (the app saw this app's markup while copying it in) carries the markup as
    // annotations: take it out so it can be edited and erased like new strokes.
    let imported = {}, source = { url: opts.url, disableRange: true, disableStream: true };
    try {
      const raw = await (await fetch(opts.url)).arrayBuffer();
      source = { data: new Uint8Array(raw) };
      if (opts.qd) {
        const r = await runWorker({ mode: 'split', bytes: raw.slice(0) });
        if (r.bytes) { imported = r.strokes; source = { data: new Uint8Array(r.bytes) }; }
      }
    } catch (e) {}
    if (g !== gen) return false;
    if (perf) window.__perf.read = Date.now();
    source.worker = pdfWorker;
    const task = pdfjsLib.getDocument(source);
    task.onPassword = (update, reason) => askPassword(update, reason);
    let doc;
    try { doc = await task.promise; } catch (e) { if (g === gen) { msg(''); bridge.toast('Could not open this PDF'); } return false; }
    if (g !== gen) { doc.destroy().catch(() => {}); return false; }
    pdf = doc;
    if (perf) window.__perf.doc = Date.now();
    const n = pdf.numPages;
    const p1 = await pdf.getPage(1);
    if (g !== gen) return false;
    const vp1 = p1.getViewport({ scale: 1 }), r1 = vp1.height / vp1.width;
    const frag = document.createDocumentFragment();
    for (let i = 0; i < n; i++) {
      const div = document.createElement('div'); div.className = 'page';
      div.dataset.i = i;
      const pc = document.createElement('canvas'), ic = document.createElement('canvas'), hl = document.createElement('div');
      pc.width = pc.height = ic.width = ic.height = 1;
      ic.className = 'ink'; hl.className = 'hl';
      div.append(pc, ic, hl);
      div.style.paddingTop = (r1 * 100) + '%';
      frag.append(div);
      pages.push({ i, div, pc, ic, hl, p: null, pp: null, vp: vp1, r: r1, q: 0, w: 0, seen: 0 });
    }
    pages[0].p = p1;
    docEl.append(frag);
    msg('');
    $('pt').textContent = '/ ' + n;
    // Pages that carry imported markup need their real size to place it.
    const ik = Object.keys(imported).filter(k => pages[+k]);
    if (ik.length) {
      await Promise.all(ik.map(k => ensurePage(+k).catch(() => {})));
      if (g !== gen) return false;
      state.ann = {};
      for (const k of ik) {
        const pg = pages[+k];
        if (!pg.p) continue;
        state.ann[k] = imported[k].map(s => {
          const p = [];
          for (let j = 0; j < s.p.length; j += 2) {
            const v = pg.vp.convertToViewportPoint(s.p[j], s.p[j + 1]);
            p.push([+(v[0] / pg.vp.width).toFixed(4), +(v[1] / pg.vp.height).toFixed(4)]);
          }
          const t = s.a < 0.5 ? 'hl' : s.a < 0.9 ? 'pencil' : 'pen';
          return { t, c: s.c, w: +(s.w / pg.vp.width).toFixed(5), p };
        });
      }
      save(); dirty = false;
    }
    // Back to where this document was left.
    let pos = parseFloat(bridge.loadState(key + '.pos'));
    if (!(pos >= 0 && pos < n)) pos = 0;
    if (pos >= 1) { try { await ensurePage(Math.floor(pos)); } catch (e) {} }
    if (g !== gen) return false;
    restorePos = pos;
    restore();
    fast = false;
    schedule();
    attachDrawing(); updateSaveBtn();
    bridge.pageChanged(cur + 1, n);
    updateMark();
    if (perf) window.__perf.done = Date.now();
    fillSizes(g);
    return true;
  }

  function askPassword(update, reason) {
    const panel = $('pwPanel'); panel.style.top = (bars.offsetHeight + 8) + 'px'; panel.classList.add('show');
    $('pw').value = ''; $('pw').focus();
    $('pwOk').onclick = () => { panel.classList.remove('show'); update($('pw').value); };
  }

  // The page proxy and real size of page i.
  function ensurePage(i) {
    const pg = pages[i];
    if (pg.p) return Promise.resolve(pg);
    const d = pdf;
    return pg.pp || (pg.pp = d.getPage(i + 1).then(p => {
      if (d !== pdf) return pg;
      pg.p = p; setSize(pg, p.getViewport({ scale: 1 }));
      return pg;
    }, e => { pg.pp = null; throw e; }));
  }

  function setSize(pg, vp) {
    pg.vp = vp;
    const r = vp.height / vp.width;
    if (Math.abs(r - pg.r) < 1e-4) return;
    // A page above the one at the top of the view that changes height would move what is on screen. The top page is
    // kept where it is, with one scroll correction per frame (scrollTop is rounded, and per-page corrections add up).
    if (!fix) {
      const ai = pageAt(scroller.scrollTop);
      if (pg.i < ai) { fix = { el: pages[ai].div, before: pages[ai].div.getBoundingClientRect().top }; requestAnimationFrame(applyFix); }
    }
    pg.r = r; pg.div.style.paddingTop = (r * 100) + '%';
  }

  let fix = null;
  function applyFix() {
    const f = fix; fix = null;
    if (!f || !f.el.isConnected) return;
    scroller.scrollTop += f.el.getBoundingClientRect().top - f.before;
    lastY = scroller.scrollTop;
  }

  // Real sizes of the remaining pages, one at a time after the first view is up.
  async function fillSizes(g) {
    for (let i = 0; i < pages.length; i++) {
      if (g !== gen) return;
      while (fast && g === gen) await new Promise(r => setTimeout(r, SETTLE_MS));
      if (g !== gen) return;
      if (!pages[i].p) { try { await ensurePage(i); } catch (e) {} }
    }
    if (perf && g === gen) window.__perf.sizes = Date.now();
  }

  // ---------------------------------------------------------------- rendering
  // One page renders at a time, in order: pages in view, then the next pages in the scroll direction, then one behind.
  // During a fling the "view" is where the scroll will be a few render times from now, so pages are ready on arrival
  // instead of being drawn after they have already gone by. Finished bitmaps are kept (up to CACHE_PX) and only drawn
  // again when the zoom or width changes. (A low-resolution first pass was measured and drew no faster: pdf.js time
  // goes into the drawing calls, not the pixel count.)

  function cssWidth() { return docEl.clientWidth || scroller.clientWidth; }

  let running = null, busy = false, clock = 0, fast = false, dir = 1, vel = 0, lastY = 0, lastT = 0, settleTimer = null;

  // Index of the last page whose top is at or above y (binary search over the page offsets).
  function pageAt(y) {
    let lo = 0, hi = pages.length - 1;
    while (lo < hi) { const m = (lo + hi + 1) >> 1; if (pages[m].div.offsetTop <= y) lo = m; else hi = m - 1; }
    return lo;
  }

  function viewRange(lead) {
    const max = scroller.scrollHeight - scroller.clientHeight;
    const top = Math.max(0, Math.min(max, scroller.scrollTop + (lead ? vel * lead : 0)));
    return [pageAt(top), pageAt(top + scroller.clientHeight)];
  }

  function nextJob() {
    const cw = cssWidth();
    if (!pdf || !pages.length || !cw) return null;
    // While flinging, aim at where the view will be once a page has had time to draw (a few render times ahead).
    const [a, b] = viewRange(fast ? lead() : 0), n = pages.length, t = ++clock;
    const vis = [];
    for (let i = a; i <= b; i++) { pages[i].seen = t; if (!pages[i].bad) vis.push(pages[i]); }
    if (dir < 0) vis.reverse();
    const near = [], order = [], ah = ahead(cw);
    for (let k = 1; k <= ah; k++) order.push(dir > 0 ? b + k : a - k);
    order.push(dir > 0 ? a - 1 : b + 1);
    // evict() keeps every page within ahead() of the view, so these are never dropped right after being drawn.
    for (const i of order) if (i >= 0 && i < n && !pages[i].bad) near.push(pages[i]);
    for (const pg of vis) if (!pg.q) return pg;
    if (pinch) return null; // the zoom is still moving: redraw when it ends
    for (const pg of near) if (!pg.q) return pg;
    if (fast) return null;
    // After a zoom, bitmaps of the old size stay up (stretched) until they are drawn again at the new size.
    for (const pg of vis) if (pg.w !== cw) return pg;
    for (const pg of near) if (pg.w !== cw) return pg;
    return null;
  }

  // Pages drawn ahead: AHEAD at normal size, fewer when zoomed in so the pages kept around the view fit in CACHE_PX.
  function ahead(cw) {
    const w = Math.min(cw * DPR, MAX_CANVAS_W), px = w * w * (pages.length ? pages[cur].r : 1.4);
    return Math.max(1, Math.min(AHEAD, Math.floor(CACHE_PX / px) - 3));
  }

  let renderMs = 40;
  function lead() { return Math.min(500, Math.max(60, renderMs * 4)); }

  // A new document starts its own loop: one left waiting on a destroyed document (pdf.js does not settle requests
  // that were pending when a document is destroyed) must not hold up the new one.
  let busyGen = -1;
  function schedule() { if (!busy || busyGen !== gen) pump(); }

  async function pump() {
    const g = gen;
    busy = true; busyGen = g;
    try {
      for (let pg; g === gen && (pg = nextJob());) await renderPage(pg);
    } finally { if (busyGen === g) busy = false; }
  }

  // Pages that failed get another chance when the size changes (a failure can be a passing lack of memory).
  function unbad() { for (const pg of pages) pg.bad = false; }

  async function renderPage(pg) {
    const cw = cssWidth(), g = gen;
    // A page that cannot be read or drawn is not tried again (it would come back as the next job forever).
    try { await ensurePage(pg.i); } catch (e) { pg.bad = true; return; }
    if (g !== gen) return;
    const scale = Math.min(cw * DPR, MAX_CANVAS_W) / pg.vp.width;
    const vp = pg.p.getViewport({ scale });
    // Drawn off screen and swapped in when finished, so the old bitmap stays visible until then.
    const c = document.createElement('canvas');
    c.width = Math.floor(vp.width); c.height = Math.floor(vp.height);
    const t0 = performance.now();
    let task;
    try { task = pg.p.render({ canvasContext: c.getContext('2d'), viewport: vp }); } catch (e) { pg.bad = true; return; }
    running = { pg, task };
    let done = false;
    try { await task.promise; done = true; } catch (e) {}
    if (running && running.task === task) running = null;
    if (!done || g !== gen) { c.width = c.height = 1; if (!done && g === gen) pg.bad = true; return; }
    const old = pg.pc;
    pg.div.replaceChild(c, old); old.width = old.height = 1;
    pg.pc = c; pg.q = 1; pg.w = cw;
    renderMs = (renderMs * 3 + performance.now() - t0) / 4;
    if (perf) { pg.div.dataset.p = 'hi'; if (!window.__perf.first) window.__perf.first = Date.now(); (window.__perf.r = window.__perf.r || []).push([2, Math.round(performance.now() - t0)]); }
    drawInk(pg);
    evict();
  }

  function cancelRender() {
    if (running) { try { running.task.cancel(); } catch (e) {} running = null; }
  }

  function release(pg) {
    pg.pc.width = pg.pc.height = 1;
    if (!(stroke && stroke.pg === pg)) pg.ic.width = pg.ic.height = 1;
    pg.q = 0; pg.w = 0;
    if (perf) delete pg.div.dataset.p;
  }

  // Drops the least recently seen bitmaps once the kept pixels pass CACHE_PX. Pages in or next to the view stay.
  function evict() {
    let px = 0; const held = [];
    for (const pg of pages) if (pg.q) { px += pg.pc.width * pg.pc.height + pg.ic.width * pg.ic.height; held.push(pg); }
    if (px <= CACHE_PX) return;
    const [a0, b0] = viewRange(), [a1, b1] = viewRange(fast ? lead() : 0), a = Math.min(a0, a1), b = Math.max(b0, b1), ah = ahead(cssWidth());
    held.sort((x, y) => x.seen - y.seen);
    for (const pg of held) {
      if (px <= CACHE_PX) break;
      if (pg.i >= a - ah && pg.i <= b + ah) continue;
      px -= pg.pc.width * pg.pc.height + pg.ic.width * pg.ic.height;
      release(pg);
    }
  }

  // ---------------------------------------------------------------- scrolling, page, pinch zoom

  let raf = 0;
  scroller.addEventListener('scroll', () => {
    const y = scroller.scrollTop, t = performance.now();
    if (y !== lastY) {
      const v = (y - lastY) / Math.max(1, t - lastT);
      dir = v > 0 ? 1 : -1; vel = (vel + v) / 2;
      if (Math.abs(v) > FAST) fast = true;
    }
    lastY = y; lastT = t;
    clearTimeout(settleTimer);
    settleTimer = setTimeout(() => { fast = false; vel = 0; schedule(); }, SETTLE_MS);
    if (raf) return;
    raf = requestAnimationFrame(() => {
      raf = 0;
      if (!pages.length) return;
      const idx = pageAt(scroller.scrollTop + scroller.clientHeight * 0.35);
      if (idx !== cur) { cur = idx; $('pn').value = String(cur + 1); bridge.pageChanged(cur + 1, pages.length); updateMark(); }
      clearTimeout(posTimer); posTimer = setTimeout(writePos, 600);
      schedule();
    });
  });

  // Scrolls to the saved position. The view can still be unmeasured (the page was loaded while hidden): then this
  // waits for the first resize, since every page height is 0 until the width is known.
  let restorePos = null;
  function restore() {
    if (restorePos === null || !cssWidth() || !scroller.clientHeight) return;
    const at = Math.floor(restorePos);
    scroller.scrollTop = restorePos ? pages[at].div.offsetTop + (restorePos - at) * span(at) : 0;
    restorePos = null;
    lastY = scroller.scrollTop;
    cur = pageAt(scroller.scrollTop + scroller.clientHeight * 0.35);
    $('pn').value = String(cur + 1);
    bridge.pageChanged(cur + 1, pages.length); updateMark();
  }

  // Remembers the page in view (with the fraction scrolled into it) so the document reopens there.
  function writePos() {
    clearTimeout(posTimer);
    if (!key || !pages.length || restorePos !== null || !pages[0].div.offsetHeight) return;
    const top = scroller.scrollTop, i = pageAt(top);
    const f = Math.min(0.999, Math.max(0, (top - pages[i].div.offsetTop) / span(i)));
    bridge.saveState(key + '.pos', (i + f).toFixed(4));
  }

  // Height of page i including the gap below it.
  function span(i) {
    const d = pages[i].div;
    return (i + 1 < pages.length ? pages[i + 1].div.offsetTop - d.offsetTop : d.offsetHeight) || 1;
  }

  let pinch = null;
  scroller.addEventListener('touchstart', e => {
    if (e.touches.length === 2) {
      cancelStroke();
      const [a, b] = e.touches;
      pinch = { d: Math.hypot(a.clientX - b.clientX, a.clientY - b.clientY), z: zoom };
    }
  }, { passive: true });
  scroller.addEventListener('touchmove', e => {
    // With a drawing tool selected one finger draws, so it must never scroll the page.
    if (tool !== 'hand' && e.touches.length === 1 && e.cancelable) e.preventDefault();
    if (!pinch || e.touches.length !== 2) return;
    e.preventDefault();
    const [a, b] = e.touches;
    const d = Math.hypot(a.clientX - b.clientX, a.clientY - b.clientY);
    const z = Math.min(5, Math.max(1, pinch.z * d / pinch.d));
    const cx = (a.clientX + b.clientX) / 2, cy = (a.clientY + b.clientY) / 2 - scroller.getBoundingClientRect().top;
    const fx = (scroller.scrollLeft + cx) / docEl.clientWidth, fy = (scroller.scrollTop + cy) / docEl.scrollHeight;
    zoom = z; docEl.style.width = (z * 100) + '%';
    scroller.scrollLeft = fx * docEl.clientWidth - cx;
    scroller.scrollTop = fy * docEl.scrollHeight - cy;
  }, { passive: false });
  scroller.addEventListener('touchend', e => {
    if (pinch && e.touches.length < 2) { pinch = null; clearTimeout(zoomTimer); zoomTimer = setTimeout(() => { unbad(); schedule(); }, 200); }
  }, { passive: true });

  // ---------------------------------------------------------------- markup

  function strokeStyle(s) { return { w: STROKE_W[s.t], a: ALPHA[s.t] }; }

  function drawStroke(ctx, s, cw, ch) {
    const pts = s.p; if (!pts.length) return;
    ctx.save();
    ctx.globalAlpha = ALPHA[s.t];
    ctx.strokeStyle = s.c; ctx.fillStyle = s.c;
    ctx.lineCap = s.t === 'hl' ? 'butt' : 'round'; ctx.lineJoin = 'round';
    ctx.lineWidth = s.w * cw;
    if (s.t === 'pencil') { ctx.shadowColor = s.c; ctx.shadowBlur = 0.6; }
    ctx.beginPath();
    ctx.moveTo(pts[0][0] * cw, pts[0][1] * ch);
    if (pts.length === 1) ctx.lineTo(pts[0][0] * cw + 0.1, pts[0][1] * ch);
    for (let i = 1; i < pts.length - 1; i++) {
      const mx = (pts[i][0] + pts[i + 1][0]) / 2 * cw, my = (pts[i][1] + pts[i + 1][1]) / 2 * ch;
      ctx.quadraticCurveTo(pts[i][0] * cw, pts[i][1] * ch, mx, my);
    }
    if (pts.length > 1) ctx.lineTo(pts[pts.length - 1][0] * cw, pts[pts.length - 1][1] * ch);
    ctx.stroke();
    ctx.restore();
  }

  // The markup layer has a bitmap only on pages that have markup (or a stroke in progress), at full resolution.
  function drawInk(pg) {
    if (!pg) return;
    const list = state.ann[pg.i] || [], c = pg.ic;
    if (!list.length && !(stroke && stroke.pg === pg)) { if (c.width > 1) c.width = c.height = 1; return; }
    const cw = cssWidth();
    if (cw) {
      const w = Math.floor(Math.min(cw * DPR, MAX_CANVAS_W)), h = Math.floor(w * pg.r);
      if (c.width !== w || c.height !== h) { c.width = w; c.height = h; }
    }
    const ctx = c.getContext('2d');
    ctx.clearRect(0, 0, c.width, c.height);
    for (const s of list) drawStroke(ctx, s, c.width, c.height);
  }

  function save() {
    clearTimeout(saveTimer);
    saveTimer = setTimeout(() => bridge.saveState(key, JSON.stringify(state)), 400);
  }

  let stroke = null; // { pg, i, s }
  function cancelStroke() { if (stroke) { const pg = stroke.pg; stroke = null; drawInk(pg); } }

  function attachDrawing() {
    pages.forEach((pg, i) => {
      const c = pg.ic;
      const pt = e => { const r = c.getBoundingClientRect(); return [+((e.clientX - r.left) / r.width).toFixed(4), +((e.clientY - r.top) / r.height).toFixed(4)]; };
      c.addEventListener('pointerdown', e => {
        if (tool === 'hand' || (e.pointerType === 'touch' && pinch)) return;
        e.preventDefault(); c.setPointerCapture(e.pointerId);
        if (tool === 'erase') { stroke = { pg, i, erasing: true, removed: [] }; eraseAt(pg, i, pt(e), stroke); return; }
        stroke = { pg, i, s: { t: tool, c: color, w: STROKE_W[tool], p: [pt(e)] } };
        drawInk(pg);
      });
      c.addEventListener('pointermove', e => {
        if (!stroke || stroke.pg !== pg) return;
        e.preventDefault();
        if (stroke.erasing) { eraseAt(pg, i, pt(e), stroke); return; }
        stroke.s.p.push(pt(e));
        drawInk(pg);
        drawStroke(c.getContext('2d'), stroke.s, c.width, c.height);
      });
      const end = e => {
        if (!stroke || stroke.pg !== pg) return;
        if (stroke.erasing) { if (stroke.removed.length) { undo.push({ k: 'erase', i, items: stroke.removed }); updateUndo(); annChanged(); } }
        else { (state.ann[i] = state.ann[i] || []).push(stroke.s); undo.push({ k: 'add', i, s: stroke.s }); updateUndo(); annChanged(); }
        stroke = null;
      };
      c.addEventListener('pointerup', end);
      c.addEventListener('pointercancel', () => cancelStroke());
    });
  }

  function eraseAt(pg, i, p, st) {
    const list = state.ann[i] || [];
    const W = pg.div.clientWidth, H = pg.div.clientHeight, r = 14;
    for (let k = list.length - 1; k >= 0; k--) {
      const hit = list[k].p.some(q => Math.hypot((q[0] - p[0]) * W, (q[1] - p[1]) * H) < r + list[k].w * W / 2);
      if (hit) {
        const [s] = list.splice(k, 1);
        st.removed.push({ s, k });
      }
    }
    drawInk(pg);
  }

  function doUndo() {
    const a = undo.pop(); if (!a) return;
    const list = state.ann[a.i] = state.ann[a.i] || [];
    if (a.k === 'add') { const k = list.indexOf(a.s); if (k >= 0) list.splice(k, 1); }
    else { for (const it of a.items.slice().reverse()) list.splice(Math.min(it.k, list.length), 0, it.s); }
    drawInk(pages[a.i]); updateUndo(); annChanged();
  }
  function updateUndo() { $('bUndo').disabled = undo.length === 0; }

  function setTool(t) {
    tool = t;
    document.body.classList.toggle('drawing', t !== 'hand');
    document.querySelectorAll('[data-tool]').forEach(b => b.classList.toggle('on', b.dataset.tool === t));
    renderSwatches();
  }
  function renderSwatches() {
    const sw = $('swatches'); sw.replaceChildren(); sw.classList.toggle('show', tool === 'hl' || tool === 'pen' || tool === 'pencil');
    const list = tool === 'hl' ? PALETTE.hl : (tool === 'pen' || tool === 'pencil') ? PALETTE.pen : [];
    if (list.length && !list.includes(color)) color = list[0];
    for (const c of list) {
      const b = document.createElement('button'); b.className = 'sw' + (c === color ? ' on' : ''); b.setAttribute('aria-label', c);
      b.style.background = c; b.onclick = () => { color = c; renderSwatches(); };
      sw.append(b);
    }
  }

  // ---------------------------------------------------------------- go to page, bookmarks

  function goTo(n) {
    n = Math.round(+n);
    if (!(n >= 1 && n <= pages.length)) { $('pn').value = String(cur + 1); return; }
    scroller.scrollTop = pages[n - 1].div.offsetTop - 4;
  }
  function updateMark() { const on = state.bookmarks.includes(cur); const b = $('bMark'); if (b) b.classList.toggle('on', on); bridge.markState(on); }
  function toggleMark() {
    const i = state.bookmarks.indexOf(cur);
    if (i >= 0) state.bookmarks.splice(i, 1); else state.bookmarks = [...state.bookmarks, cur].sort((a, b) => a - b);
    updateMark(); save();
  }
  function showList() {
    const p = $('listPanel');
    if (p.classList.contains('show')) { p.classList.remove('show'); return; }
    p.style.top = (bars.offsetHeight + 8) + 'px'; p.replaceChildren();
    if (!state.bookmarks.length) { p.textContent = 'No bookmarks yet'; p.style.padding = '16px'; } else p.style.padding = '8px';
    for (const b of state.bookmarks) {
      const row = document.createElement('div'); row.className = 'row';
      const go = document.createElement('span'); go.textContent = 'Page ' + (b + 1); go.style.flex = '1';
      go.onclick = () => { p.classList.remove('show'); goTo(b + 1); }; go.style.cursor = 'pointer';
      const del = document.createElement('button'); del.textContent = 'Remove';
      del.onclick = () => { state.bookmarks = state.bookmarks.filter(x => x !== b); save(); updateMark(); showList(); showList(); };
      row.append(go, del); p.append(row);
    }
    p.classList.add('show');
  }

  // ---------------------------------------------------------------- search

  async function pageText(i) {
    if (textCache[i]) return textCache[i];
    const pg = await ensurePage(i), tc = await pg.p.getTextContent();
    let str = ''; const items = [];
    for (const it of tc.items) {
      if (typeof it.str !== 'string') continue;
      const start = str.length; str += it.str; const end = str.length;
      if (it.hasEOL) str += ' ';
      items.push({ start, end, x: it.transform[4], y: it.transform[5], w: it.width, h: Math.hypot(it.transform[2], it.transform[3]) || it.height || 10 });
    }
    return (textCache[i] = { str: str.toLowerCase(), items });
  }

  function rectsFor(i, ms, me, t) {
    const vp = pages[i].vp, out = [];
    for (const it of t.items) {
      if (it.end <= ms || it.start >= me || it.end === it.start) continue;
      const len = it.end - it.start, s = Math.max(ms, it.start) - it.start, e = Math.min(me, it.end) - it.start;
      const x1 = it.x + it.w * s / len, x2 = it.x + it.w * e / len;
      const r = vp.convertToViewportRectangle([x1, it.y - it.h * 0.2, x2, it.y + it.h * 0.9]);
      const l = Math.min(r[0], r[2]), tp = Math.min(r[1], r[3]);
      out.push([l / vp.width, tp / vp.height, Math.abs(r[2] - r[0]) / vp.width, Math.abs(r[3] - r[1]) / vp.height]);
    }
    return out;
  }

  function clearHl() { for (const pg of pages) pg.hl.replaceChildren(); }

  async function search(q) {
    const token = ++searchToken;
    clearHl(); matches = []; matchIdx = -1; $('cnt').textContent = '';
    q = (q || '').trim().toLowerCase();
    if (!q || !pdf) return;
    $('cnt').textContent = '...';
    for (let i = 0; i < pages.length; i++) {
      const t = await pageText(i);
      if (token !== searchToken) return;
      let from = 0, idx;
      while ((idx = t.str.indexOf(q, from)) >= 0) {
        const rects = rectsFor(i, idx, idx + q.length, t);
        if (rects.length) matches.push({ i, rects });
        from = idx + q.length;
      }
      if (i === 0 || i % 20 === 0) $('cnt').textContent = matches.length ? '1 / ' + matches.length + '+' : '...';
    }
    if (token !== searchToken) return;
    for (const m of matches) for (const r of m.rects) {
      const d = document.createElement('i');
      d.style.cssText = `left:${r[0] * 100}%;top:${r[1] * 100}%;width:${r[2] * 100}%;height:${r[3] * 100}%`;
      pages[m.i].hl.append(d); (m.els = m.els || []).push(d);
    }
    if (!matches.length) { $('cnt').textContent = 'No results'; return; }
    showMatch(0);
  }

  function showMatch(n) {
    if (!matches.length) return;
    if (matchIdx >= 0) matches[matchIdx].els.forEach(d => d.classList.remove('cur'));
    matchIdx = (n + matches.length) % matches.length;
    const m = matches[matchIdx]; m.els.forEach(d => d.classList.add('cur'));
    $('cnt').textContent = (matchIdx + 1) + ' / ' + matches.length;
    const pg = pages[m.i];
    scroller.scrollTop = pg.div.offsetTop + m.rects[0][1] * pg.div.offsetHeight - scroller.clientHeight * 0.3;
  }

  function toggleSearch(show) {
    const bar = $('search'); const on = show === undefined ? bar.style.display !== 'flex' : show; // hidden by the stylesheet at first
    bar.style.display = on ? 'flex' : 'none'; $('bFind').classList.toggle('on', on);
    layout();
    if (on) $('q').focus(); else { $('q').value = ''; searchToken++; clearHl(); matches = []; matchIdx = -1; $('cnt').textContent = ''; }
  }

  // ---------------------------------------------------------------- export with markup (flattened pages)

  async function exportFlat() {
    if (!pdf) return;
    const total = pages.length;
    for (let i = 0; i < total; i++) {
      const pg = await ensurePage(i), vp0 = pg.vp, scale = 1500 / vp0.width, vp = pg.p.getViewport({ scale });
      const c = document.createElement('canvas'); c.width = Math.floor(vp.width); c.height = Math.floor(vp.height);
      // Software canvas: a GPU-backed canvas of this size lost part of its contents in the emulator's WebView.
      const ctx = c.getContext('2d', { willReadFrequently: true });
      ctx.fillStyle = '#fff'; ctx.fillRect(0, 0, c.width, c.height);
      await pg.p.render({ canvasContext: ctx, viewport: vp }).promise;
      // Plain source-over: canvas 'multiply' blanks the whole canvas in some WebView versions (seen on WebView 120).
      for (const s of (state.ann[i] || [])) drawStroke(ctx, s, c.width, c.height);
      bridge.exportPage(i, total, c.toDataURL('image/jpeg', 0.88).split(',')[1], c.width, c.height);
      c.width = 1;
    }
    bridge.exportDone();
  }


  // ---------------------------------------------------------------- save into a PDF copy (-qd)
  // Strokes are drawn on the overlay immediately and never touch the PDF while drawing. Saving builds a copy of the
  // original PDF with the strokes added as Ink annotations. The work runs in a Web Worker, so drawing stays smooth.

  function annChanged() { save(); dirty = true; updateSaveBtn(); if (auto) scheduleAuto(); }

  function scheduleAuto(ms) {
    clearTimeout(autoTimer);
    autoTimer = setTimeout(() => {
      if (stroke || pinch) { scheduleAuto(1500); return; } // never save in the middle of a gesture
      saveNow(false);
    }, ms || 4000);
  }

  function updateSaveBtn() {
    const b = $('bSave'); if (!b) return;
    b.classList.toggle('saving', saving);
    b.classList.toggle('dirty', dirty && !saving);
  }

  function setAuto(on) {
    auto = !!on;
    if (!auto) clearTimeout(autoTimer); else if (dirty) scheduleAuto(1500);
  }

  async function strokesForSave() {
    const out = {};
    for (const pg of pages) {
      const i = pg.i, list = state.ann[i];
      if (!list || !list.length) continue;
      await ensurePage(i);
      const vp = pg.vp;
      out[i] = list.map(s => {
        const p = [];
        for (const q of s.p) { const r = vp.convertToPdfPoint(q[0] * vp.width, q[1] * vp.height); p.push(r[0], r[1]); }
        return { t: s.t, c: s.c, a: ALPHA[s.t], w: s.w * vp.width, cap: s.t === 'hl' ? 0 : 1, p };
      });
    }
    return out;
  }

  function runWorker(msg) {
    const id = ++jobId;
    return new Promise((resolve, reject) => {
      const w = getWorker();
      w.onmessage = e => { if (e.data.id !== id) return; e.data.error ? reject(new Error(e.data.error)) : resolve(e.data); };
      w.onerror = e => reject(new Error(e.message || 'worker'));
      w.postMessage({ id, ...msg }, msg.bytes ? [msg.bytes] : []);
    });
  }

  function getWorker() {
    if (worker) return worker;
    worker = new Worker('pdfjs/savework.js');
    return worker;
  }

  async function saveNow(manual) {
    if (!pdf) return;
    if (saving) { again = true; return; }
    if (manual && !hasMarkup()) { bridge.toast('Nothing to save yet'); return; }
    saving = true; dirty = false; updateSaveBtn();
    const id = ++jobId;
    try {
      const strokes = await strokesForSave();
      const bytes = await (await fetch(docUrl)).arrayBuffer();
      const out = await new Promise((resolve, reject) => {
        const w = getWorker();
        w.onmessage = e => { if (e.data.id !== id) return; e.data.error ? reject(new Error(e.data.error)) : resolve(e.data.bytes); };
        w.onerror = e => reject(new Error(e.message || 'worker'));
        w.postMessage({ id, bytes, pages: strokes }, [bytes]);
      });
      await sendBytes(out, manual);
    } catch (e) {
      dirty = true;
      bridge.toast(String(e.message) === 'encrypted' ? 'Password-protected PDF: cannot save markup into it' : 'Save failed: ' + e.message);
      if (String(e.message) === 'encrypted') { auto = false; clearTimeout(autoTimer); }
      saving = false; updateSaveBtn();
    }
  }

  function sendBytes(buf, manual) {
    return new Promise((resolve, reject) => {
      const fr = new FileReader();
      fr.onerror = () => reject(new Error('read'));
      fr.onload = () => {
        const b64 = String(fr.result).split(',')[1] || '';
        const STEP = 262144; let pos = 0;
        bridge.saveBegin();
        (function next() {
          if (pos >= b64.length) { bridge.saveEnd(!!manual); resolve(); return; }
          bridge.saveChunk(b64.slice(pos, pos + STEP)); pos += STEP;
          setTimeout(next, 0);
        })();
      };
      fr.readAsDataURL(new Blob([buf]));
    });
  }

  // Called by the app after it wrote the file.
  function saveResult(ok) {
    saving = false;
    if (!ok) dirty = true;
    updateSaveBtn();
    if ((again || dirty) && auto && ok) { again = false; scheduleAuto(1500); } else again = false;
  }

  function flush() { writePos(); if (auto && dirty && !saving) { clearTimeout(autoTimer); saveNow(false); } }

  function hasMarkup() { return Object.values(state.ann).some(l => l && l.length); }

  // ---------------------------------------------------------------- wiring

  $('bFind').onclick = () => toggleSearch();
  $('qClose').onclick = () => toggleSearch(false);
  $('qNext').onclick = () => showMatch(matchIdx + 1);
  $('qPrev').onclick = () => showMatch(matchIdx - 1);
  let qt = null;
  $('q').addEventListener('input', e => { clearTimeout(qt); qt = setTimeout(() => search(e.target.value), 250); });
  $('q').addEventListener('keydown', e => { if (e.key === 'Enter') { if (matches.length) showMatch(matchIdx + 1); else search($('q').value); } });
  $('pn').addEventListener('keydown', e => { if (e.key === 'Enter') { goTo($('pn').value); $('pn').blur(); } });
  $('pn').addEventListener('focus', e => e.target.select());
  if ($('bMark')) $('bMark').onclick = toggleMark;
  $('bList').onclick = showList;
  $('bUndo').onclick = doUndo;
  $('bSave').onclick = () => saveNow(true);
  document.querySelectorAll('[data-tool]').forEach(b => b.onclick = () => setTool(b.dataset.tool));
  setTool('hand');
  layout();

  return { open, exportFlat, hasMarkup, goTo, search, setAuto, saveNow, saveResult, flush, toggleMark, showList };
})();

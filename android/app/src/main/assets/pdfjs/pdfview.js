// Quilldown PDF viewer (pdf.js in a WebView). Pages render lazily; markup (highlighter, pen, pencil)
// is stored per document in the app (not inside the PDF) and drawn on an overlay canvas.
const QDPdf = (() => {
  pdfjsLib.GlobalWorkerOptions.workerSrc = 'pdfjs/pdf.worker.min.js';
  const $ = id => document.getElementById(id);
  const scroller = $('scroller'), docEl = $('doc'), bars = $('bars');
  const bridge = window.QD || { loadState: () => '', saveState() {}, pageChanged() {}, exportPage() {}, exportDone() {}, toast() {}, markState() {}, saveBegin() {}, saveChunk() {}, saveEnd() {} };
  const DPR = Math.min(window.devicePixelRatio || 1, 2.5);
  const MAX_CANVAS_W = 3000;

  let pdf = null, key = '', pages = [], cur = 0, zoom = 1;
  let state = { bookmarks: [], ann: {} };
  let tool = 'hand', color = '#000000';
  let undo = [], saveTimer = null, zoomTimer = null;
  let docUrl = '', auto = false, dirty = false, saving = false, again = false, autoTimer = null, worker = null, jobId = 0;
  let searchToken = 0, matches = [], matchIdx = -1;
  const textCache = {};

  const PALETTE = {
    hl: ['#ffe14d', '#7be37b', '#ff9ccf', '#ffb347'],
    pen: ['#000000', '#d32f2f', '#1976d2', '#2e7d32'],
  };
  const STROKE_W = { pen: 0.004, pencil: 0.0026, hl: 0.03 };
  const ALPHA = { pen: 1, pencil: 0.7, hl: 0.4 };

  function layout() {}
  window.addEventListener('resize', () => { layout(); markAllStale(); renderVisible(); });

  function msg(t) { $('msg').textContent = t || ''; }

  // ---------------------------------------------------------------- open

  async function open(opts) {
    key = opts.key || ''; docUrl = opts.url || ''; auto = !!opts.auto; dirty = false; again = false; clearTimeout(autoTimer);
    state = { bookmarks: [], ann: {} };
    try { const s = JSON.parse(bridge.loadState(key) || '{}'); state = { bookmarks: s.bookmarks || [], ann: s.ann || {} }; } catch (e) {}
    undo = []; updateUndo();
    docEl.replaceChildren(); pages = []; cur = 0; zoom = 1; docEl.style.width = '100%';
    matches = []; matchIdx = -1; $('cnt').textContent = '';
    msg('Loading...');
    layout();
    // A "-qd" copy carries this app's markup as annotations. Take it out so it can be edited and erased like new strokes.
    let imported = {}, source = { url: opts.url, disableRange: true, disableStream: true };
    try {
      const raw = await (await fetch(opts.url)).arrayBuffer();
      if (new TextDecoder('latin1').decode(new Uint8Array(raw)).includes('(Quilldown)')) {
        const r = await runWorker({ mode: 'split', bytes: raw.slice(0) });
        if (r.bytes) { imported = r.strokes; source = { data: new Uint8Array(r.bytes) }; }
      }
    } catch (e) {}
    const task = pdfjsLib.getDocument(source);
    task.onPassword = (update, reason) => askPassword(update, reason);
    try { pdf = await task.promise; } catch (e) { msg(''); bridge.toast('Could not open this PDF'); return false; }
    msg('');
    $('pt').textContent = '/ ' + pdf.numPages;
    $('pn').value = '1';
    for (let i = 0; i < pdf.numPages; i++) {
      const p = await pdf.getPage(i + 1);
      const vp = p.getViewport({ scale: 1 });
      const div = document.createElement('div'); div.className = 'page';
      div.dataset.i = i;
      const pc = document.createElement('canvas'), ic = document.createElement('canvas'), hl = document.createElement('div');
      ic.className = 'ink'; hl.className = 'hl';
      div.append(pc, ic, hl);
      div.style.paddingTop = (vp.height / vp.width * 100) + '%';
      docEl.append(div);
      pages.push({ div, pc, ic, hl, p, vp, w: 0, task: null, rendered: false });
      io.observe(div);
      if (i === 0) layout();
    }
    if (Object.keys(imported).length) {
      state.ann = {};
      for (const k of Object.keys(imported)) {
        const pg = pages[+k]; if (!pg) continue;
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
    attachDrawing(); updateSaveBtn();
    bridge.pageChanged(1, pdf.numPages);
    updateMark();
    return true;
  }

  function askPassword(update, reason) {
    const panel = $('pwPanel'); panel.style.top = (bars.offsetHeight + 8) + 'px'; panel.classList.add('show');
    $('pw').value = ''; $('pw').focus();
    $('pwOk').onclick = () => { panel.classList.remove('show'); update($('pw').value); };
  }

  // ---------------------------------------------------------------- rendering

  const io = new IntersectionObserver(entries => {
    for (const e of entries) {
      const pg = pages[+e.target.dataset.i];
      if (!pg) continue;
      if (e.isIntersecting) renderPage(pg); else release(pg);
    }
  }, { root: scroller, rootMargin: '1500px 0px' });

  function cssWidth() { return docEl.clientWidth || scroller.clientWidth; }

  async function renderPage(pg) {
    const cw = cssWidth();
    if (pg.rendered && pg.w === cw) return;
    if (pg.task) { try { pg.task.cancel(); } catch (e) {} }
    pg.w = cw;
    const scale = Math.min(cw * DPR, MAX_CANVAS_W) / pg.vp.width;
    const vp = pg.p.getViewport({ scale });
    pg.pc.width = Math.floor(vp.width); pg.pc.height = Math.floor(vp.height);
    pg.ic.width = pg.pc.width; pg.ic.height = pg.pc.height;
    const ctx = pg.pc.getContext('2d');
    pg.task = pg.p.render({ canvasContext: ctx, viewport: vp });
    pg.rendered = true;
    try { await pg.task.promise; } catch (e) { if (e && e.name === 'RenderingCancelledException') return; }
    drawInk(pg);
  }

  function release(pg) {
    if (pg.task) { try { pg.task.cancel(); } catch (e) {} pg.task = null; }
    pg.pc.width = 1; pg.pc.height = 1; pg.ic.width = 1; pg.ic.height = 1;
    pg.rendered = false;
  }

  function markAllStale() { for (const pg of pages) pg.w = 0; }
  function renderVisible() {
    const top = scroller.scrollTop, bot = top + scroller.clientHeight;
    for (const pg of pages) {
      const t = pg.div.offsetTop, b = t + pg.div.offsetHeight;
      if (b > top - 1500 && t < bot + 1500) { pg.rendered = false; renderPage(pg); }
    }
  }

  // ---------------------------------------------------------------- scrolling, page, pinch zoom

  let raf = 0;
  scroller.addEventListener('scroll', () => {
    if (raf) return;
    raf = requestAnimationFrame(() => {
      raf = 0;
      const mid = scroller.scrollTop + scroller.clientHeight * 0.35;
      let idx = 0;
      for (let i = 0; i < pages.length; i++) { if (pages[i].div.offsetTop <= mid) idx = i; else break; }
      if (idx !== cur) { cur = idx; $('pn').value = String(cur + 1); bridge.pageChanged(cur + 1, pages.length); updateMark(); }
    });
  });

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
    if (pinch && e.touches.length < 2) { pinch = null; clearTimeout(zoomTimer); zoomTimer = setTimeout(() => { markAllStale(); renderVisible(); }, 200); }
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

  function drawInk(pg) {
    const i = pages.indexOf(pg), ctx = pg.ic.getContext('2d');
    ctx.clearRect(0, 0, pg.ic.width, pg.ic.height);
    for (const s of (state.ann[i] || [])) drawStroke(ctx, s, pg.ic.width, pg.ic.height);
  }

  function save() {
    clearTimeout(saveTimer);
    saveTimer = setTimeout(() => bridge.saveState(key, JSON.stringify(state)), 400);
  }

  let stroke = null; // { pg, i, s }
  function cancelStroke() { if (stroke) { drawInk(stroke.pg); stroke = null; } }

  function attachDrawing() {
    pages.forEach((pg, i) => {
      const c = pg.ic;
      const pt = e => { const r = c.getBoundingClientRect(); return [+((e.clientX - r.left) / r.width).toFixed(4), +((e.clientY - r.top) / r.height).toFixed(4)]; };
      c.addEventListener('pointerdown', e => {
        if (tool === 'hand' || (e.pointerType === 'touch' && pinch)) return;
        e.preventDefault(); c.setPointerCapture(e.pointerId);
        if (tool === 'erase') { stroke = { pg, i, erasing: true, removed: [] }; eraseAt(pg, i, pt(e), stroke); return; }
        stroke = { pg, i, s: { t: tool, c: color, w: STROKE_W[tool], p: [pt(e)] } };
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
    const pg = pages[i], tc = await pg.p.getTextContent();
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
    const bar = $('search'); const on = show === undefined ? bar.style.display === 'none' : show;
    bar.style.display = on ? 'flex' : 'none'; $('bFind').classList.toggle('on', on);
    layout();
    if (on) $('q').focus(); else { $('q').value = ''; searchToken++; clearHl(); matches = []; matchIdx = -1; $('cnt').textContent = ''; }
  }

  // ---------------------------------------------------------------- export with markup (flattened pages)

  async function exportFlat() {
    if (!pdf) return;
    const total = pages.length;
    for (let i = 0; i < total; i++) {
      const pg = pages[i], vp0 = pg.vp, scale = 1500 / vp0.width, vp = pg.p.getViewport({ scale });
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

  function strokesForSave() {
    const out = {};
    pages.forEach((pg, i) => {
      const list = state.ann[i];
      if (!list || !list.length) return;
      const vp = pg.vp;
      out[i] = list.map(s => {
        const p = [];
        for (const q of s.p) { const r = vp.convertToPdfPoint(q[0] * vp.width, q[1] * vp.height); p.push(r[0], r[1]); }
        return { t: s.t, c: s.c, a: ALPHA[s.t], w: s.w * vp.width, cap: s.t === 'hl' ? 0 : 1, p };
      });
    });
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
      const bytes = await (await fetch(docUrl)).arrayBuffer();
      const out = await new Promise((resolve, reject) => {
        const w = getWorker();
        w.onmessage = e => { if (e.data.id !== id) return; e.data.error ? reject(new Error(e.data.error)) : resolve(e.data.bytes); };
        w.onerror = e => reject(new Error(e.message || 'worker'));
        w.postMessage({ id, bytes, pages: strokesForSave() }, [bytes]);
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

  function flush() { if (auto && dirty && !saving) { clearTimeout(autoTimer); saveNow(false); } }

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

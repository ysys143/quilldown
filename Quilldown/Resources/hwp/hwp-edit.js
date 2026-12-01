// Quilldown HWP editor: simple edits on top of the rhwp engine. Body paragraphs only (no table cells, pictures or headers).
// The engine holds the document; this file adds what the engine leaves to the host: caret, selection, IME composition,
// undo/redo (engine snapshots), and the clipboard. Positions are {sec, para, off}; off counts Unicode characters.
const QDHwpEdit = (() => {
  const I = QDHwp.internals, sc = I.scroller;
  const J = s => JSON.parse(s);
  const slen = s => { let n = 0; for (const _ of s) n++; return n; };
  const doc = () => I.doc();

  let on = false;
  let caret = null, anchor = null, goalX = null, comp = null, pending = null;
  let undoStack = [], redoStack = [], typing = null, dirty = false, selecting = false, lastCommit = null, rev = 0, auto = false, saving = false, saveWaiter = null, autoT = 0;
  const listeners = [];
  const emit = () => listeners.forEach(f => { try { f(state()); } catch (e) {} });

  // ---------------------------------------------------------------- positions and queries
  const cmp = (a, b) => a.sec - b.sec || a.para - b.para || a.off - b.off;
  const same = (a, b) => a && b && cmp(a, b) === 0;
  const pLen = (sec, para) => doc().getParagraphLength(sec, para);
  const pCount = sec => doc().getParagraphCount(sec);
  const rectOf = p => J(doc().getCursorRect(p.sec, p.para, p.off));
  const text = (sec, para, off, n) => doc().getTextRange(sec, para, off, n);
  function sel() {
    if (!caret || !anchor || same(caret, anchor)) return null;
    return cmp(anchor, caret) < 0 ? [anchor, caret] : [caret, anchor];
  }
  function selText() {
    const s = sel(); if (!s) return '';
    const [a, b] = s, out = [];
    for (let p = a.para; p <= b.para; p++) {
      const from = p === a.para ? a.off : 0, to = p === b.para ? b.off : pLen(a.sec, p);
      out.push(to > from ? text(a.sec, p, from, to - from) : '');
    }
    return out.join('\n');
  }

  // ---------------------------------------------------------------- undo / redo with engine snapshots
  const LIMIT = 80;
  function drop(e) { try { doc().discardSnapshot(e.id); } catch (x) {} }
  function checkpoint(kind) {
    // consecutive typing at the caret is one undo step
    if (kind === 'type' && typing && typing.sec === caret.sec && typing.para === caret.para && typing.off === caret.off && Date.now() - typing.t < 2000 && !sel()) return;
    undoStack.push({ id: doc().saveSnapshot(), caret: { ...caret } });
    while (undoStack.length > LIMIT) drop(undoStack.shift());
    redoStack.forEach(drop); redoStack = [];
    typing = null;
  }
  function undo() {
    if (!undoStack.length) return;
    const e = undoStack.pop();
    redoStack.push({ id: doc().saveSnapshot(), caret: { ...caret } });
    doc().restoreSnapshot(e.id); drop(e);
    caret = e.caret; anchor = null; typing = null; comp = null;
    changed(true);
  }
  function redo() {
    if (!redoStack.length) return;
    const e = redoStack.pop();
    undoStack.push({ id: doc().saveSnapshot(), caret: { ...caret } });
    doc().restoreSnapshot(e.id); drop(e);
    caret = e.caret; anchor = null; typing = null; comp = null;
    changed(true);
  }

  // ---------------------------------------------------------------- editing operations
  function deleteSel() {
    const s = sel(); if (!s) return false;
    const [a, b] = s;
    if (a.para === b.para) doc().deleteText(a.sec, a.para, a.off, b.off - a.off);
    else doc().deleteRange(a.sec, a.para, a.off, b.para, b.off);
    caret = { ...a }; anchor = null;
    return true;
  }
  function insertRaw(str) {
    const parts = str.replace(/\r\n?/g, '\n').split('\n');
    parts.forEach((part, k) => {
      if (k > 0) { const r = J(doc().splitParagraph(caret.sec, caret.para, caret.off)); caret = { sec: caret.sec, para: r.paraIdx, off: 0 }; }
      if (part) {
        const start = caret.off, r = J(doc().insertText(caret.sec, caret.para, caret.off, part));
        caret.off = r.charOffset;
        if (pending) doc().applyCharFormat(caret.sec, caret.para, start, caret.off, JSON.stringify(pending));
      }
    });
  }
  function typeText(str, kind) {
    if (!str) return;
    checkpoint(kind || 'type');
    deleteSel(); insertRaw(str);
    typing = kind === 'paste' ? null : { sec: caret.sec, para: caret.para, off: caret.off, t: Date.now() };
    changed();
  }
  function backspace() {
    if (!sel() && caret.off === 0 && caret.para === 0) return;
    checkpoint('del');
    if (!deleteSel()) {
      if (caret.off > 0) { doc().deleteText(caret.sec, caret.para, caret.off - 1, 1); caret.off--; }
      else { const r = J(doc().mergeParagraph(caret.sec, caret.para)); caret = { sec: caret.sec, para: r.paraIdx, off: r.charOffset }; }
    }
    changed();
  }
  function del() {
    const atEnd = caret.off >= pLen(caret.sec, caret.para);
    if (!sel() && atEnd && caret.para + 1 >= pCount(caret.sec)) return;
    checkpoint('del');
    if (!deleteSel()) {
      if (!atEnd) doc().deleteText(caret.sec, caret.para, caret.off, 1);
      else doc().mergeParagraph(caret.sec, caret.para + 1);
    }
    changed();
  }
  function enter() {
    checkpoint('enter'); deleteSel();
    const r = J(doc().splitParagraph(caret.sec, caret.para, caret.off));
    caret = { sec: caret.sec, para: r.paraIdx, off: 0 };
    changed();
  }

  // ---------------------------------------------------------------- formatting
  function eachParaRange(fn) {
    const s = sel(); if (!s) return false;
    const [a, b] = s;
    for (let p = a.para; p <= b.para; p++) fn(p, p === a.para ? a.off : 0, p === b.para ? b.off : pLen(a.sec, p));
    return true;
  }
  function charProps() {
    if (!caret) return {};
    const s = sel(), p = s ? s[0] : caret;
    const len = pLen(p.sec, p.para);
    const off = Math.max(0, Math.min(p.off, len - 1));
    try { return J(doc().getCharPropertiesAt(p.sec, p.para, s ? p.off : (p.off > 0 ? p.off - 1 : off))); } catch (e) { return {}; }
  }
  function applyChar(props) {
    if (!caret) return;
    if (!sel()) { pending = { ...(pending || {}), ...props }; emit(); return; }
    checkpoint('fmt');
    const sec = sel()[0].sec, json = JSON.stringify(props);
    eachParaRange((p, s, e) => { if (e > s) doc().applyCharFormat(sec, p, s, e, json); });
    changed();
  }
  function toggle(key) { const cur = pending && key in pending ? pending[key] : charProps()[key]; applyChar({ [key]: !cur }); }
  function align(a) {
    if (!caret) return;
    checkpoint('fmt');
    const s = sel(), from = s ? s[0].para : caret.para, to = s ? s[1].para : caret.para;
    for (let p = from; p <= to; p++) doc().applyParaFormat(caret.sec, p, JSON.stringify({ alignment: a }));
    changed();
  }
  function bumpSize(delta) { const cur = (pending && pending.fontSize) || charProps().fontSize || 1000; applyChar({ fontSize: Math.max(600, Math.min(7200, cur + delta * 100)) }); }

  // ---------------------------------------------------------------- caret movement
  function setCaret(p, extend) {
    if (extend) { if (!anchor) anchor = { ...caret }; } else anchor = null;
    caret = { ...p }; typing = null; pending = null;
    paint(); scrollIntoView(); emit();
  }
  function moveH(dir, extend) {
    const s = sel();
    if (s && !extend) { setCaret(dir < 0 ? s[0] : s[1], false); goalX = null; return; }
    let { sec, para, off } = caret;
    if (dir < 0) { if (off > 0) off--; else if (para > 0) { para--; off = pLen(sec, para); } }
    else { if (off < pLen(sec, para)) off++; else if (para + 1 < pCount(sec)) { para++; off = 0; } }
    goalX = null; setCaret({ sec, para, off }, extend);
  }
  function moveV(dir, extend) {
    const r = rectOf(caret);
    if (goalX === null) goalX = r.x;
    let page = r.pageIndex, y = dir > 0 ? r.y + r.height * 1.6 : r.y - r.height * 0.6;
    const pg = I.page(page);
    if (y > pg.h - 30 || y < 30) {
      const np = page + dir;
      if (np < 0 || np >= I.pageCount()) { return setCaret(dir < 0 ? { ...caret, para: 0, off: 0 } : { ...caret, para: pCount(caret.sec) - 1, off: pLen(caret.sec, pCount(caret.sec) - 1) }, extend); }
      page = np; y = dir > 0 ? 60 : I.page(np).h - 60;
    }
    const h = J(doc().hitTest(page, goalX, y));
    if (h.parentParaIndex !== undefined) return;
    const keep = goalX; setCaret({ sec: h.sectionIndex, para: h.paragraphIndex, off: h.charOffset }, extend); goalX = keep;
  }
  function lineEdge(end, extend) {
    const li = J(doc().getLineInfo(caret.sec, caret.para, caret.off));
    const off = end ? (li.lineIndex < li.lineCount - 1 ? Math.max(li.charStart, li.charEnd - 1) : li.charEnd) : li.charStart;
    goalX = null; setCaret({ ...caret, off }, extend);
  }
  function docEdge(end, extend) {
    const para = end ? pCount(caret.sec) - 1 : 0;
    setCaret({ sec: caret.sec, para, off: end ? pLen(caret.sec, para) : 0 }, extend);
  }
  const isWord = ch => /[\p{L}\p{N}_]/u.test(ch);
  function wordRange(p) {
    const len = pLen(p.sec, p.para); if (!len) return [p.off, p.off];
    const chars = [...text(p.sec, p.para, 0, len)];
    let i = Math.min(p.off, len - 1);
    if (!isWord(chars[i] || ' ') && i > 0 && isWord(chars[i - 1])) i--;
    const kind = isWord(chars[i]) ? isWord : (c => !isWord(c) && c !== '\n');
    let a = i, b = i + 1;
    while (a > 0 && kind(chars[a - 1])) a--;
    while (b < len && kind(chars[b])) b++;
    return [a, b];
  }
  function moveWord(dir, extend) {
    const { sec, para, off } = caret, len = pLen(sec, para);
    const chars = [...(len ? text(sec, para, 0, len) : '')];
    let i = off;
    if (dir > 0) { while (i < len && !isWord(chars[i])) i++; while (i < len && isWord(chars[i])) i++; }
    else { while (i > 0 && !isWord(chars[i - 1])) i--; while (i > 0 && isWord(chars[i - 1])) i--; }
    goalX = null; setCaret({ sec, para, off: i }, extend);
  }
  function selectAll() {
    const sec = caret.sec, last = pCount(sec) - 1;
    anchor = { sec, para: 0, off: 0 }; caret = { sec, para: last, off: pLen(sec, last) };
    paint(); emit();
  }

  // ---------------------------------------------------------------- overlay: selection and caret
  const SVGNS = 'http://www.w3.org/2000/svg';
  function add(ov, tag, attrs) { const e = document.createElementNS(SVGNS, tag); for (const k in attrs) e.setAttribute(k, attrs[k]); ov.append(e); return e; }
  function paint() {
    I.pages().forEach(p => p.ov.replaceChildren());
    if (!on || !caret) return;
    const s = sel();
    if (s) {
      try {
        J(doc().getSelectionRects(s[0].sec, s[0].para, s[0].off, s[1].para, s[1].off)).forEach(r => {
          const p = I.page(r.pageIndex); if (p) add(p.ov, 'rect', { x: r.x, y: r.y, width: r.width, height: r.height, class: 'selrect' });
        });
      } catch (e) {}
    }
    try {
      const r = rectOf(caret), p = I.page(r.pageIndex);
      if (p) add(p.ov, 'rect', { x: r.x - 0.6, y: r.y, width: 1.4, height: r.height, class: 'caret' });
      placeInput(r);
    } catch (e) {}
  }
  function placeInput(r) {
    const p = I.page(r.pageIndex); if (!p) return;
    const b = p.div.getBoundingClientRect(), k = b.width / p.w;
    ta.style.left = Math.max(0, b.left + r.x * k) + 'px';
    ta.style.top = Math.max(0, b.top + r.y * k) + 'px';
    ta.style.height = Math.max(10, r.height * k) + 'px';
  }
  function scrollIntoView() {
    if (!caret) return;
    try {
      const r = rectOf(caret), p = I.page(r.pageIndex); if (!p) return;
      const k = p.div.clientWidth / p.w, y = p.div.offsetTop + r.y * k;
      const vh = (window.visualViewport ? window.visualViewport.height : sc.clientHeight);
      const top = sc.scrollTop + 70, bottom = sc.scrollTop + vh - 140;
      if (y < top) sc.scrollTop = y - 90; else if (y + r.height * k > bottom) sc.scrollTop = y - vh + 220;
    } catch (e) {}
  }

  // ---------------------------------------------------------------- after any change
  function changed(isUndo) {
    dirty = true; rev++; pending = isUndo ? null : pending;
    scheduleAuto();
    let page = 0; try { page = rectOf(caret).pageIndex; } catch (e) {}
    I.resync(page);
    paint(); scrollIntoView();
    tellDirty();
    emit();
  }
  function tellDirty() { try { if (window.QD && window.QD.edited) window.QD.edited(dirty); } catch (e) {} }

  // ---------------------------------------------------------------- save: always a "-qd" copy, never the original
  const text2 = d => { const out = []; for (let s = 0; s < d.getSectionCount(); s++) for (let p = 0; p < d.getParagraphCount(s); p++) { const n = d.getParagraphLength(s, p); out.push(n ? d.getTextRange(s, p, 0, n) : ''); } return out.join('\n'); };
  const b64 = u8 => { let s = ''; for (let i = 0; i < u8.length; i += 8192) s += String.fromCharCode.apply(null, u8.subarray(i, i + 8192)); return btoa(s); };
  function scheduleAuto() {
    clearTimeout(autoT);
    if (auto) autoT = setTimeout(() => save(false), 4000);
  }
  function setAuto(v) { auto = !!v; if (auto && dirty) scheduleAuto(); else clearTimeout(autoT); }
  // Writes the document to the copy. The bytes are re-opened by the engine first and must match the document text and page
  // count; if they do not, nothing is written.
  async function save(manual) {
    clearTimeout(autoT);
    if (!doc()) return false;
    if (!dirty) { if (manual) I.native.toast('No changes to save'); return true; } // nothing to write is fine
    if (saving) { autoT = setTimeout(() => save(manual), 1000); return false; }
    if (comp) { autoT = setTimeout(() => save(manual), 700); return false; } // let the composing syllable finish
    saving = true;
    const revAt = rev, fmt = I.format();
    try {
      let bytes, lost = 0;
      if (fmt === 'hwpx') bytes = doc().exportHwpx();
      else {
        const r = doc().exportHwpWithReport();
        try { lost = JSON.parse(r.contentLoss()).count || 0; } catch (e) {}
        bytes = r.takeBytes(); try { r.free(); } catch (e) {}
      }
      const back = new (I.rhwp().HwpDocument)(bytes);
      const ok = back.pageCount() === doc().pageCount() && text2(back) === text2(doc());
      try { back.free(); } catch (e) {}
      if (!ok) { I.native.toast('Could not save: the file did not match the document. Nothing was written.'); return false; }
      const Q = window.QD;
      if (!Q || !Q.saveBegin) { I.native.toast('Saving is not available here'); return false; }
      const res = await new Promise(resolve => {
        saveWaiter = resolve;
        Q.saveBegin(fmt);
        const CH = 196608; // multiple of 3, so every chunk is valid base64 on its own
        for (let i = 0; i < bytes.length; i += CH) Q.saveChunk(b64(bytes.subarray(i, i + CH)));
        Q.saveEnd(!!manual);
      });
      if (res && res.ok) {
        if (rev === revAt) { dirty = false; tellDirty(); } else scheduleAuto();
        if (lost > 0) I.native.toast(`Saved. ${lost} item${lost > 1 ? 's' : ''} could not be kept in the copy.`);
        emit();
      }
      return !!(res && res.ok);
    } catch (e) {
      I.native.toast('Could not save: ' + String((e && e.message) || e).slice(0, 80));
      return false;
    } finally { saving = false; }
  }
  // called by the app once the copy is written (or failed)
  function saveResult(ok, where) { const w = saveWaiter; saveWaiter = null; if (w) w({ ok: !!ok, where }); }
  // the app is leaving: write a pending change now
  function flush() { if (dirty && auto) return save(false); return Promise.resolve(true); }
  function paraAlign() {
    if (!on || !caret) return 'justify';
    const s = sel();
    try { return J(doc().getParaPropertiesAt(caret.sec, s ? s[0].para : caret.para)).alignment || 'justify'; } catch (x) { return 'justify'; }
  }
  function state() {
    const cp = on && caret ? charProps() : {}, bold = pending && 'bold' in pending ? pending.bold : cp.bold;
    return {
      align: paraAlign(),
      on, dirty, canUndo: undoStack.length > 0, canRedo: redoStack.length > 0, hasSelection: !!sel(),
      bold: !!bold, italic: !!(pending && 'italic' in pending ? pending.italic : cp.italic),
      underline: !!(pending && 'underline' in pending ? pending.underline : cp.underline),
      fontSize: (pending && pending.fontSize) || cp.fontSize || 1000, textColor: (pending && pending.textColor) || cp.textColor || '#000000',
    };
  }

  // ---------------------------------------------------------------- hidden input: keyboard, IME, clipboard
  const ta = document.createElement('textarea');
  ta.id = 'hwpInput'; ta.setAttribute('autocapitalize', 'off'); ta.setAttribute('autocomplete', 'off'); ta.setAttribute('autocorrect', 'off');
  ta.setAttribute('spellcheck', 'false'); ta.setAttribute('aria-label', 'Document text');
  document.body.append(ta);

  ta.addEventListener('keydown', e => {
    if (!on) return;
    if (comp || e.isComposing || e.keyCode === 229) return;
    const mod = e.metaKey || e.ctrlKey, k = e.key;
    if (mod && !e.altKey) {
      const lk = k.toLowerCase();
      if (lk === 'z') { e.preventDefault(); e.shiftKey ? redo() : undo(); return; }
      if (lk === 'y') { e.preventDefault(); redo(); return; }
      if (lk === 's') { e.preventDefault(); save(true); return; }
      if (lk === 'a') { e.preventDefault(); selectAll(); return; }
      if (lk === 'b' || lk === 'i' || lk === 'u') { e.preventDefault(); toggle({ b: 'bold', i: 'italic', u: 'underline' }[lk]); return; }
      if (e.metaKey && k === 'ArrowLeft') { e.preventDefault(); lineEdge(false, e.shiftKey); return; }
      if (e.metaKey && k === 'ArrowRight') { e.preventDefault(); lineEdge(true, e.shiftKey); return; }
      if (e.metaKey && k === 'ArrowUp') { e.preventDefault(); docEdge(false, e.shiftKey); return; }
      if (e.metaKey && k === 'ArrowDown') { e.preventDefault(); docEdge(true, e.shiftKey); return; }
      return; // c, x, v: clipboard events
    }
    const word = e.altKey || e.ctrlKey;
    switch (k) {
      case 'ArrowLeft': e.preventDefault(); word ? moveWord(-1, e.shiftKey) : moveH(-1, e.shiftKey); break;
      case 'ArrowRight': e.preventDefault(); word ? moveWord(1, e.shiftKey) : moveH(1, e.shiftKey); break;
      case 'ArrowUp': e.preventDefault(); moveV(-1, e.shiftKey); break;
      case 'ArrowDown': e.preventDefault(); moveV(1, e.shiftKey); break;
      case 'Home': e.preventDefault(); e.ctrlKey ? docEdge(false, e.shiftKey) : lineEdge(false, e.shiftKey); break;
      case 'End': e.preventDefault(); e.ctrlKey ? docEdge(true, e.shiftKey) : lineEdge(true, e.shiftKey); break;
      case 'Escape': if (sel()) { anchor = null; paint(); emit(); } break;
    }
  });

  // Typing, deleting and Enter come through beforeinput on every platform, including soft keyboards that report keyCode 229.
  ta.addEventListener('beforeinput', e => {
    if (!on) return;
    if (comp || e.isComposing) return; // the browser edits the textarea; compositionupdate/input below mirror it
    const t = e.inputType;
    if (t === 'insertText') { e.preventDefault(); if (!isEcho(e.data)) typeText(e.data || ''); }
    else if (t === 'insertLineBreak' || t === 'insertParagraph') { e.preventDefault(); enter(); }
    else if (t === 'deleteContentBackward') { e.preventDefault(); backspace(); }
    else if (t === 'deleteContentForward') { e.preventDefault(); del(); }
    else if (t === 'deleteWordBackward') { e.preventDefault(); if (!sel()) { const c = { ...caret }; moveWord(-1, false); anchor = c; } backspace(); }
    else if (t === 'deleteWordForward') { e.preventDefault(); if (!sel()) { const c = { ...caret }; moveWord(1, false); anchor = c; } del(); }
    else if (t === 'deleteSoftLineBackward' || t === 'deleteHardLineBackward') { e.preventDefault(); if (!sel()) { const c = { ...caret }; lineEdge(false, false); anchor = c; } backspace(); }
    else if (t === 'insertFromPaste' || t === 'insertFromDrop' || t === 'insertReplacementText') { e.preventDefault(); }
  });

  // IME composition (Korean etc.): the composing text is shown in the document as it grows and replaced on every update.
  // Some IMEs deliver the committed text a second time as a plain insertText right after compositionend. Typing the
  // same text again within a few milliseconds of a commit is that echo, not a new key press.
  function isEcho(data) {
    const echo = lastCommit && data && data === lastCommit.text && Date.now() - lastCommit.t < 80;
    lastCommit = null;
    return !!echo;
  }
  function syncComposition(value) {
    if (!comp) return;
    const { sec, para, start } = comp;
    if (comp.len) doc().deleteText(sec, para, start, comp.len);
    comp.len = 0;
    let off = start;
    if (value) {
      const r = J(doc().insertText(sec, para, start, value));
      comp.len = slen(value); off = r.charOffset;
    }
    caret = { sec, para, off }; anchor = null;
    typing = { sec, para, off, t: Date.now() };
    changed();
  }
  ta.addEventListener('compositionstart', () => {
    if (!on || !caret) return;
    checkpoint('comp'); deleteSel();
    comp = { sec: caret.sec, para: caret.para, start: caret.off, len: 0 };
  });
  ta.addEventListener('input', e => {
    if (!on) return;
    if (comp) { syncComposition(ta.value); return; }
    // Some soft keyboards deliver composition as plain input events without compositionstart
    if (e.inputType === 'insertCompositionText' && ta.value) { checkpoint('comp'); deleteSel(); comp = { sec: caret.sec, para: caret.para, start: caret.off, len: 0 }; syncComposition(ta.value); return; }
    if (ta.value) { const v = ta.value; ta.value = ''; if (!isEcho(v)) typeText(v); }
  });
  ta.addEventListener('compositionend', e => {
    if (!comp) return;
    const final = e.data !== undefined && e.data !== null ? e.data : ta.value;
    syncComposition(final);
    comp = null; ta.value = '';
    lastCommit = final ? { text: final, t: Date.now() } : null;
  });

  ta.addEventListener('copy', e => { const t = selText(); if (!on || !t) return; e.preventDefault(); e.clipboardData.setData('text/plain', t); });
  ta.addEventListener('cut', e => {
    const t = selText(); if (!on || !t) return;
    e.preventDefault(); e.clipboardData.setData('text/plain', t);
    checkpoint('cut'); deleteSel(); changed();
  });
  ta.addEventListener('paste', e => {
    if (!on) return; e.preventDefault();
    const t = e.clipboardData && e.clipboardData.getData('text/plain'); if (t) typeText(t, 'paste');
  });

  // ---------------------------------------------------------------- pointer: place the caret, select by dragging, long press for a word
  function posAt(ev) {
    const pageEl = ev.target.closest && ev.target.closest('.page'); if (!pageEl) return null;
    const i = +pageEl.dataset.i, p = I.page(i), b = pageEl.getBoundingClientRect(), k = p.w / b.width;
    const h = J(doc().hitTest(i, (ev.clientX - b.left) * k, (ev.clientY - b.top) * k));
    if (h.parentParaIndex !== undefined) return { cell: true };
    return { sec: h.sectionIndex, para: h.paragraphIndex, off: h.charOffset };
  }
  let down = null, lpT = 0, warned = false;
  function warnCell() { if (!warned) { warned = true; I.native.toast('Editing inside tables is not supported yet'); } }
  sc.addEventListener('pointerdown', e => {
    if (!on || e.target.closest('#pill, #editbar')) return;
    if (e.pointerType === 'touch' && !e.isPrimary) return;
    const p = posAt(e); if (!p) return;
    if (p.cell) { warnCell(); return; }
    down = { x: e.clientX, y: e.clientY, t: Date.now(), type: e.pointerType, moved: false, p, shift: e.shiftKey };
    if (e.pointerType !== 'touch') { e.preventDefault(); setCaret(p, e.shiftKey); selecting = true; ta.focus({ preventScroll: true }); }
    else lpT = setTimeout(() => { // long press selects the word, then dragging extends it
      if (!down || down.moved) return;
      const [a, b] = wordRange(down.p);
      anchor = { ...down.p, off: a }; caret = { ...down.p, off: b }; selecting = true; down.long = true;
      paint(); emit(); ta.focus({ preventScroll: true });
    }, 450);
  });
  sc.addEventListener('pointermove', e => {
    if (!down) return;
    if (Math.hypot(e.clientX - down.x, e.clientY - down.y) > 8) { down.moved = true; if (!selecting) clearTimeout(lpT); }
    if (!selecting) return;
    const p = posAt(e); if (!p || p.cell) return;
    if (!anchor) anchor = { ...caret };
    caret = { ...p }; goalX = null; paint(); emit();
  });
  const end = e => {
    clearTimeout(lpT);
    if (down && down.type === 'touch' && !down.moved && !down.long && Date.now() - down.t < 450) { setCaret(down.p, down.shift); ta.focus({ preventScroll: true }); }
    down = null; selecting = false;
  };
  sc.addEventListener('pointerup', end); sc.addEventListener('pointercancel', end);
  // A touch tap is followed by compatibility mouse events that move focus to the page body. Focus the input after them,
  // otherwise the soft keyboard never appears.
  sc.addEventListener('click', e => { if (on && caret && !e.target.closest('#pill, #editbar')) ta.focus({ preventScroll: true }); });
  sc.addEventListener('touchmove', e => { if (selecting && e.cancelable) e.preventDefault(); }, { passive: false });
  sc.addEventListener('dblclick', e => {
    if (!on) return; const p = posAt(e); if (!p || p.cell) return;
    const [a, b] = wordRange(p); anchor = { ...p, off: a }; caret = { ...p, off: b }; paint(); emit();
  });
  document.addEventListener('selectionchange', () => { if (on && document.activeElement !== ta) { const s = getSelection(); if (s && !s.isCollapsed) s.removeAllRanges(); } });
  sc.addEventListener('scroll', () => { if (on && caret) { try { placeInput(rectOf(caret)); } catch (e) {} } }, { passive: true });
  window.addEventListener('resize', () => { if (on) paint(); });

  // ---------------------------------------------------------------- mode
  function setEdit(v) {
    if (v === on) return on;
    if (v) {
      const first = I.pageCount() ? 0 : -1;
      if (first < 0) return false;
      // start at the top of the page being read
      const cur = QDHwp.current(), pg = I.page(cur), b = pg.div.getBoundingClientRect(), k = pg.w / b.width;
      let h = null;
      try { h = J(doc().hitTest(cur, pg.w / 2, Math.min(pg.h - 40, Math.max(80, (80 - b.top) * k)))); } catch (e) {}
      caret = h && h.parentParaIndex === undefined ? { sec: h.sectionIndex, para: h.paragraphIndex, off: h.charOffset } : { sec: 0, para: 0, off: 0 };
      anchor = null; on = true; document.body.classList.add('editing');
      paint(); ta.focus({ preventScroll: true });
    } else {
      on = false; comp = null; anchor = null; document.body.classList.remove('editing');
      I.pages().forEach(p => p.ov.replaceChildren()); ta.blur();
    }
    emit(); return on;
  }
  // a new document: forget everything about the old one
  function reset() { undoStack.forEach(drop); undoStack = []; redoStack = []; caret = anchor = comp = pending = typing = null; dirty = false; rev = 0; clearTimeout(autoT); tellDirty(); auto = I.native.pref('auto', '0') === '1'; if (on) setEdit(false); emit(); }

  return {
    setEdit, reset, undo, redo, save, saveResult, setAuto, flush, isDirty: () => dirty, toggle, align, bumpSize, applyChar, state, onChange: f => listeners.push(f),
    // for tests
    _caret: () => caret && { ...caret }, _setCaret: (p, ext) => setCaret(p, ext), _selText: selText, _sel: sel, _typeText: typeText,
    _backspace: backspace, _del: del, _enter: enter, _moveH: moveH, _moveV: moveV, _selectAll: selectAll, _isOn: () => on,
    _comp: { start: () => { checkpoint('comp'); deleteSel(); comp = { sec: caret.sec, para: caret.para, start: caret.off, len: 0 }; }, update: v => syncComposition(v), end: v => { syncComposition(v); comp = null; } },
    _text: () => { const out = []; const sec = caret.sec; for (let p = 0; p < pCount(sec); p++) { const n = pLen(sec, p); out.push(n ? text(sec, p, 0, n) : ''); } return out; },
  };
})();

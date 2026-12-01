// Quilldown slide viewer: reads .pptx (a zip of XML) and draws each slide as positioned HTML. Shared by macOS and
// Android. Fidelity is approximate: text, shapes, pictures, tables and slide notes are drawn; charts, SmartArt,
// animations and embedded media are not.
const QDSlides = (() => {
  const $ = id => document.getElementById(id);
  const bridge = window.QD || (window.webkit && window.webkit.messageHandlers && window.webkit.messageHandlers.qd
    ? { post: (type, v) => window.webkit.messageHandlers.qd.postMessage({ type, v }) } : null);
  const native = {
    pref: (k, d) => { try { const v = window.QD && window.QD.getPref ? window.QD.getPref(k) : localStorage.getItem('qd.' + k); return v === null || v === undefined || v === '' ? d : v; } catch (e) { return d; } },
    setPref: (k, v) => { try { if (window.QD && window.QD.setPref) window.QD.setPref(k, String(v)); else if (bridge && bridge.post) bridge.post('pref', { k, v: String(v) }); else localStorage.setItem('qd.' + k, String(v)); } catch (e) {} },
    page: (i, n) => { try { if (window.QD && window.QD.pageChanged) window.QD.pageChanged(i, n); else if (bridge && bridge.post) bridge.post('page', { i, n }); } catch (e) {} },
    rotate: () => { if (window.QD && window.QD.rotate) window.QD.rotate(); },
    fullscreen: on => { try { if (window.QD && window.QD.fullscreen) window.QD.fullscreen(on); else if (bridge && bridge.post) bridge.post('fullscreen', on); } catch (e) {} },
    toast: t => { try { if (window.QD && window.QD.toast) window.QD.toast(t); } catch (e) {} },
  };

  const EMU_PT = 12700;
  let zip = null, slides = [], size = { w: 960, h: 540 }, cur = 0, theme = {}, clrMap = {};
  let masterStyles = {}, urls = [];
  const cache = {};

  // ---------------------------------------------------------------- xml helpers
  const parse = s => new DOMParser().parseFromString(s, 'application/xml');
  const kids = (el, name) => el ? Array.from(el.childNodes).filter(n => n.nodeType === 1 && (!name || n.localName === name)) : [];
  const kid = (el, name) => kids(el, name)[0] || null;
  const path = (el, ...names) => { let e = el; for (const n of names) { e = kid(e, n); if (!e) return null; } return e; };
  const attr = (el, a, d) => (el && el.hasAttribute(a)) ? el.getAttribute(a) : d;
  const num = (el, a, d) => { const v = attr(el, a, null); return v === null ? d : +v; };
  async function xml(p) {
    if (cache[p]) return cache[p];
    const f = zip.file(p); if (!f) return null;
    return (cache[p] = parse(await f.async('string')));
  }
  function relsPath(p) { const i = p.lastIndexOf('/'); return p.slice(0, i + 1) + '_rels/' + p.slice(i + 1) + '.rels'; }
  function resolve(base, target) {
    if (target.startsWith('/')) return target.slice(1);
    const parts = base.slice(0, base.lastIndexOf('/') + 1).split('/').filter(Boolean);
    for (const seg of target.split('/')) { if (seg === '..') parts.pop(); else if (seg !== '.') parts.push(seg); }
    return parts.join('/');
  }
  async function rels(p) {
    const d = await xml(relsPath(p)); const out = {};
    if (d) for (const r of kids(d.documentElement, 'Relationship')) out[r.getAttribute('Id')] = { type: r.getAttribute('Type'), target: resolve(p, r.getAttribute('Target')), mode: r.getAttribute('TargetMode') };
    return out;
  }

  // ---------------------------------------------------------------- colors
  function loadTheme(d) {
    theme = {};
    const cs = d && d.getElementsByTagNameNS('*', 'clrScheme')[0];
    for (const c of kids(cs)) {
      const v = kid(c); if (!v) continue;
      theme[c.localName] = v.localName === 'sysClr' ? '#' + attr(v, 'lastClr', '000000') : '#' + attr(v, 'val', '000000');
    }
  }
  function adjust(hex, mods) {
    let r = parseInt(hex.slice(1, 3), 16), g = parseInt(hex.slice(3, 5), 16), b = parseInt(hex.slice(5, 7), 16);
    for (const m of mods) {
      const v = num(m, 'val', 0) / 100000;
      if (m.localName === 'lumMod' || m.localName === 'lumOff' || m.localName === 'tint' || m.localName === 'shade') {
        let [h, s, l] = rgb2hsl(r, g, b);
        if (m.localName === 'lumMod') l *= v; else if (m.localName === 'lumOff') l += v;
        else if (m.localName === 'tint') l = l + (1 - l) * (1 - v); else l *= v;
        [r, g, b] = hsl2rgb(h, s, Math.min(1, Math.max(0, l)));
      }
    }
    return '#' + [r, g, b].map(x => Math.round(x).toString(16).padStart(2, '0')).join('');
  }
  function rgb2hsl(r, g, b) {
    r /= 255; g /= 255; b /= 255; const mx = Math.max(r, g, b), mn = Math.min(r, g, b); let h = 0, s = 0; const l = (mx + mn) / 2;
    if (mx !== mn) { const d = mx - mn; s = l > .5 ? d / (2 - mx - mn) : d / (mx + mn); h = mx === r ? (g - b) / d + (g < b ? 6 : 0) : mx === g ? (b - r) / d + 2 : (r - g) / d + 4; h /= 6; }
    return [h, s, l];
  }
  function hsl2rgb(h, s, l) {
    if (s === 0) return [l * 255, l * 255, l * 255];
    const f = (p, q, t) => { if (t < 0) t += 1; if (t > 1) t -= 1; return t < 1 / 6 ? p + (q - p) * 6 * t : t < .5 ? q : t < 2 / 3 ? p + (q - p) * (2 / 3 - t) * 6 : p; };
    const q = l < .5 ? l * (1 + s) : l + s - l * s, p = 2 * l - q;
    return [f(p, q, h + 1 / 3) * 255, f(p, q, h) * 255, f(p, q, h - 1 / 3) * 255];
  }
  function color(el) {
    if (!el) return null;
    const c = kid(el, 'srgbClr') || kid(el, 'schemeClr') || kid(el, 'sysClr') || kid(el, 'prstClr');
    if (!c) return null;
    let hex;
    if (c.localName === 'srgbClr') hex = '#' + c.getAttribute('val');
    else if (c.localName === 'sysClr') hex = '#' + attr(c, 'lastClr', '000000');
    else if (c.localName === 'prstClr') hex = ({ black: '#000000', white: '#ffffff', red: '#ff0000', blue: '#0000ff', green: '#008000', yellow: '#ffff00' })[c.getAttribute('val')] || '#000000';
    else { let n = c.getAttribute('val'); n = clrMap[n] || n; hex = theme[n] || ({ tx1: theme.dk1, bg1: theme.lt1, tx2: theme.dk2, bg2: theme.lt2 })[n] || '#000000'; }
    return adjust(hex, kids(c));
  }
  function fillOf(spPr) {
    if (!spPr) return null;
    if (kid(spPr, 'noFill')) return 'transparent';
    const s = kid(spPr, 'solidFill'); if (s) return color(s);
    const g = kid(spPr, 'gradFill');
    if (g) { const stops = kids(path(g, 'gsLst'), 'gs').map(x => color(x)); if (stops.length > 1) return `linear-gradient(${attr(path(g, 'lin'), 'ang', 5400000) / 60000 + 90}deg, ${stops.join(',')})`; return stops[0] || null; }
    return null;
  }

  // ---------------------------------------------------------------- geometry
  function xfrmOf(spPr, tag) {
    const x = spPr && (kid(spPr, 'xfrm') || kid(spPr, 'xfrm'));
    if (!x) return null;
    const off = kid(x, 'off'), ext = kid(x, 'ext');
    if (!off || !ext) return null;
    return { x: num(off, 'x', 0), y: num(off, 'y', 0), w: num(ext, 'cx', 0), h: num(ext, 'cy', 0), rot: num(x, 'rot', 0) / 60000, fh: attr(x, 'flipH', '0') === '1', fv: attr(x, 'flipV', '0') === '1' };
  }

  // placeholder lookup through layout, then master
  function findPlaceholder(tree, ph) {
    if (!tree || !ph) return null;
    const type = attr(ph, 'type', null), idx = attr(ph, 'idx', null);
    for (const sp of tree.getElementsByTagNameNS('*', 'sp')) {
      const p = path(sp, 'nvSpPr', 'nvPr', 'ph'); if (!p) continue;
      const t2 = attr(p, 'type', null), i2 = attr(p, 'idx', null);
      if ((idx !== null && i2 === idx) || (idx === null && type && t2 === type) || (type && t2 === type && type !== 'body')) return sp;
    }
    return null;
  }

  // ---------------------------------------------------------------- text
  function defaultSize(type, lvl) {
    const t = masterStyles[type === 'title' || type === 'ctrTitle' ? 'title' : (type === 'body' || type === 'subTitle' || type === undefined || type === null) ? 'body' : 'other'];
    const l = t && t[lvl] ? t[lvl] : null;
    if (l && l.sz) return l.sz / 100;
    if (type === 'title' || type === 'ctrTitle') return 40;
    if (type === 'subTitle') return 24;
    if (type === 'body') return [28, 24, 20, 18, 18][Math.min(lvl, 4)];
    return 18;
  }
  function renderText(txBody, ctx) {
    const box = document.createElement('div');
    box.className = 'tx';
    const bp = kid(txBody, 'bodyPr');
    const fs = num(path(bp, 'normAutofit'), 'fontScale', 100000) / 100000;
    const pad = n => (num(bp, n, null) === null ? null : num(bp, n, 0) / EMU_PT);
    box.style.padding = `${pad('tIns') ?? 3.6}pt ${pad('rIns') ?? 7.2}pt ${pad('bIns') ?? 3.6}pt ${pad('lIns') ?? 7.2}pt`;
    const anchor = attr(bp, 'anchor', ctx.type === 'ctrTitle' || ctx.type === 'title' ? 'ctr' : 't');
    box.style.justifyContent = anchor === 'ctr' ? 'center' : anchor === 'b' ? 'flex-end' : 'flex-start';
    if (attr(bp, 'wrap', 'square') === 'none') box.style.whiteSpace = 'nowrap';
    let any = false;
    for (const p of kids(txBody, 'p')) {
      const pPr = kid(p, 'pPr'), lvl = num(pPr, 'lvl', 0);
      const para = document.createElement('div'); para.className = 'pp';
      const algn = attr(pPr, 'algn', ctx.type === 'ctrTitle' || ctx.type === 'subTitle' ? 'ctr' : 'l');
      para.style.textAlign = { l: 'left', ctr: 'center', r: 'right', just: 'justify' }[algn] || 'left';
      const marL = num(pPr, 'marL', null), indent = num(pPr, 'indent', null);
      const hasBullet = pPr && (kid(pPr, 'buChar') || kid(pPr, 'buAutoNum'));
      const noBullet = pPr && kid(pPr, 'buNone');
      const bodyLike = (ctx.type === 'body' || ctx.type === null || ctx.type === undefined) && ctx.isPh;
      const bullet = !noBullet && (hasBullet || (bodyLike && ctx.isPh));
      let left = marL !== null ? marL / EMU_PT : (bullet ? 18 + lvl * 18 : lvl * 18);
      let ind = indent !== null ? indent / EMU_PT : (bullet ? -18 : 0);
      para.style.paddingLeft = Math.max(0, left) + 'pt';
      if (bullet) para.style.textIndent = ind + 'pt';
      const ls = path(pPr, 'lnSpc', 'spcPct'); para.style.lineHeight = ls ? (num(ls, 'val', 100000) / 100000 * 1.2) : 1.2;
      const sb = path(pPr, 'spcBef', 'spcPts'); if (sb) para.style.marginTop = (num(sb, 'val', 0) / 100) + 'pt'; else para.style.marginTop = (bullet ? 6 : 0) + 'pt';
      let text = '';
      if (bullet) {
        const bc = kid(pPr, 'buChar');
        const mark = document.createElement('span'); mark.textContent = (bc ? attr(bc, 'char', '•') : '•') + ' ';
        const firstSz = num(path(kids(p).find(r => r.localName === 'r') || p, 'rPr'), 'sz', null);
        mark.style.fontSize = ((firstSz ? firstSz / 100 : defaultSize(ctx.type, lvl)) * fs) + 'pt';
        if (kid(pPr, 'buAutoNum')) mark.textContent = '• ';
        para.append(mark);
      }
      const endSz = num(path(p, 'endParaRPr'), 'sz', null);
      for (const r of kids(p)) {
        if (r.localName === 'br') { para.append(document.createElement('br')); continue; }
        if (r.localName !== 'r' && r.localName !== 'fld') continue;
        const rPr = kid(r, 'rPr'), t = kid(r, 't');
        const span = document.createElement('span'); span.textContent = t ? t.textContent : '';
        text += span.textContent;
        const sz = num(rPr, 'sz', null);
        span.style.fontSize = ((sz ? sz / 100 : defaultSize(ctx.type, lvl)) * fs) + 'pt';
        if (attr(rPr, 'b', '0') === '1') span.style.fontWeight = '700';
        if (attr(rPr, 'i', '0') === '1') span.style.fontStyle = 'italic';
        if (attr(rPr, 'u', 'none') !== 'none') span.style.textDecoration = 'underline';
        const c = fillOf(rPr) || ctx.textColor; if (c) span.style.color = c;
        const lat = kid(rPr, 'latin'); if (lat && attr(lat, 'typeface', '') && !attr(lat, 'typeface', '').startsWith('+')) span.style.fontFamily = `"${lat.getAttribute('typeface')}", sans-serif`;
        para.append(span);
      }
      if (!text && !kid(p, 'br')) { para.style.minHeight = ((endSz ? endSz / 100 : defaultSize(ctx.type, lvl)) * fs * 1.2) + 'pt'; if (!bullet) para.style.marginTop = '0'; para.firstChild && para.firstChild.remove && bullet && para.firstChild.remove(); }
      else any = true;
      box.append(para);
    }
    return any ? box : null;
  }

  // ---------------------------------------------------------------- shapes
  async function image(rid, relMap) {
    const r = relMap[rid]; if (!r) return null;
    const f = zip.file(r.target); if (!f) return null;
    const ext = r.target.split('.').pop().toLowerCase();
    if (!['png', 'jpg', 'jpeg', 'gif', 'svg', 'webp', 'bmp'].includes(ext)) return null;
    const blob = new Blob([await f.async('uint8array')], { type: ext === 'svg' ? 'image/svg+xml' : 'image/' + (ext === 'jpg' ? 'jpeg' : ext) });
    const u = URL.createObjectURL(blob); urls.push(u); return u;
  }

  function place(el, x, tf) {
    // tf maps slide/group coordinates (EMU) into the parent box
    const X = tf.ox + (x.x - tf.cx) * tf.sx, Y = tf.oy + (x.y - tf.cy) * tf.sy, W = x.w * tf.sx, H = x.h * tf.sy;
    el.style.left = X / EMU_PT + 'pt'; el.style.top = Y / EMU_PT + 'pt'; el.style.width = W / EMU_PT + 'pt'; el.style.height = H / EMU_PT + 'pt';
    const tr = [];
    if (x.rot) tr.push(`rotate(${x.rot}deg)`);
    if (x.fh) tr.push('scaleX(-1)'); if (x.fv) tr.push('scaleY(-1)');
    if (tr.length) el.style.transform = tr.join(' ');
  }

  async function renderTree(tree, parent, ctx, tf) {
    for (const n of kids(tree)) {
      const name = n.localName;
      if (name === 'sp' || name === 'cxnSp') await renderSp(n, parent, ctx, tf, name === 'cxnSp');
      else if (name === 'pic') await renderPic(n, parent, ctx, tf);
      else if (name === 'graphicFrame') await renderFrame(n, parent, ctx, tf);
      else if (name === 'grpSp') {
        const gx = path(n, 'grpSpPr', 'xfrm'); if (!gx) continue;
        const off = kid(gx, 'off'), ext = kid(gx, 'ext'), cho = kid(gx, 'chOff'), che = kid(gx, 'chExt');
        const box = { x: num(off, 'x', 0), y: num(off, 'y', 0), w: num(ext, 'cx', 0), h: num(ext, 'cy', 0), rot: num(gx, 'rot', 0) / 60000, fh: false, fv: false };
        const g = document.createElement('div'); g.className = 'grp'; place(g, box, tf); parent.append(g);
        const sx = num(che, 'cx', 1) ? box.w / num(che, 'cx', 1) : 1, sy = num(che, 'cy', 1) ? box.h / num(che, 'cy', 1) : 1;
        await renderTree(n, g, ctx, { ox: 0, oy: 0, cx: num(cho, 'x', 0), cy: num(cho, 'y', 0), sx, sy });
      }
    }
  }

  async function renderSp(sp, parent, ctx, tf, isLine) {
    const nv = path(sp, 'nvSpPr') || path(sp, 'nvCxnSpPr');
    const ph = path(nv, 'nvPr', 'ph');
    const spPr = kid(sp, 'spPr');
    let x = xfrmOf(spPr);
    let inherited = null;
    if (ph) {
      inherited = findPlaceholder(ctx.layout, ph) || findPlaceholder(ctx.master, ph);
      if (!x && inherited) x = xfrmOf(kid(inherited, 'spPr')) || (() => { const m = findPlaceholder(ctx.master, ph); return m ? xfrmOf(kid(m, 'spPr')) : null; })();
    }
    if (!x) return;
    const el = document.createElement('div'); el.className = 'sh'; place(el, x, tf);
    const geom = attr(path(spPr, 'prstGeom'), 'prst', 'rect');
    let f = fillOf(spPr); if (f === null && inherited) f = fillOf(kid(inherited, 'spPr'));
    if (!f && sp.getElementsByTagNameNS('*', 'style').length) { const fr = path(kid(sp, 'style'), 'fillRef'); if (fr && kid(fr)) f = color(fr); }
    if (f) el.style.background = f;
    const ln = kid(spPr, 'ln');
    if (ln && !kid(ln, 'noFill')) {
      const lc = fillOf(ln) || color(path(kid(sp, 'style'), 'lnRef')) || '#000';
      const lw = Math.max(0.75, num(ln, 'w', 12700) / EMU_PT);
      if (isLine || geom === 'line' || geom === 'straightConnector1') { el.style.borderTop = `${lw}pt solid ${lc}`; el.style.height = '0'; }
      else el.style.border = `${lw}pt solid ${lc}`;
    }
    if (geom === 'ellipse') el.style.borderRadius = '50%';
    else if (geom === 'roundRect') el.style.borderRadius = Math.min(x.w, x.h) * 0.16667 * (tf.sx || 1) / EMU_PT + 'pt';
    const tb = kid(sp, 'txBody');
    if (tb) {
      const type = ph ? attr(ph, 'type', 'body') : null;
      const tc = ctx.defaultText;
      const t = renderText(tb, { type, isPh: !!ph, textColor: tc });
      if (t) el.append(t);
    }
    parent.append(el);
  }

  async function renderPic(pic, parent, ctx, tf) {
    const spPr = kid(pic, 'spPr'); const x = xfrmOf(spPr); if (!x) return;
    const blip = path(pic, 'blipFill', 'blip'); const rid = blip && (blip.getAttributeNS('http://schemas.openxmlformats.org/officeDocument/2006/relationships', 'embed') || blip.getAttribute('r:embed'));
    const el = document.createElement('div'); el.className = 'sh'; place(el, x, tf);
    const u = rid ? await image(rid, ctx.rels) : null;
    if (u) {
      const img = document.createElement('img'); img.src = u; img.style.cssText = 'width:100%;height:100%;display:block';
      const sr = path(pic, 'blipFill', 'srcRect');
      if (sr) { // crop
        const l = num(sr, 'l', 0) / 1e5, t = num(sr, 't', 0) / 1e5, r = num(sr, 'r', 0) / 1e5, b = num(sr, 'b', 0) / 1e5;
        const wrap = document.createElement('div'); wrap.style.cssText = 'overflow:hidden;width:100%;height:100%;position:relative';
        img.style.cssText = `position:absolute;left:${-l / (1 - l - r) * 100}%;top:${-t / (1 - t - b) * 100}%;width:${100 / (1 - l - r)}%;height:${100 / (1 - t - b)}%`;
        wrap.append(img); el.append(wrap);
      } else el.append(img);
    } else { el.style.background = '#e6e6e6'; el.classList.add('ph'); }
    parent.append(el);
  }

  async function renderFrame(gf, parent, ctx, tf) {
    const xf = kid(gf, 'xfrm'); if (!xf) return;
    const off = kid(xf, 'off'), ext = kid(xf, 'ext');
    const box = { x: num(off, 'x', 0), y: num(off, 'y', 0), w: num(ext, 'cx', 0), h: num(ext, 'cy', 0), rot: 0, fh: false, fv: false };
    const el = document.createElement('div'); el.className = 'sh'; place(el, box, tf);
    const tbl = gf.getElementsByTagNameNS('*', 'tbl')[0];
    if (tbl) {
      const table = document.createElement('table'); table.className = 'tbl';
      const cols = kids(path(tbl, 'tblGrid'), 'gridCol').map(c => num(c, 'w', 0));
      const total = cols.reduce((a, b) => a + b, 0) || 1;
      const cg = document.createElement('colgroup'); for (const w of cols) { const c = document.createElement('col'); c.style.width = (w / total * 100) + '%'; cg.append(c); }
      table.append(cg);
      for (const tr of kids(tbl, 'tr')) {
        const row = document.createElement('tr'); row.style.height = (num(tr, 'h', 0) * (tf.sy || 1) / EMU_PT) + 'pt';
        for (const tc of kids(tr, 'tc')) {
          if (attr(tc, 'hMerge', '0') === '1' || attr(tc, 'vMerge', '0') === '1') continue;
          const td = document.createElement('td');
          if (attr(tc, 'gridSpan', null)) td.colSpan = +tc.getAttribute('gridSpan');
          if (attr(tc, 'rowSpan', null)) td.rowSpan = +tc.getAttribute('rowSpan');
          const f = fillOf(kid(tc, 'tcPr')); if (f) td.style.background = f;
          const t = renderText(kid(tc, 'txBody') || document.createElement('div'), { type: 'other', isPh: false, textColor: ctx.defaultText });
          if (t) { t.style.padding = '0'; td.append(t); }
          row.append(td);
        }
        table.append(row);
      }
      el.append(table);
    } else {
      el.classList.add('ph'); el.style.background = '#eee';
      const l = document.createElement('div'); l.className = 'phl'; l.textContent = gf.getElementsByTagNameNS('*', 'chart').length ? 'Chart (not shown)' : 'Object (not shown)'; el.append(l);
    }
    parent.append(el);
  }

  // ---------------------------------------------------------------- slides
  async function buildSlide(i) {
    const s = slides[i]; if (s.el) return s.el;
    const d = await xml(s.path); const rl = await rels(s.path);
    const layoutPath = Object.values(rl).find(r => /slideLayout$/.test(r.type))?.target;
    const layout = layoutPath ? await xml(layoutPath) : null;
    const lrl = layoutPath ? await rels(layoutPath) : {};
    const masterPath = Object.values(lrl).find(r => /slideMaster$/.test(r.type))?.target;
    const master = masterPath ? await xml(masterPath) : null;
    clrMap = {}; const cm = master && master.getElementsByTagNameNS('*', 'clrMap')[0];
    if (cm) for (const a of cm.attributes) clrMap[a.name] = a.value;
    loadMasterStyles(master);
    const el = document.createElement('div'); el.className = 'slide';
    el.style.width = size.w / EMU_PT + 'pt'; el.style.height = size.h / EMU_PT + 'pt';
    const bg = [d, layout, master].map(t => t && t.getElementsByTagNameNS('*', 'bg')[0]).find(Boolean);
    const bgc = bg ? fillOf(path(bg, 'bgPr')) || color(path(bg, 'bgRef')) : null;
    el.style.background = bgc || '#ffffff';
    const defaultText = theme.dk1 || '#000000';
    const ctx = { layout, master, rels: rl, defaultText };
    // layout/master decoration (non-placeholder shapes) sits behind the slide's own shapes
    const tf = { ox: 0, oy: 0, cx: 0, cy: 0, sx: 1, sy: 1 };
    for (const [tree, relMap] of [[master, await rels(masterPath || '')], [layout, lrl]]) {
      if (!tree) continue;
      const spTree = tree.getElementsByTagNameNS('*', 'spTree')[0];
      const only = Array.from(spTree.childNodes).filter(n => n.nodeType === 1 && !(n.localName === 'sp' && path(n, 'nvSpPr', 'nvPr', 'ph')) && ['sp', 'pic', 'grpSp', 'cxnSp'].includes(n.localName));
      const wrap = document.createElementNS('urn:x', 'x'); for (const o of only) wrap.append(o.cloneNode(true));
      await renderTree(wrap, el, { layout: null, master: null, rels: relMap, defaultText }, tf);
    }
    const st = d.getElementsByTagNameNS('*', 'spTree')[0];
    await renderTree(st, el, ctx, tf);
    // notes
    const np = Object.values(rl).find(r => /notesSlide$/.test(r.type))?.target;
    let notes = '';
    if (np) {
      const nd = await xml(np);
      if (nd) for (const sp of nd.getElementsByTagNameNS('*', 'sp')) {
        const ph = path(sp, 'nvSpPr', 'nvPr', 'ph');
        if (ph && attr(ph, 'type', '') === 'body') notes = kids(path(sp, 'txBody'), 'p').map(p => kids(p).filter(r => r.localName === 'r' || r.localName === 'fld').map(r => (kid(r, 't') || {}).textContent || '').join('')).join('\n').trim();
      }
    }
    s.notes = notes; s.el = el;
    return el;
  }
  function loadMasterStyles(master) {
    masterStyles = {};
    const ts = master && master.getElementsByTagNameNS('*', 'txStyles')[0];
    if (!ts) return;
    for (const [k, name] of [['title', 'titleStyle'], ['body', 'bodyStyle'], ['other', 'otherStyle']]) {
      masterStyles[k] = {};
      const st = kid(ts, name);
      for (let l = 0; l < 5; l++) { const p = kid(st, 'lvl' + (l + 1) + 'pPr'); const d = path(p, 'defRPr'); if (d && attr(d, 'sz', null)) masterStyles[k][l] = { sz: +d.getAttribute('sz') }; }
    }
  }

  // ---------------------------------------------------------------- open
  async function openBuffer(buf) {
    msg('Loading...');
    for (const u of urls) URL.revokeObjectURL(u); urls = [];
    Object.keys(cache).forEach(k => delete cache[k]);
    try { zip = await JSZip.loadAsync(buf); } catch (e) { msg(''); native.toast('Could not open this presentation'); return false; }
    const pres = await xml('ppt/presentation.xml');
    if (!pres) { msg(''); native.toast('Not a .pptx presentation'); return false; }
    const sz = pres.getElementsByTagNameNS('*', 'sldSz')[0];
    size = { w: num(sz, 'cx', 9144000), h: num(sz, 'cy', 5143500) };
    const prel = await rels('ppt/presentation.xml');
    loadTheme(await xml(Object.values(prel).find(r => /theme$/.test(r.type))?.target || 'ppt/theme/theme1.xml'));
    slides = [];
    for (const id of pres.getElementsByTagNameNS('*', 'sldId')) {
      const rid = id.getAttributeNS('http://schemas.openxmlformats.org/officeDocument/2006/relationships', 'id') || id.getAttribute('r:id');
      if (prel[rid]) slides.push({ path: prel[rid].target, el: null, notes: null });
    }
    msg('');
    if (!slides.length) { native.toast('This presentation has no slides'); return false; }
    cur = Math.min(+native.pref('slide.' + (window.__docKey || ''), 0), slides.length - 1) || 0;
    await show(cur);
    return true;
  }
  async function open(opts) {
    window.__docKey = opts.key || '';
    msg('Loading...');
    const buf = await (await fetch(opts.url)).arrayBuffer();
    return openBuffer(buf);
  }
  async function openB64(b64, key) {
    window.__docKey = key || '';
    const bin = atob(b64); const u = new Uint8Array(bin.length); for (let i = 0; i < bin.length; i++) u[i] = bin.charCodeAt(i);
    return openBuffer(u.buffer);
  }

  // ---------------------------------------------------------------- view
  let showToken = 0;
  async function show(i) {
    if (i < 0 || i >= slides.length) return;
    const token = ++showToken;
    const el = await buildSlide(i);
    if (token !== showToken) return;
    cur = i;
    const stage = $('slideBox'); stage.replaceChildren(el);
    $('now').textContent = String(i + 1); $('tot').textContent = '/ ' + slides.length;
    renderNotes(); fit();
    native.page(i + 1, slides.length);
    native.setPref('slide.' + (window.__docKey || ''), i);
    $('prev').style.visibility = i > 0 ? 'visible' : 'hidden';
    $('next').style.visibility = i < slides.length - 1 ? 'visible' : 'hidden';
  }
  function fit() {
    const el = $('slideBox').firstChild; if (!el) return;
    const st = $('stage'); const pad = 14;
    const aw = st.clientWidth - pad * 2, ah = st.clientHeight - pad * 2;
    const sw = size.w / EMU_PT * 96 / 72, sh = size.h / EMU_PT * 96 / 72;
    const k = Math.max(0.05, Math.min(aw / sw, ah / sh));
    el.style.transformOrigin = '0 0';
    el.style.transform = `scale(${k})`;
    const box = $('slideBox'); box.style.width = size.w / EMU_PT * k * 96 / 72 + 'px'; box.style.height = size.h / EMU_PT * k * 96 / 72 + 'px';
  }
  function renderNotes() {
    const s = slides[cur]; const t = $('notesText');
    t.textContent = s && s.notes ? s.notes : '';
    $('notesEmpty').style.display = s && s.notes ? 'none' : 'block';
  }

  // notes panel: visibility, font size, panel size
  let notesOn = native.pref('notes.on', '1') !== '0';
  let noteFont = +native.pref('notes.font', 14);
  let panelFrac = { p: +native.pref('notes.frac.p', 0.4), l: +native.pref('notes.frac.l', 0.34) };
  let layoutOverride = null; // macOS: the rotate button swaps notes beside / below the slide
  function layout() {
    const land = layoutOverride !== null ? layoutOverride : window.innerWidth > window.innerHeight * 1.1;
    document.body.classList.toggle('land', land);
    document.body.classList.toggle('nonotes', !notesOn);
    const np = $('notes');
    np.style.display = notesOn && !full ? 'flex' : 'none';
    if (notesOn) {
      if (land) { np.style.width = Math.round(window.innerWidth * panelFrac.l) + 'px'; np.style.height = ''; }
      else { np.style.height = Math.round(window.innerHeight * panelFrac.p) + 'px'; np.style.width = ''; }
    }
    $('notesText').style.fontSize = noteFont + 'px';
    $('bNotes').classList.toggle('on', notesOn);
    fit();
  }
  let full = false;
  // Native side calls this when the window really entered / left full screen (the Esc key and Back also exit).
  function setFullscreen(on, fromNative) {
    full = !!on;
    document.body.classList.toggle('full', full);
    document.querySelector('.i-max').style.display = full ? 'none' : '';
    document.querySelector('.i-min').style.display = full ? '' : 'none';
    if (!fromNative) native.fullscreen(full);
    layout();
  }
  function setNotes(on) { notesOn = on; native.setPref('notes.on', on ? '1' : '0'); layout(); }
  function setFont(d) { noteFont = Math.min(32, Math.max(10, noteFont + d)); native.setPref('notes.font', noteFont); layout(); }

  // drag the grabber to resize the panel
  (function () {
    const g = $('grab'); let drag = null;
    g.addEventListener('pointerdown', e => { drag = true; g.setPointerCapture(e.pointerId); e.preventDefault(); });
    g.addEventListener('pointermove', e => {
      if (!drag) return;
      const land = document.body.classList.contains('land');
      if (land) panelFrac.l = Math.min(0.7, Math.max(0.18, (window.innerWidth - e.clientX) / window.innerWidth));
      else panelFrac.p = Math.min(0.8, Math.max(0.15, (window.innerHeight - e.clientY) / window.innerHeight));
      layout();
    });
    const end = () => { if (!drag) return; drag = false; native.setPref('notes.frac.p', panelFrac.p); native.setPref('notes.frac.l', panelFrac.l); };
    g.addEventListener('pointerup', end); g.addEventListener('pointercancel', end);
  })();

  // Swipe to change slide. Direction is a setting: 'v' up/down (default), 'h' left/right, 'b' both.
  let swipeMode = native.pref('swipe', 'v');
  if (!['v', 'h', 'b'].includes(swipeMode)) swipeMode = 'v';
  function setSwipe(m) { swipeMode = ['v', 'h', 'b'].includes(m) ? m : 'v'; native.setPref('swipe', swipeMode); }
  (function () {
    const st = $('stage'); let sx = null, sy = 0, t0 = 0;
    st.addEventListener('pointerdown', e => {
      if (e.target.closest && e.target.closest('button')) { sx = null; return; }
      sx = e.clientX; sy = e.clientY; t0 = Date.now();
    });
    const end = e => {
      if (sx === null) return;
      const dx = e.clientX - sx, dy = e.clientY - sy; sx = null;
      const ax = Math.abs(dx), ay = Math.abs(dy), min = 40;
      let dir = 0;
      if ((swipeMode === 'v' || swipeMode === 'b') && ay > min && ay > ax * 1.3) dir = dy < 0 ? 1 : -1;
      else if ((swipeMode === 'h' || swipeMode === 'b') && ax > min && ax > ay * 1.3) dir = dx < 0 ? 1 : -1;
      if (dir) show(cur + dir);
    };
    st.addEventListener('pointerup', end);
    st.addEventListener('pointercancel', () => { sx = null; });
    window.addEventListener('keydown', e => {
      if (e.key === 'ArrowRight' || e.key === 'PageDown' || e.key === ' ') show(cur + 1);
      else if (e.key === 'ArrowLeft' || e.key === 'PageUp') show(cur - 1);
      else if (e.key === 'n' || e.key === 'N') setNotes(!notesOn);
      else if (e.key === 'f' || e.key === 'F') setFullscreen(!full);
      else if (e.key === 'Escape' && full) setFullscreen(false);
    });
  })();

  function msg(t) { $('msg').textContent = t || ''; }
  $('prev').onclick = () => show(cur - 1);
  $('next').onclick = () => show(cur + 1);
  $('bNotes').onclick = () => setNotes(!notesOn);
  $('bFull').onclick = () => setFullscreen(!full);
  $('bRotate').onclick = () => {
    if (window.QD && window.QD.rotate) native.rotate();
    else { layoutOverride = !document.body.classList.contains('land'); layout(); }
  };
  $('fontDown').onclick = () => setFont(-1);
  $('fontUp').onclick = () => setFont(1);
  window.addEventListener('resize', layout);
  if (window.__qdMac && window.matchMedia && window.matchMedia('(prefers-color-scheme: dark)').matches) document.documentElement.classList.add('dark');
  layout();
    function setBottomInset(px) { $('fabs').style.bottom = (+px || 16) + 'px'; }
  return { open, openB64, show, setNotes, setFullscreen, setSwipe, swipeMode: () => swipeMode, setBottomInset, relayout: layout, count: () => slides.length };
})();

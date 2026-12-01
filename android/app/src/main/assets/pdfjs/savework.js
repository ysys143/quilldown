// Runs in a Web Worker so that building the saved PDF never blocks drawing on the page.
// Input:  { id, bytes: ArrayBuffer (original PDF), pages: { "<index>": [stroke, ...] } }
// A stroke is { t: 'pen'|'pencil'|'hl', c: '#rrggbb', a: alpha, w: width in PDF units, cap: 0|1,
//              p: [x, y, x, y, ...] in PDF user space }.
// Output: { id, bytes: ArrayBuffer } or { id, error }.
importScripts('pdf-lib.min.js');

const { PDFDocument, PDFName, PDFArray, PDFNumber, PDFString, PDFHexString } = PDFLib;
const AUTHOR = 'Quilldown';

function rgb(hex) {
  const n = parseInt(hex.slice(1), 16);
  return [((n >> 16) & 255) / 255, ((n >> 8) & 255) / 255, (n & 255) / 255];
}
const f = v => (+v.toFixed(2)).toString();

function addInk(doc, page, s) {
  const ctx = doc.context, pts = s.p;
  if (pts.length < 2) return;
  let x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity;
  for (let i = 0; i < pts.length; i += 2) {
    x0 = Math.min(x0, pts[i]); x1 = Math.max(x1, pts[i]);
    y0 = Math.min(y0, pts[i + 1]); y1 = Math.max(y1, pts[i + 1]);
  }
  const pad = s.w / 2 + 1;
  const bbox = [x0 - pad, y0 - pad, x1 + pad, y1 + pad];
  const [r, g, b] = rgb(s.c);

  // Appearance stream, so viewers that do not synthesize Ink annotations still draw the stroke.
  let content = `/GS gs\n${f(r)} ${f(g)} ${f(b)} RG\n${f(s.w)} w\n${s.cap} J\n1 j\n${f(pts[0])} ${f(pts[1])} m\n`;
  if (pts.length === 2) content += `${f(pts[0] + 0.1)} ${f(pts[1])} l\n`;
  for (let i = 2; i < pts.length; i += 2) content += `${f(pts[i])} ${f(pts[i + 1])} l\n`;
  content += 'S\n';
  const gs = ctx.obj({ Type: 'ExtGState', CA: s.a, ca: s.a, BM: s.t === 'hl' ? 'Multiply' : 'Normal' });
  const ap = ctx.stream(content, {
    Type: 'XObject', Subtype: 'Form', BBox: bbox,
    Resources: { ExtGState: { GS: gs } },
  });
  const apRef = ctx.register(ap);

  const annot = ctx.obj({
    Type: 'Annot', Subtype: 'Ink', Rect: bbox,
    InkList: [pts.map(v => +v.toFixed(2))],
    C: [r, g, b], CA: s.a, F: 4,
    BS: { W: s.w, S: 'S' },
    AP: { N: apRef },
  });
  // The author tag lets the next open find this markup again and make it editable.
  annot.set(PDFName.of('T'), PDFString.of(AUTHOR));
  page.node.addAnnot(ctx.register(annot));
}

function hex(c) { return '#' + c.map(v => Math.round(Math.min(1, Math.max(0, v)) * 255).toString(16).padStart(2, '0')).join(''); }
function nums(arr) { return arr.asArray().map(n => n.asNumber()); }

// Takes this app's own Ink annotations (author "Quilldown") out of the document and returns them as strokes.
function takeOwnMarkup(doc) {
  const out = {};
  doc.getPages().forEach((page, i) => {
    const annots = page.node.Annots();
    if (!annots) return;
    const keep = [];
    for (const ref of annots.asArray()) {
      const d = doc.context.lookup(ref);
      let own = false;
      try {
        const t = d && d.get(PDFName.of('T'));
        const st = d && d.get(PDFName.of('Subtype'));
        own = !!t && t.decodeText() === AUTHOR && st === PDFName.of('Ink');
      } catch (e) {}
      if (!own) { keep.push(ref); continue; }
      try {
        const ink = d.get(PDFName.of('InkList')).asArray()[0];
        const c = d.get(PDFName.of('C')); const ca = d.get(PDFName.of('CA')); const bs = d.get(PDFName.of('BS'));
        (out[i] = out[i] || []).push({
          c: hex(c ? nums(c) : [0, 0, 0]), a: ca ? ca.asNumber() : 1,
          w: bs && bs.get(PDFName.of('W')) ? bs.get(PDFName.of('W')).asNumber() : 2, p: nums(ink),
        });
      } catch (e) { keep.push(ref); }
    }
    if (keep.length !== annots.size()) page.node.set(PDFName.of('Annots'), doc.context.obj(keep));
  });
  return out;
}

self.onmessage = async e => {
  const { id, bytes, pages, mode } = e.data;
  if (mode === 'split') {
    try {
      const doc = await PDFDocument.load(bytes);
      const strokes = takeOwnMarkup(doc);
      if (!Object.keys(strokes).length) { self.postMessage({ id, strokes: {} }); return; }
      const out = await doc.save({ useObjectStreams: false });
      self.postMessage({ id, strokes, bytes: out.buffer }, [out.buffer]);
    } catch (err) { self.postMessage({ id, error: String(err && err.message || err) }); }
    return;
  }
  try {
    let doc;
    try { doc = await PDFDocument.load(bytes); }
    catch (err) { throw new Error(/encrypt/i.test(String(err && err.message)) ? 'encrypted' : String(err && err.message || err)); }
    takeOwnMarkup(doc); // markup from an earlier save is rewritten from the current strokes, never doubled
    const list = doc.getPages();
    for (const k of Object.keys(pages)) {
      const page = list[+k];
      if (!page) continue;
      for (const s of pages[k]) addInk(doc, page, s);
    }
    const out = await doc.save({ useObjectStreams: false });
    self.postMessage({ id, bytes: out.buffer }, [out.buffer]);
  } catch (err) {
    self.postMessage({ id, error: String(err && err.message || err) });
  }
};

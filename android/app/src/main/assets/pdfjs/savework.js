// Runs in a Web Worker so that building the saved PDF never blocks drawing on the page.
// Input:  { id, bytes: ArrayBuffer (original PDF), pages: { "<index>": [stroke, ...] } }
// A stroke is { t: 'pen'|'pencil'|'hl', c: '#rrggbb', a: alpha, w: width in PDF units, cap: 0|1,
//              p: [x, y, x, y, ...] in PDF user space }.
// Output: { id, bytes: ArrayBuffer } or { id, error }.
importScripts('pdf-lib.min.js');

const { PDFDocument, PDFName } = PDFLib;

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
  page.node.addAnnot(ctx.register(annot));
}

self.onmessage = async e => {
  const { id, bytes, pages } = e.data;
  try {
    let doc;
    try { doc = await PDFDocument.load(bytes); }
    catch (err) { throw new Error(/encrypt/i.test(String(err && err.message)) ? 'encrypted' : String(err && err.message || err)); }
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

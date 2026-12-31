// PDF 의 표를 격자로 되살리기: 표 선(그은 선·얇은 칠)으로 칸을 나누고, 글자를 그 칸에 넣는다.
// pdf.js 는 이 앱에 들어 있는 것(vendor/pdfjs)을 PDF 를 고를 때만 불러온다. 파일은 이 기기 안에서만 읽는다.
let lib = null;
async function pdfjs() {
  if (!lib) {
    lib = await import('../vendor/pdfjs/pdf.min.mjs');
    lib.GlobalWorkerOptions.workerSrc = new URL('../vendor/pdfjs/pdf.worker.min.mjs', import.meta.url).href;
  }
  return lib;
}

const mul = (a, b) => [a[0] * b[0] + a[2] * b[1], a[1] * b[0] + a[3] * b[1], a[0] * b[2] + a[2] * b[3], a[1] * b[2] + a[3] * b[3], a[0] * b[4] + a[2] * b[5] + a[4], a[1] * b[4] + a[3] * b[5] + a[5]];
const at = (m, x, y) => [m[0] * x + m[2] * y + m[4], m[1] * x + m[3] * y + m[5]];

// 가로·세로 선분 모으기
function segments(ops, OPS, base) {
  const H = [], V = [];
  const line = (p, q) => {
    const dx = Math.abs(p[0] - q[0]), dy = Math.abs(p[1] - q[1]);
    if (dy < 1 && dx > 2) H.push([(p[1] + q[1]) / 2, Math.min(p[0], q[0]), Math.max(p[0], q[0])]);
    else if (dx < 1 && dy > 2) V.push([(p[0] + q[0]) / 2, Math.min(p[1], q[1]), Math.max(p[1], q[1])]);
  };
  let m = base, path = [];
  const stack = [];
  for (let i = 0; i < ops.fnArray.length; i++) {
    const fn = ops.fnArray[i], a = ops.argsArray[i];
    if (fn === OPS.save) stack.push(m);
    else if (fn === OPS.restore) m = stack.pop() || base;
    else if (fn === OPS.transform) m = mul(m, a);
    else if (fn === OPS.paintFormXObjectBegin) { stack.push(m); if (a && a[0]) m = mul(m, a[0]); }
    else if (fn === OPS.paintFormXObjectEnd) m = stack.pop() || base;
    else if (fn === OPS.constructPath) {
      const [codes, v] = a;
      let k = 0, cur = null, first = null, sub = [];
      const flush = () => { if (sub.length > 1) path.push(sub); sub = []; };
      for (const c of codes) {
        if (c === OPS.moveTo) { flush(); cur = first = at(m, v[k], v[k + 1]); k += 2; sub = [cur]; }
        else if (c === OPS.lineTo) { cur = at(m, v[k], v[k + 1]); k += 2; sub.push(cur); }
        else if (c === OPS.rectangle) {
          flush();
          const [x, y, w, h] = [v[k], v[k + 1], v[k + 2], v[k + 3]]; k += 4;
          path.push([at(m, x, y), at(m, x + w, y), at(m, x + w, y + h), at(m, x, y + h), at(m, x, y)]);
        } else if (c === OPS.closePath) { if (first && sub.length) sub.push(first); }
        else if (c === OPS.curveTo) { k += 6; flush(); }
        else if (c === OPS.curveTo2 || c === OPS.curveTo3) { k += 4; flush(); }
      }
      flush();
    } else if (fn === OPS.stroke || fn === OPS.closeStroke || fn === OPS.fillStroke || fn === OPS.eoFillStroke || fn === OPS.closeFillStroke || fn === OPS.closeEOFillStroke) {
      for (const s of path) for (let j = 1; j < s.length; j++) line(s[j - 1], s[j]);
      path = [];
    } else if (fn === OPS.fill || fn === OPS.eoFill) {
      for (const s of path) {                       // 선을 얇은 네모로 칠해 그린 파일
        const xs = s.map((p) => p[0]), ys = s.map((p) => p[1]);
        const x0 = Math.min(...xs), x1 = Math.max(...xs), y0 = Math.min(...ys), y1 = Math.max(...ys);
        if (y1 - y0 < 2.5 && x1 - x0 > 4) H.push([(y0 + y1) / 2, x0, x1]);
        else if (x1 - x0 < 2.5 && y1 - y0 > 4) V.push([(x0 + x1) / 2, y0, y1]);
      }
      path = [];
    } else if (fn === OPS.endPath) path = [];
  }
  return { H, V };
}

function cluster(vals, tol) {
  const s = [...vals].sort((a, b) => a - b);
  const out = [];
  let g = [];
  for (const v of s) {
    if (g.length && v - g[g.length - 1] > tol) { out.push(g.reduce((a, b) => a + b, 0) / g.length); g = []; }
    g.push(v);
  }
  if (g.length) out.push(g.reduce((a, b) => a + b, 0) / g.length);
  return out;
}
const nearest = (arr, v) => { let b = 0; for (let i = 1; i < arr.length; i++) if (Math.abs(arr[i] - v) < Math.abs(arr[b] - v)) b = i; return b; };

const joinItems = (list) => {
  const lines = [];
  for (const it of [...list].sort((a, b) => b.y - a.y || a.x - b.x)) {
    const l = lines[lines.length - 1];
    if (l && Math.abs(l.y - it.y) < Math.max(2, it.h * 0.45)) l.items.push(it); else lines.push({ y: it.y, items: [it] });
  }
  return lines.map((l) => {
    let s = '', end = null;
    for (const it of l.items.sort((a, b) => a.x - b.x)) { if (end !== null && it.x - end > it.h * 0.22) s += ' '; s += it.s; end = it.x + it.w; }
    return s.replace(/\s+/g, ' ').trim();
  }).filter(Boolean).join('\n');
};

function gridOf({ H, V }, items) {
  const xs = cluster(V.map((s) => s[0]), 2.5), ys = cluster(H.map((s) => s[0]), 2.5).reverse();   // ys: 위 → 아래
  const nr = ys.length - 1, nc = xs.length - 1;
  if (nr < 2 || nc < 2) return null;
  // 칸 사이에 선이 있는지: 칸 변의 가운데를 덮는 선분이 있으면 있다
  const vb = new Uint8Array((nc + 1) * nr), hb = new Uint8Array((nr + 1) * nc);
  for (const [x, y0, y1] of V) { const c = nearest(xs, x); for (let r = 0; r < nr; r++) { const m = (ys[r] + ys[r + 1]) / 2; if (y0 - 1 <= m && m <= y1 + 1) vb[c * nr + r] = 1; } }
  for (const [y, x0, x1] of H) { const r = nearest(ys, y); for (let c = 0; c < nc; c++) { const m = (xs[c] + xs[c + 1]) / 2; if (x0 - 1 <= m && m <= x1 + 1) hb[r * nc + c] = 1; } }
  const p = Array.from({ length: nr * nc }, (_, i) => i);
  const find = (i) => { while (p[i] !== i) { p[i] = p[p[i]]; i = p[i]; } return i; };
  for (let r = 0; r < nr; r++) for (let c = 0; c < nc; c++) {
    if (c + 1 < nc && !vb[(c + 1) * nr + r]) p[find(r * nc + c)] = find(r * nc + c + 1);
    if (r + 1 < nr && !hb[(r + 1) * nc + c]) p[find(r * nc + c)] = find((r + 1) * nc + c);
  }
  const cells = new Map();
  const rows = Array.from({ length: nr }, () => new Array(nc));
  for (let r = 0; r < nr; r++) for (let c = 0; c < nc; c++) {
    const k = find(r * nc + c);
    let e = cells.get(k);
    if (!e) cells.set(k, e = { t: '', items: [], r0: r, r1: r, c0: c, c1: c });
    e.r0 = Math.min(e.r0, r); e.r1 = Math.max(e.r1, r); e.c0 = Math.min(e.c0, c); e.c1 = Math.max(e.c1, c);
    rows[r][c] = e;
  }
  for (const it of items) {
    const cx = it.x + it.w / 2, cy = it.y + it.h * 0.35;
    if (cx < xs[0] || cx > xs[nc] || cy > ys[0] || cy < ys[nr]) continue;
    let c = 0, r = 0;
    while (c < nc - 1 && cx > xs[c + 1]) c++;
    while (r < nr - 1 && cy < ys[r + 1]) r++;
    rows[r][c].items.push(it);
  }
  for (const e of cells.values()) { e.t = joinItems(e.items); delete e.items; }
  return { rows, nc };
}

// → { grids: [{ rows, nc, name }], text }
export async function readPdf(bytes, opts = {}) {
  const lb = opts.lib || await pdfjs();
  const doc = await lb.getDocument({
    data: bytes, isEvalSupported: false, disableFontFace: true, useSystemFonts: false, verbosity: 0,
    cMapUrl: opts.cmaps || new URL('../vendor/pdfjs/cmaps/', import.meta.url).href, cMapPacked: true,
  }).promise;
  const grids = [], texts = [];
  let nText = 0;
  try {
    if (doc.numPages > 60) throw new Error('쪽수가 너무 많습니다. 모집인원 표가 있는 쪽만 담은 PDF를 골라 주세요.');
    for (let n = 1; n <= doc.numPages; n++) {
      const page = await doc.getPage(n);
      const vp = page.getViewport({ scale: 1 }).transform;
      const base = [vp[0], -vp[1], vp[2], -vp[3], vp[4], -vp[5]];          // 돌려 놓은 쪽도 바로 세운다 (y 는 위가 큰 값)
      const tc = await page.getTextContent({ disableNormalization: false });
      const items = [];
      for (const it of tc.items) {
        if (!it.str || !it.str.trim()) continue;
        const m = mul(base, it.transform);
        items.push({ s: it.str, x: m[4], y: m[5], w: it.width, h: Math.hypot(m[2], m[3]) || it.height || 8 });
      }
      nText += items.length;
      texts.push(joinItems(items));
      const g = gridOf(segments(await page.getOperatorList(), lb.OPS, base), items);
      if (g) grids.push({ ...g, name: `${n}쪽` });
      page.cleanup();
    }
  } finally { doc.destroy(); }
  if (!nText) throw new Error('글자가 없는 PDF입니다(스캔한 그림). 엑셀이나 글자가 들어 있는 PDF를 고르거나, 아래 표에 직접 넣어 주세요.');
  return { grids, text: texts.join('\n') };
}

// xlsb(BIFF12) 읽기: 값과 수식 토큰을 꺼내 시트별 저장소에 담는다.
// 엑셀을 띄우지 않으며, 매크로·외부 연결은 읽지도 실행하지도 않는다.
import { openZip } from './zip.js';

const utf8 = new TextDecoder('utf-8');
const utf16 = new TextDecoder('utf-16le');
const f64buf = new DataView(new ArrayBuffer(8));

// 셀 종류
export const C_EMPTY = 0, C_NUM = 1, C_STR = 2, C_BOOL = 3, C_ERR = 4, C_FML = 5;

export class Sheet {
  constructor(index, name, state) {
    this.index = index;
    this.name = name;
    this.state = state;        // 0 보임, 1 숨김, 2 매우 숨김
    this.nr = 0;
    this.nc = 0;
    this.typ = new Uint8Array(0);
    this.num = new Float64Array(0);
    this.fRaw = [];            // 수식 원본 {r, c, ce, cb}
    this.shared = new Map();   // 공유 수식 본체 (r1*16384+c1) -> {r1, r2, c1, c2, ce, cb}
    this.arrays = new Map();
    this.inp = null;           // 입력 칸 표시
  }

  alloc(nr, nc) {
    this.nr = Math.max(1, nr);
    this.nc = Math.max(1, nc);
    this.typ = new Uint8Array(this.nr * this.nc);
    this.num = new Float64Array(this.nr * this.nc);
  }

  // 범위를 벗어난 셀이 오면 저장소를 늘린다(드문 경우).
  ensure(r, c) {
    if (r < this.nr && c < this.nc) return;
    const nr = Math.max(this.nr, r + 1, this.nr < 1024 ? 1024 : this.nr * 2);
    const nc = Math.max(this.nc, c + 1);
    const typ = new Uint8Array(nr * nc), num = new Float64Array(nr * nc);
    for (let i = 0; i < this.nr; i++) {
      typ.set(this.typ.subarray(i * this.nc, (i + 1) * this.nc), i * nc);
      num.set(this.num.subarray(i * this.nc, (i + 1) * this.nc), i * nc);
    }
    if (this.inp) {
      const inp = new Uint8Array(nr * nc);
      for (let i = 0; i < this.nr; i++) inp.set(this.inp.subarray(i * this.nc, (i + 1) * this.nc), i * nc);
      this.inp = inp;
    }
    this.typ = typ; this.num = num; this.nr = nr; this.nc = nc;
  }

  put(r, c, t, v) {
    if (r >= this.nr || c >= this.nc) this.ensure(r, c);
    const s = r * this.nc + c;
    this.typ[s] = t;
    this.num[s] = v;
  }
}

function wstr(u8, dv, p) {
  // XLWideString: 글자 수(u32) + UTF-16LE
  const cch = dv.getUint32(p, true);
  if (cch === 0xffffffff) return [null, p + 4];
  const a = p + 4, b = a + cch * 2;
  let s;
  if (cch < 24) {
    s = '';
    for (let i = a; i < b; i += 2) s += String.fromCharCode(u8[i] | (u8[i + 1] << 8));
  } else {
    s = utf16.decode(u8.subarray(a, b));
  }
  return [s, b];
}

function rk(v) {
  let x;
  if (v & 2) {
    x = (v | 0) >> 2;
  } else {
    f64buf.setUint32(0, 0, true);
    f64buf.setUint32(4, (v & 0xfffffffc) >>> 0, true);
    x = f64buf.getFloat64(0, true);
  }
  if (v & 1) x /= 100;
  return x;
}

// 레코드 머리: id 1~2바이트, 길이 1~4바이트 (각 7비트)
function* records(u8) {
  let p = 0;
  const n = u8.length;
  while (p < n) {
    let b = u8[p++];
    let id = b & 0x7f;
    if (b & 0x80) { b = u8[p++]; id |= (b & 0x7f) << 7; }
    let len = 0;
    for (let i = 0, sh = 0; i < 4; i++, sh += 7) {
      b = u8[p++];
      len |= (b & 0x7f) << sh;
      if (!(b & 0x80)) break;
    }
    yield [id, p, len];
    p += len;
  }
}

function fmla(u8, dv, p, end) {
  // 수식: cce(u32) + rgce + cb(u32) + rgcb
  const cce = dv.getUint32(p, true);
  const ce = u8.subarray(p + 4, p + 4 + cce);
  let q = p + 4 + cce;
  let cb = u8.subarray(0, 0);
  if (q + 4 <= end) {
    const n = dv.getUint32(q, true);
    cb = u8.subarray(q + 4, q + 4 + n);
  }
  return [ce, cb];
}

function parseWorkbookBin(u8) {
  const dv = new DataView(u8.buffer, u8.byteOffset, u8.byteLength);
  const sheets = [], sups = [], xti = [];
  for (const [id, p, len] of records(u8)) {
    if (id === 156) {            // BrtBundleSh
      const state = dv.getUint32(p, true);
      const [rid, q] = wstr(u8, dv, p + 8);
      const [name] = wstr(u8, dv, q);
      sheets.push({ name, state, rid });
    } else if (id === 357) sups.push('self');
    else if (id === 358) sups.push('same');
    else if (id === 355 || id === 356 || id === 667) sups.push('ext');
    else if (id === 362) {       // BrtExternSheet
      const cnt = dv.getUint32(p, true);
      for (let i = 0; i < cnt; i++) {
        xti.push([dv.getUint32(p + 4 + 12 * i, true), dv.getInt32(p + 8 + 12 * i, true),
          dv.getInt32(p + 12 + 12 * i, true)]);
      }
    }
  }
  return { sheets, sups, xti };
}

function parseRels(xml) {
  const out = {};
  for (const m of xml.matchAll(/<Relationship\b[^>]*>/g)) {
    const id = /\bId="([^"]+)"/.exec(m[0]);
    const tg = /\bTarget="([^"]+)"/.exec(m[0]);
    if (id && tg) out[id[1]] = tg[1];
  }
  return out;
}

function parseSst(u8, strs) {
  const dv = new DataView(u8.buffer, u8.byteOffset, u8.byteLength);
  for (const [id, p] of records(u8)) {
    if (id === 19) strs.push(wstr(u8, dv, p + 1)[0] ?? '');
  }
}

function parseSheet(u8, sh, strs) {
  const dv = new DataView(u8.buffer, u8.byteOffset, u8.byteLength);
  let row = -1;
  let p = 0;
  const n = u8.length;
  while (p < n) {
    let b = u8[p++];
    let id = b & 0x7f;
    if (b & 0x80) { b = u8[p++]; id |= (b & 0x7f) << 7; }
    let len = 0;
    for (let i = 0, s = 0; i < 4; i++, s += 7) {
      b = u8[p++];
      len |= (b & 0x7f) << s;
      if (!(b & 0x80)) break;
    }
    const end = p + len;
    switch (id) {
      case 0: row = dv.getUint32(p, true); break;
      case 148: {              // BrtWsDim
        const rl = dv.getUint32(p + 4, true), cl = dv.getUint32(p + 12, true);
        if ((rl + 1) * (cl + 1) <= 40e6) sh.alloc(rl + 1, cl + 1); else sh.alloc(1024, Math.min(cl + 1, 16384));
        break;
      }
      case 2: sh.put(row, dv.getUint32(p, true), C_NUM, rk(dv.getUint32(p + 8, true))); break;
      case 5: sh.put(row, dv.getUint32(p, true), C_NUM, dv.getFloat64(p + 8, true)); break;
      case 7: sh.put(row, dv.getUint32(p, true), C_STR, dv.getUint32(p + 8, true)); break;
      case 6: {
        const [s] = wstr(u8, dv, p + 8);
        strs.push(s ?? '');
        sh.put(row, dv.getUint32(p, true), C_STR, strs.length - 1);
        break;
      }
      case 62: {
        const [s] = wstr(u8, dv, p + 9);
        strs.push(s ?? '');
        sh.put(row, dv.getUint32(p, true), C_STR, strs.length - 1);
        break;
      }
      case 4: sh.put(row, dv.getUint32(p, true), C_BOOL, u8[p + 8] ? 1 : 0); break;
      case 3: sh.put(row, dv.getUint32(p, true), C_ERR, u8[p + 8]); break;
      case 8: case 9: case 10: case 11: {
        const c = dv.getUint32(p, true);
        let q;
        if (id === 9) q = p + 18;
        else if (id === 8) q = wstr(u8, dv, p + 8)[1] + 2;
        else q = p + 11;
        const [ce, cb] = fmla(u8, dv, q, end);
        sh.put(row, c, C_FML, sh.fRaw.length);
        sh.fRaw.push({ r: row, c, ce, cb });
        break;
      }
      case 427: {              // BrtShrFmla
        const r1 = dv.getUint32(p, true), r2 = dv.getUint32(p + 4, true);
        const c1 = dv.getUint32(p + 8, true), c2 = dv.getUint32(p + 12, true);
        const [ce, cb] = fmla(u8, dv, p + 16, end);
        sh.shared.set(r1 * 16384 + c1, { r1, r2, c1, c2, ce, cb });
        break;
      }
      case 426: {              // BrtArrFmla
        const r1 = dv.getUint32(p, true), r2 = dv.getUint32(p + 4, true);
        const c1 = dv.getUint32(p + 8, true), c2 = dv.getUint32(p + 12, true);
        const [ce, cb] = fmla(u8, dv, p + 17, end);
        sh.arrays.set(r1 * 16384 + c1, { r1, r2, c1, c2, ce, cb });
        break;
      }
      default: break;
    }
    p = end;
  }
}

// 파일 바이트 -> { sheets, strs, sups, xti, names }
export async function readXlsb(bytes, progress = () => {}) {
  const zip = await openZip(bytes);
  if (!zip.has('xl/workbook.bin')) {
    throw new Error('xlsb(엑셀 바이너리 통합 문서) 파일이 아닙니다.');
  }
  const book = parseWorkbookBin(await zip.read('xl/workbook.bin'));
  const rels = parseRels(utf8.decode(await zip.read('xl/_rels/workbook.bin.rels')));
  const strs = [];
  if (zip.has('xl/sharedStrings.bin')) parseSst(await zip.read('xl/sharedStrings.bin'), strs);
  const sheets = [];
  for (let i = 0; i < book.sheets.length; i++) {
    const s = book.sheets[i];
    const sh = new Sheet(i, s.name, s.state);
    let tg = rels[s.rid] || '';
    tg = tg.startsWith('/') ? tg.slice(1) : 'xl/' + tg;
    progress({ step: 'sheet', i, n: book.sheets.length, name: s.name });
    const data = await zip.read(tg);
    if (data) parseSheet(data, sh, strs);
    sheets.push(sh);
  }
  return { sheets, strs, sups: book.sups, xti: book.xti, names: zip.names() };
}

// 엑셀 수식 계산 엔진
// - xlsb 수식 토큰을 셀 위치 기준(상대 참조는 거리)으로 정규화해 같은 모양은 한 번만 컴파일한다.
// - 값은 필요할 때 계산하고 기억한다. 입력 칸에 기대지 않는 셀은 학생이 바뀌어도 다시 계산하지 않는다.
// - 엑셀 규칙(실측): 비교는 15자리 반올림 후 비교, 정확 일치 찾기는 비트 단위 비교,
//   수식 맨 끝의 덧셈·뺄셈에서 아주 작은 차이는 0, MATCH -1 은 위에서부터 차례로 찾기,
//   ROUND 는 15자리 십진 표현 기준 반올림, 정수 거듭제곱은 제곱-곱셈 방식.
import { C_EMPTY, C_NUM, C_STR, C_BOOL, C_ERR } from './xlsb.js';

export class XErr {
  constructor(s) { this.s = s; }
  toString() { return this.s; }
}
export const E = {
  NULL: new XErr('#NULL!'), DIV0: new XErr('#DIV/0!'), VALUE: new XErr('#VALUE!'),
  REF: new XErr('#REF!'), NAME: new XErr('#NAME?'), NUM: new XErr('#NUM!'), NA: new XErr('#N/A'),
};
const ERR_CODE = { 0: E.NULL, 7: E.DIV0, 15: E.VALUE, 23: E.REF, 29: E.NAME, 36: E.NUM, 42: E.NA };

export class Ref {
  constructor(sh, r1, c1, r2, c2) { this.sh = sh; this.r1 = r1; this.c1 = c1; this.r2 = r2; this.c2 = c2; }
}
export class RefList {
  constructor(list) { this.list = list; }
}

// ------------------------------------------------------------------ 함수 표
const FNAME = {
  0: 'COUNT', 1: 'IF', 2: 'ISNA', 3: 'ISERROR', 4: 'SUM', 5: 'AVERAGE', 6: 'MIN', 7: 'MAX', 8: 'ROW',
  9: 'COLUMN', 10: 'NA', 15: 'SIN', 16: 'COS', 19: 'PI', 20: 'SQRT', 24: 'ABS', 25: 'INT', 26: 'SIGN',
  27: 'ROUND', 29: 'INDEX', 31: 'MID', 32: 'LEN', 33: 'VALUE', 34: 'TRUE', 35: 'FALSE', 36: 'AND',
  37: 'OR', 38: 'NOT', 39: 'MOD', 48: 'TEXT', 64: 'MATCH', 78: 'OFFSET', 100: 'CHOOSE', 101: 'HLOOKUP',
  102: 'VLOOKUP', 111: 'CHAR', 112: 'LOWER', 113: 'UPPER', 115: 'LEFT', 116: 'RIGHT', 117: 'EXACT',
  118: 'TRIM', 120: 'SUBSTITUTE', 124: 'FIND', 126: 'ISERR', 127: 'ISTEXT', 128: 'ISNUMBER',
  129: 'ISBLANK', 131: 'N', 169: 'COUNTA', 197: 'TRUNC', 198: 'ISLOGICAL', 212: 'ROUNDUP',
  213: 'ROUNDDOWN', 325: 'LARGE', 326: 'SMALL', 336: 'CONCATENATE', 337: 'POWER', 345: 'SUMIF',
  346: 'COUNTIF', 480: 'IFERROR', 481: 'COUNTIFS', 482: 'SUMIFS',
};
// 고정 인수 함수(PtgFunc)의 인수 개수: 토큰열을 바르게 읽는 데 필요하다.
const FARGC = {
  2: 1, 3: 1, 10: 0, 15: 1, 16: 1, 17: 1, 18: 1, 19: 0, 20: 1, 21: 1, 22: 1, 23: 1, 24: 1, 25: 1,
  26: 1, 27: 2, 30: 2, 31: 3, 32: 1, 33: 1, 34: 0, 35: 0, 38: 1, 39: 2, 40: 3, 41: 3, 42: 3, 43: 3,
  44: 3, 45: 3, 47: 3, 48: 2, 61: 3, 63: 0, 65: 3, 66: 3, 67: 1, 68: 1, 69: 1, 71: 1, 72: 1, 73: 1,
  74: 0, 75: 1, 76: 1, 77: 1, 83: 1, 86: 1, 97: 2, 98: 1, 99: 1, 105: 1, 111: 1, 112: 1, 113: 1,
  114: 1, 117: 2, 118: 1, 119: 4, 121: 1, 126: 1, 127: 1, 128: 1, 129: 1, 130: 1, 131: 1, 140: 1,
  141: 1, 142: 3, 143: 4, 162: 1, 163: 1, 164: 1, 165: 2, 184: 1, 189: 3, 190: 1, 195: 3, 196: 3,
  198: 1, 199: 3, 207: 4, 210: 3, 211: 1, 212: 2, 213: 2, 214: 1, 215: 1, 221: 0, 229: 1, 230: 1,
  231: 1, 232: 1, 233: 1, 234: 1, 235: 3, 244: 1, 252: 2, 261: 1, 271: 1, 273: 4, 274: 2, 275: 2,
  276: 2, 277: 3, 278: 3, 279: 1, 280: 3, 281: 3, 282: 3, 283: 1, 284: 1, 285: 2, 286: 4, 287: 3,
  288: 2, 289: 4, 290: 3, 291: 3, 292: 3, 293: 4, 294: 1, 295: 3, 296: 1, 297: 3, 298: 1, 299: 2,
  300: 3, 301: 3, 302: 4, 303: 2, 304: 2, 305: 2, 306: 2, 307: 2, 308: 2, 309: 3, 310: 2, 311: 2,
  312: 2, 313: 2, 314: 2, 315: 2, 316: 4, 325: 2, 326: 2, 327: 2, 328: 2, 331: 2, 332: 2, 337: 2,
  342: 1, 343: 1, 346: 2, 347: 1, 350: 4, 351: 3, 360: 1, 416: 1, 417: 1, 418: 2, 421: 1, 422: 1,
  423: 2, 449: 2, 450: 2, 464: 2, 480: 2,
};

// ------------------------------------------------------------------ 값 변환 규칙
const f64v = new Float64Array(1);
const u32v = new Uint32Array(f64v.buffer);
const i32v = new Int32Array(f64v.buffer);

function ex2(x) { f64v[0] = x; return ((u32v[1] >>> 20) & 0x7ff) - 1023; }

// 수식 맨 끝 덧셈·뺄셈: 결과가 피연산자보다 2^50 배 이상 작으면 0 (엑셀 실측)
function snapAS(v, a, b) {
  if (v === 0 || !Number.isFinite(v)) return v;
  const m = Math.max(Math.abs(a), Math.abs(b));
  return ex2(m) - ex2(Math.abs(v)) >= 50 ? 0 : v;
}

// 엑셀은 사칙연산을 가수 64비트(80비트 확장 정밀도)로 계산한 뒤 double 로 저장한다(실측: 이중 반올림).
// p = double 로 바로 반올림한 값, err = 정확한 값 - p. 64비트 반올림이 두 double 의 정확한 중간에
// 떨어지고 p 가 홀수이면 짝수 쪽 이웃으로 간다.
export const x87 = { mode: 2, fired: 0 };   // 0 끔, 1 곱셈·나눗셈, 2 사칙연산 모두
function dbl2(p, err) {
  if (err === 0) return p;
  f64v[0] = p;
  if ((u32v[0] & 1) === 0) return p;
  const ex = (u32v[1] >>> 20) & 0x7ff;
  if (ex === 0 || ex === 0x7ff) return p;
  const u = 2 ** (ex - 1075);
  const ae = Math.abs(err);
  if (ae >= u * 0.499755859375 && ae < u * 0.5) { x87.fired++; return err > 0 ? p + u : p - u; }
  return p;
}
const SPLIT = 134217729;
function mulX(a, b) {
  const p = a * b;
  if (x87.mode === 0 || p === 0 || !Number.isFinite(p) || Math.abs(p) > 1e300 || Math.abs(p) < 1e-290) return p;
  let t = SPLIT * a;
  const ah = t - (t - a), al = a - ah;
  t = SPLIT * b;
  const bh = t - (t - b), bl = b - bh;
  return dbl2(p, ((ah * bh - p) + ah * bl + al * bh) + al * bl);
}
function divX(a, b) {
  const q = a / b;
  if (x87.mode === 0 || q === 0 || !Number.isFinite(q) || Math.abs(q) > 1e300 || Math.abs(q) < 1e-290 || Math.abs(b) > 1e300) return q;
  // 나머지 r = a - q*b (정확), 정확한 몫 = q + r/b
  let t = SPLIT * q;
  const qh = t - (t - q), ql = q - qh;
  t = SPLIT * b;
  const bh = t - (t - b), bl = b - bh;
  const p = q * b;
  const e = ((qh * bh - p) + qh * bl + ql * bh) + ql * bl;
  const r = (a - p) - e;
  return dbl2(q, r / b);
}
function addX(a, b) {
  const s = a + b;
  if (x87.mode < 2 || !Number.isFinite(s)) return s;
  const bb = s - a;
  return dbl2(s, (a - (s - bb)) + (b - bb));
}

function round15(x) { return x === 0 ? 0 : Number(x.toPrecision(15)); }

// 비교: 15자리로 반올림한 값끼리 비교 (엑셀 실측)
function numCmp(a, b) {
  if (a === b) return 0;
  const m = Math.max(Math.abs(a), Math.abs(b));
  if (Math.abs(a - b) > m * 1e-13) return a < b ? -1 : 1;
  const x = round15(a), y = round15(b);
  return x === y ? 0 : (x < y ? -1 : 1);
}

export function numToText(x) {
  if (Number.isInteger(x) && Math.abs(x) < 1e15) return String(x);
  if (!Number.isFinite(x)) return '#NUM!';
  const neg = x < 0;
  const e = Math.abs(x).toExponential(14);
  const k = e.indexOf('e');
  let d = (e[0] + e.slice(2, k)).replace(/0+$/, '');
  const ex = parseInt(e.slice(k + 1), 10);
  if (d === '') return '0';
  let out;
  if (ex >= 20 || ex < -20) {
    out = d[0] + (d.length > 1 ? '.' + d.slice(1) : '') + 'E' + (ex < 0 ? '-' : '+') + String(Math.abs(ex)).padStart(2, '0');
  } else if (ex >= d.length - 1) out = d + '0'.repeat(ex - d.length + 1);
  else if (ex >= 0) out = d.slice(0, ex + 1) + '.' + d.slice(ex + 1);
  else out = '0.' + '0'.repeat(-ex - 1) + d;
  return neg ? '-' + out : out;
}

const NUMRE = /^[+-]?(?:\d+(?:\.\d*)?|\.\d+)(?:[eE][+-]?\d+)?$/;
function textToNum(s) {
  let t = s.trim();
  if (t === '') return E.VALUE;
  let pct = false;
  if (t.endsWith('%')) { pct = true; t = t.slice(0, -1).trim(); }
  if (/^[+-]?\d{1,3}(,\d{3})+(\.\d*)?$/.test(t)) t = t.replace(/,/g, '');
  if (!NUMRE.test(t)) return E.VALUE;
  const v = Number(t);
  return pct ? v / 100 : v;
}

function toNum(v) {
  if (typeof v === 'number') return v;
  if (v === null) return 0;
  if (typeof v === 'boolean') return v ? 1 : 0;
  if (typeof v === 'string') return textToNum(v);
  if (v instanceof XErr) return v;
  return E.VALUE;
}

function toStr(v) {
  if (typeof v === 'string') return v;
  if (typeof v === 'number') return numToText(v);
  if (v === null) return '';
  if (typeof v === 'boolean') return v ? 'TRUE' : 'FALSE';
  if (v instanceof XErr) return v;
  return E.VALUE;
}

function toBool(v) {
  if (typeof v === 'boolean') return v;
  if (typeof v === 'number') return v !== 0;
  if (v === null) return false;
  if (typeof v === 'string') {
    const u = v.toUpperCase();
    if (u === 'TRUE') return true;
    if (u === 'FALSE') return false;
    return E.VALUE;
  }
  if (v instanceof XErr) return v;
  return E.VALUE;
}

function blankOf(v) { return typeof v === 'number' ? 0 : typeof v === 'string' ? '' : false; }
function rank(v) { return typeof v === 'number' ? 1 : typeof v === 'string' ? 2 : 3; }

function cmpVals(a, b) {
  if (a instanceof XErr) return a;
  if (b instanceof XErr) return b;
  if (a === null) { if (b === null) return 0; a = blankOf(b); } else if (b === null) b = blankOf(a);
  const ra = rank(a), rb = rank(b);
  if (ra !== rb) return ra < rb ? -1 : 1;
  if (ra === 1) return numCmp(a, b);
  if (ra === 2) {
    if (a === b) return 0;
    const x = a.toLowerCase(), y = b.toLowerCase();
    return x === y ? 0 : (x < y ? -1 : 1);
  }
  return a === b ? 0 : (a ? 1 : -1);
}

// 정수 지수: 제곱-곱셈 (엑셀 POWER 와 같은 결과, 실측)
function xlPow(x, y) {
  if (x === 0 && y === 0) return E.NUM;
  if (x === 0 && y < 0) return E.DIV0;
  let v;
  if (Number.isInteger(y) && Math.abs(y) <= 1024) {
    let n = Math.abs(y), r = 1, b = x;
    while (n > 0) { if (n & 1) r *= b; b *= b; n = Math.floor(n / 2); }
    v = y < 0 ? 1 / r : r;
  } else v = Math.pow(x, y);
  return Number.isFinite(v) ? v : E.NUM;
}

// ROUND: 15자리 십진 표현을 기준으로 0에서 먼 쪽 반올림 (엑셀 실측: ROUND(2.675,2)=2.68)
function decRound(x, n, mode) {
  if (!Number.isFinite(x)) return E.NUM;
  n = Math.trunc(n);
  if (x === 0) return 0;
  const neg = x < 0;
  const e = Math.abs(x).toExponential(14);
  const k = e.indexOf('e');
  const digits = e[0] + e.slice(2, k);
  const ex = parseInt(e.slice(k + 1), 10);
  const keep = ex + 1 + n;
  let r;
  if (keep >= 15) r = Number(digits + 'e' + (ex - 14));
  else if (keep < 0) r = (mode === 1 && /[1-9]/.test(digits)) ? Number('1e' + (-n)) : 0;
  else {
    let kept = BigInt(keep === 0 ? '0' : digits.slice(0, keep));
    const rest = digits.slice(keep);
    if (mode === 0) { if (rest.charCodeAt(0) >= 53) kept += 1n; }       // 반올림
    else if (mode === 1) { if (/[1-9]/.test(rest)) kept += 1n; }        // 올림
    r = Number(kept.toString() + 'e' + (-n));
  }
  return neg ? -r : r;
}

function fin(v) { return Number.isFinite(v) ? v : E.NUM; }

// ------------------------------------------------------------------ 토큰 정규화
const T_NUM = 1, T_STR = 2, T_BOOL = 3, T_ERR = 4, T_REF = 5, T_AREA = 6, T_REFERR = 7, T_OP = 8,
  T_UPLUS = 9, T_UMINUS = 10, T_PCT = 11, T_PAREN = 12, T_MISS = 13, T_FUNC = 14, T_SUM1 = 15,
  T_NAME = 16, T_BAD = 17;

class NormBuf {
  constructor() { this.buf = new Int32Array(4096); this.n = 0; }
  w(v) {
    if (this.n === this.buf.length) { const b = new Int32Array(this.buf.length * 2); b.set(this.buf); this.buf = b; }
    this.buf[this.n++] = v;
  }
}

function signedRow(v) {
  if (v >= 0x80000000) return v - 0x100000000;
  if (v > 0x7ffff) return v - 0x100000;
  return v;
}
function signedCol(v) { return v > 0x1fff ? v - 0x4000 : v; }

function putRef(nb, sheet, row, cl, offs, cr, cc) {
  const col = cl & 0x3fff, cRel = (cl >> 14) & 1, rRel = (cl >> 15) & 1;
  const R = rRel ? (offs ? signedRow(row) : row - cr) : row;
  const C = cRel ? (offs ? signedCol(col) : col - cc) : col;
  nb.w(T_REF); nb.w(sheet); nb.w(R); nb.w(C); nb.w(rRel | (cRel << 1));
}

function putArea(nb, sheet, r1, r2, cl1, cl2, offs, cr, cc) {
  const c1 = cl1 & 0x3fff, c2 = cl2 & 0x3fff;
  let fr1 = (cl1 >> 15) & 1, fc1 = (cl1 >> 14) & 1, fr2 = (cl2 >> 15) & 1, fc2 = (cl2 >> 14) & 1;
  if (r1 === 0 && r2 === 0xfffff) { fr1 = 0; fr2 = 0; }   // 열 전체
  if (c1 === 0 && c2 === 0x3fff) { fc1 = 0; fc2 = 0; }    // 행 전체
  const R1 = fr1 ? (offs ? signedRow(r1) : r1 - cr) : r1;
  const R2 = fr2 ? (offs ? signedRow(r2) : r2 - cr) : r2;
  const C1 = fc1 ? (offs ? signedCol(c1) : c1 - cc) : c1;
  const C2 = fc2 ? (offs ? signedCol(c2) : c2 - cc) : c2;
  nb.w(T_AREA); nb.w(sheet); nb.w(R1); nb.w(C1); nb.w(R2); nb.w(C2);
  nb.w(fr1 | (fc1 << 1) | (fr2 << 2) | (fc2 << 3));
}

function normalize(ce, cr, cc, relmode, wb, nb) {
  nb.n = 0;
  const dv = new DataView(ce.buffer, ce.byteOffset, ce.byteLength);
  const n = ce.length;
  let p = 0;
  while (p < n) {
    const ptg = ce[p];
    const base = ptg < 0x20 ? ptg : ((ptg & 0x1f) | 0x20);
    if (base >= 0x03 && base <= 0x11) { nb.w(T_OP); nb.w(base); p += 1; continue; }
    switch (base) {
      case 0x12: nb.w(T_UPLUS); p += 1; break;
      case 0x13: nb.w(T_UMINUS); p += 1; break;
      case 0x14: nb.w(T_PCT); p += 1; break;
      case 0x15: nb.w(T_PAREN); p += 1; break;
      case 0x16: nb.w(T_MISS); p += 1; break;
      case 0x17: {
        const cch = dv.getUint16(p + 1, true);
        nb.w(T_STR); nb.w(cch);
        for (let i = 0; i < cch; i++) nb.w(dv.getUint16(p + 3 + 2 * i, true));
        p += 3 + 2 * cch;
        break;
      }
      case 0x19: {
        const at = ce[p + 1];
        if (at & 0x04) p += 4 + 2 * (dv.getUint16(p + 2, true) + 1);
        else { if (at & 0x10) nb.w(T_SUM1); p += 4; }
        break;
      }
      case 0x1c: nb.w(T_ERR); nb.w(ce[p + 1]); p += 2; break;
      case 0x1d: nb.w(T_BOOL); nb.w(ce[p + 1] ? 1 : 0); p += 2; break;
      case 0x1e: f64v[0] = dv.getUint16(p + 1, true); nb.w(T_NUM); nb.w(i32v[0]); nb.w(i32v[1]); p += 3; break;
      case 0x1f: nb.w(T_NUM); nb.w(dv.getInt32(p + 1, true)); nb.w(dv.getInt32(p + 5, true)); p += 9; break;
      case 0x21: {
        const fid = dv.getUint16(p + 1, true);
        const argc = FARGC[fid];
        if (argc === undefined) { nb.w(T_BAD); nb.w(10000 + fid); return false; }
        nb.w(T_FUNC); nb.w(fid); nb.w(argc); p += 3;
        break;
      }
      case 0x22: nb.w(T_FUNC); nb.w(dv.getUint16(p + 2, true) & 0x7fff); nb.w(ce[p + 1] & 0x7f); p += 4; break;
      case 0x23: nb.w(T_NAME); nb.w(dv.getUint32(p + 1, true)); p += 5; break;
      case 0x24: case 0x2c:
        putRef(nb, -1, dv.getUint32(p + 1, true), dv.getUint16(p + 5, true), base === 0x2c || relmode, cr, cc);
        p += 7; break;
      case 0x25: case 0x2d:
        putArea(nb, -1, dv.getUint32(p + 1, true), dv.getUint32(p + 5, true), dv.getUint16(p + 9, true),
          dv.getUint16(p + 11, true), base === 0x2d || relmode, cr, cc);
        p += 13; break;
      case 0x26: case 0x27: case 0x28: p += 7; break;
      case 0x29: p += 3; break;
      case 0x2a: nb.w(T_REFERR); p += 7; break;
      case 0x2b: nb.w(T_REFERR); p += 13; break;
      case 0x3a: {
        const s = wb.xtiSheet(dv.getUint16(p + 1, true));
        if (s === -2) nb.w(T_REFERR);
        else putRef(nb, s, dv.getUint32(p + 3, true), dv.getUint16(p + 7, true), relmode, cr, cc);
        p += 9; break;
      }
      case 0x3b: {
        const s = wb.xtiSheet(dv.getUint16(p + 1, true));
        if (s === -2) nb.w(T_REFERR);
        else putArea(nb, s, dv.getUint32(p + 3, true), dv.getUint32(p + 7, true), dv.getUint16(p + 11, true),
          dv.getUint16(p + 13, true), relmode, cr, cc);
        p += 15; break;
      }
      case 0x3c: nb.w(T_REFERR); p += 9; break;
      case 0x3d: nb.w(T_REFERR); p += 15; break;
      default: nb.w(T_BAD); nb.w(ptg); return false;
    }
  }
  return true;
}

function hashBuf(b, n) {
  let h = 0x811c9dc5 ^ n;
  for (let i = 0; i < n; i++) { h ^= b[i]; h = Math.imul(h, 16777619); h ^= h >>> 15; }
  return h;
}

// ------------------------------------------------------------------ 구문 나무
const K_NUM = 1, K_STR = 2, K_BOOL = 3, K_ERR = 4, K_REF = 5, K_AREA = 6, K_REFERR = 7, K_BIN = 8,
  K_UPLUS = 9, K_UMINUS = 10, K_PCT = 11, K_PAREN = 12, K_MISS = 13, K_FN = 14, K_BAD = 15;

function buildAst(b) {
  const st = [];
  let i = 0;
  const n = b.length;
  while (i < n) {
    switch (b[i]) {
      case T_NUM: i32v[0] = b[i + 1]; i32v[1] = b[i + 2]; st.push({ k: K_NUM, v: f64v[0] }); i += 3; break;
      case T_STR: {
        const len = b[i + 1];
        let s = '';
        for (let j = 0; j < len; j++) s += String.fromCharCode(b[i + 2 + j]);
        st.push({ k: K_STR, v: s }); i += 2 + len; break;
      }
      case T_BOOL: st.push({ k: K_BOOL, v: b[i + 1] === 1 }); i += 2; break;
      case T_ERR: st.push({ k: K_ERR, v: ERR_CODE[b[i + 1]] || E.NA }); i += 2; break;
      case T_REF:
        st.push({ k: K_REF, sheet: b[i + 1], row: b[i + 2], col: b[i + 3], f: b[i + 4] }); i += 5; break;
      case T_AREA:
        st.push({ k: K_AREA, sheet: b[i + 1], r1: b[i + 2], c1: b[i + 3], r2: b[i + 4], c2: b[i + 5], f: b[i + 6] });
        i += 7; break;
      case T_REFERR: st.push({ k: K_REFERR }); i += 1; break;
      case T_OP: {
        const y = st.pop(), x = st.pop();
        if (!x || !y) return null;
        st.push({ k: K_BIN, op: b[i + 1], a: x, b: y }); i += 2; break;
      }
      case T_UPLUS: case T_UMINUS: case T_PCT: case T_PAREN: {
        const a = st.pop();
        if (!a) return null;
        const k = b[i] === T_UPLUS ? K_UPLUS : b[i] === T_UMINUS ? K_UMINUS : b[i] === T_PCT ? K_PCT : K_PAREN;
        st.push({ k, a }); i += 1; break;
      }
      case T_MISS: st.push({ k: K_MISS }); i += 1; break;
      case T_FUNC: {
        const fid = b[i + 1], argc = b[i + 2];
        if (st.length < argc) return null;
        const args = st.splice(st.length - argc, argc);
        st.push({ k: K_FN, fid, args }); i += 3; break;
      }
      case T_SUM1: {
        const a = st.pop();
        if (!a) return null;
        st.push({ k: K_FN, fid: 4, args: [a] }); i += 1; break;
      }
      case T_NAME: st.push({ k: K_BAD, why: 'name' }); i += 2; break;
      default: return null;
    }
  }
  return st.length === 1 ? st[0] : null;
}

// ------------------------------------------------------------------ 통합 문서
const V = 0, R = 1;   // 값이 필요한 자리 / 참조도 받는 자리

export class Workbook {
  constructor(raw) {
    this.sheets = raw.sheets;
    this.strs = raw.strs;
    this.sups = raw.sups;
    this.xti = raw.xti;
    this.gen = 1;
    this.dep = false;
    this.idx = new Map();
    this.warn = new Set();
    this.byName = new Map(this.sheets.map((s) => [s.name, s]));
    this.patterns = 0;
    this.compileAll();
  }

  sheet(name) { return this.byName.get(name) || null; }

  xtiSheet(i) {
    const x = this.xti[i];
    if (!x || this.sups[x[0]] !== 'self') return -2;
    if (x[1] === -2) return -1;
    if (x[1] < 0 || x[1] !== x[2] || x[1] >= this.sheets.length) return -2;
    return x[1];
  }

  compileAll() {
    const cache = new Map();
    const nb = new NormBuf();
    for (const sh of this.sheets) {
      const nf = sh.fRaw.length;
      sh.fcomp = new Array(nf);
      sh.fval = new Array(nf);
      sh.fgen = new Int32Array(nf);
      sh.fdep = new Uint8Array(nf);
      sh.fbusy = new Uint8Array(nf);
      for (let fi = 0; fi < nf; fi++) {
        const f = sh.fRaw[fi];
        let ce = f.ce, relmode = false;
        if (ce.length === 5 && ce[0] === 0x01) {
          const mr = ce[1] | (ce[2] << 8) | (ce[3] << 16) | (ce[4] << 24);
          const mc = f.cb.length >= 4 ? (f.cb[0] | (f.cb[1] << 8) | (f.cb[2] << 16) | (f.cb[3] << 24)) : f.c;
          let body = sh.shared.get(mr * 16384 + mc);
          if (!body) {
            for (const s of sh.shared.values()) {
              if (s.r1 === mr && f.r >= s.r1 && f.r <= s.r2 && f.c >= s.c1 && f.c <= s.c2) { body = s; break; }
            }
          }
          if (body) { ce = body.ce; relmode = true; } else {
            const arr = sh.arrays.get(mr * 16384 + mc);
            if (arr) { ce = arr.ce; this.warn.add('배열 수식'); } else {
              sh.fcomp[fi] = () => E.REF; this.warn.add('공유 수식 본체 없음'); continue;
            }
          }
        }
        sh.fcomp[fi] = this.compileCached(ce, f.r, f.c, relmode, cache, nb);
      }
      sh.fRaw = null;
      sh.shared = null;
      sh.arrays = null;
    }
  }

  compileCached(ce, r, c, relmode, cache, nb) {
    const ok = normalize(ce, r, c, relmode, this, nb);
    const h = hashBuf(nb.buf, nb.n);
    let bucket = cache.get(h);
    if (bucket) {
      outer: for (const e of bucket) {
        if (e.norm.length !== nb.n) continue;
        for (let i = 0; i < nb.n; i++) if (e.norm[i] !== nb.buf[i]) continue outer;
        return e.fn;
      }
    } else cache.set(h, (bucket = []));
    const norm = nb.buf.slice(0, nb.n);
    let fn;
    if (!ok) { fn = () => E.NAME; this.warn.add('지원하지 않는 수식 토큰'); } else {
      const ast = buildAst(norm);
      if (!ast) { fn = () => E.VALUE; this.warn.add('수식 해석 실패'); } else fn = this.compileRoot(ast);
    }
    bucket.push({ norm, fn });
    this.patterns++;
    return fn;
  }

  // ---------------------------------------------------------------- 셀 읽기
  cell(sh, r, c) {
    if (r < 0 || c < 0 || r >= sh.nr || c >= sh.nc) return null;
    const s = r * sh.nc + c;
    switch (sh.typ[s]) {
      case C_EMPTY: if (sh.inp !== null && sh.inp[s] === 1) this.dep = true; return null;
      case C_NUM: if (sh.inp !== null && sh.inp[s] === 1) this.dep = true; return sh.num[s];
      case C_STR: if (sh.inp !== null && sh.inp[s] === 1) this.dep = true; return this.strs[sh.num[s]];
      case C_BOOL: return sh.num[s] !== 0;
      case C_ERR: return ERR_CODE[sh.num[s]] || E.NA;
      default: return this.evalF(sh, sh.num[s], r, c);
    }
  }

  evalF(sh, fi, r, c) {
    const g = sh.fgen[fi];
    if (g !== 0 && (g === this.gen || sh.fdep[fi] === 0)) {
      if (sh.fdep[fi] === 1) this.dep = true;
      return sh.fval[fi];
    }
    if (sh.fbusy[fi] === 1) { this.warn.add('순환 참조'); return 0; }
    const saved = this.dep;
    this.dep = false;
    sh.fbusy[fi] = 1;
    let v;
    try { v = sh.fcomp[fi](sh, r, c); } finally { sh.fbusy[fi] = 0; }
    const d = this.dep;
    sh.fval[fi] = v;
    sh.fgen[fi] = this.gen;
    sh.fdep[fi] = d ? 1 : 0;
    this.dep = saved || d;
    return v;
  }

  isFormula(sh, r, c) {
    return r >= 0 && c >= 0 && r < sh.nr && c < sh.nc && sh.typ[r * sh.nc + c] === 5;
  }

  // 입력 칸: 표시해 두면 그 칸을 읽은 수식은 학생이 바뀔 때마다 다시 계산된다.
  markInput(sh, r, c) {
    sh.ensure(r, c);
    if (sh.inp === null || sh.inp.length !== sh.typ.length) {
      const old = sh.inp;
      sh.inp = new Uint8Array(sh.typ.length);
      if (old) sh.inp.set(old.subarray(0, Math.min(old.length, sh.inp.length)));
    }
    sh.inp[r * sh.nc + c] = 1;
  }

  setInput(sh, r, c, v) {
    const s = r * sh.nc + c;
    if (sh.inp === null || sh.inp[s] !== 1) throw new Error('입력 칸이 아닙니다: ' + sh.name + ' ' + r + ',' + c);
    if (v === null || v === undefined || v === '') { sh.typ[s] = C_EMPTY; sh.num[s] = 0; }
    else if (typeof v === 'number') { sh.typ[s] = C_NUM; sh.num[s] = v; }
    else { this.strs.push(String(v)); sh.typ[s] = C_STR; sh.num[s] = this.strs.length - 1; }
  }

  nextGeneration() { this.gen++; }

  // 1차원 범위의 정확 일치 색인 (값 -> 첫 위치)
  vecIndex(sh, r1, c1, r2, c2) {
    const key = sh.index + ':' + r1 + ':' + c1 + ':' + r2 + ':' + c2;
    const ix = this.idx.get(key);
    if (ix !== undefined && (ix.dep === 0 || ix.gen === this.gen)) {
      if (ix.dep === 1) this.dep = true;
      return ix.map;
    }
    const saved = this.dep;
    this.dep = false;
    const map = new Map();
    const add = (v, pos) => {
      let k;
      if (typeof v === 'number' || typeof v === 'boolean') k = v;
      else if (typeof v === 'string') k = v.toLowerCase();
      else return;
      if (!map.has(k)) map.set(k, pos);
    };
    if (c1 === c2) {
      const re = Math.min(r2, sh.nr - 1);
      for (let r = r1; r <= re; r++) add(this.cell(sh, r, c1), r - r1);
    } else {
      const ce = Math.min(c2, sh.nc - 1);
      for (let c = c1; c <= ce; c++) add(this.cell(sh, r1, c), c - c1);
    }
    const d = this.dep;
    this.idx.set(key, { map, dep: d ? 1 : 0, gen: this.gen });
    this.dep = saved || d;
    return map;
  }

  // 참조 -> 값 (값 자리에 범위가 오면 수식 칸과 같은 행·열을 고른다)
  refValue(ref, r, c) {
    if (ref.r1 === ref.r2 && ref.c1 === ref.c2) return this.cell(ref.sh, ref.r1, ref.c1);
    if (ref.c1 === ref.c2 && r >= ref.r1 && r <= ref.r2) return this.cell(ref.sh, r, ref.c1);
    if (ref.r1 === ref.r2 && c >= ref.c1 && c <= ref.c2) return this.cell(ref.sh, ref.r1, c);
    return E.VALUE;
  }

  // ---------------------------------------------------------------- 컴파일
  compileRoot(ast) {
    const body = this.comp(ast, V, true);
    return (sh, r, c) => {
      const v = body(sh, r, c);
      if (v === null) return 0;
      if (typeof v === 'object' && !(v instanceof XErr)) return E.VALUE;
      return v;
    };
  }

  comp(n, mode, root = false) {
    const wb = this;
    switch (n.k) {
      case K_NUM: { const v = n.v; return () => v; }
      case K_STR: { const v = n.v; return () => v; }
      case K_BOOL: { const v = n.v; return () => v; }
      case K_ERR: { const v = n.v; return () => v; }
      case K_REFERR: return () => E.REF;
      case K_MISS: return () => null;
      case K_BAD: return () => E.NAME;
      case K_REF: {
        const fixed = n.sheet >= 0 ? this.sheets[n.sheet] : null;
        const rr = n.f & 1, cr = (n.f >> 1) & 1, RR = n.row, CC = n.col;
        if (mode === V) {
          if (!rr && !cr) return fixed ? () => wb.cell(fixed, RR, CC) : (sh) => wb.cell(sh, RR, CC);
          return (sh, r, c) => wb.cell(fixed || sh, rr ? r + RR : RR, cr ? c + CC : CC);
        }
        return (sh, r, c) => {
          const y = rr ? r + RR : RR, x = cr ? c + CC : CC;
          return new Ref(fixed || sh, y, x, y, x);
        };
      }
      case K_AREA: {
        const fixed = n.sheet >= 0 ? this.sheets[n.sheet] : null;
        const f = n.f;
        const make = (sh, r, c) => {
          let a = (f & 1) ? r + n.r1 : n.r1, b = (f & 4) ? r + n.r2 : n.r2;
          let x = (f & 2) ? c + n.c1 : n.c1, y = (f & 8) ? c + n.c2 : n.c2;
          if (a > b) { const t = a; a = b; b = t; }
          if (x > y) { const t = x; x = y; y = t; }
          return new Ref(fixed || sh, a, x, b, y);
        };
        if (mode === V) return (sh, r, c) => wb.refValue(make(sh, r, c), r, c);
        return make;
      }
      case K_PAREN: return this.comp(n.a, mode, false);
      case K_UPLUS: return this.comp(n.a, V, false);
      case K_UMINUS: {
        const a = this.comp(n.a, V);
        return (sh, r, c) => { const x = toNum(a(sh, r, c)); return x instanceof XErr ? x : -x; };
      }
      case K_PCT: {
        const a = this.comp(n.a, V);
        return (sh, r, c) => { const x = toNum(a(sh, r, c)); return x instanceof XErr ? x : divX(x, 100); };
      }
      case K_BIN: return this.compBin(n, mode, root);
      case K_FN: return this.compFn(n, mode);
      default: return () => E.VALUE;
    }
  }

  compBin(n, mode, root) {
    const op = n.op;
    if (op === 0x10 || op === 0x11 || op === 0x0f) {
      const a = this.comp(n.a, R), b = this.comp(n.b, R);
      const make = (sh, r, c) => {
        const x = a(sh, r, c), y = b(sh, r, c);
        if (x instanceof XErr) return x;
        if (y instanceof XErr) return y;
        const lx = x instanceof RefList ? x.list : x instanceof Ref ? [x] : null;
        const ly = y instanceof RefList ? y.list : y instanceof Ref ? [y] : null;
        if (!lx || !ly) return E.VALUE;
        if (op === 0x10) return new RefList(lx.concat(ly));
        if (lx.length !== 1 || ly.length !== 1 || lx[0].sh !== ly[0].sh) return E.REF;
        const p = lx[0], q = ly[0];
        if (op === 0x11) {
          return new Ref(p.sh, Math.min(p.r1, q.r1), Math.min(p.c1, q.c1), Math.max(p.r2, q.r2), Math.max(p.c2, q.c2));
        }
        const r1 = Math.max(p.r1, q.r1), r2 = Math.min(p.r2, q.r2), c1 = Math.max(p.c1, q.c1), c2 = Math.min(p.c2, q.c2);
        return (r1 > r2 || c1 > c2) ? E.NULL : new Ref(p.sh, r1, c1, r2, c2);
      };
      if (mode === V) {
        const wb = this;
        return (sh, r, c) => {
          const v = make(sh, r, c);
          return v instanceof Ref ? wb.refValue(v, r, c) : (v instanceof RefList ? E.VALUE : v);
        };
      }
      return make;
    }
    const a = this.comp(n.a, V), b = this.comp(n.b, V);
    switch (op) {
      case 0x03: case 0x04: {
        const sub = op === 0x04;
        return (sh, r, c) => {
          const x = toNum(a(sh, r, c));
          if (x instanceof XErr) return x;
          const y = toNum(b(sh, r, c));
          if (y instanceof XErr) return y;
          const v = addX(x, sub ? -y : y);
          return root ? fin(snapAS(v, x, y)) : fin(v);
        };
      }
      case 0x05: return (sh, r, c) => {
        const x = toNum(a(sh, r, c)); if (x instanceof XErr) return x;
        const y = toNum(b(sh, r, c)); if (y instanceof XErr) return y;
        return fin(mulX(x, y));
      };
      case 0x06: return (sh, r, c) => {
        const x = toNum(a(sh, r, c)); if (x instanceof XErr) return x;
        const y = toNum(b(sh, r, c)); if (y instanceof XErr) return y;
        return y === 0 ? E.DIV0 : fin(divX(x, y));
      };
      case 0x07: return (sh, r, c) => {
        const x = toNum(a(sh, r, c)); if (x instanceof XErr) return x;
        const y = toNum(b(sh, r, c)); if (y instanceof XErr) return y;
        return xlPow(x, y);
      };
      case 0x08: return (sh, r, c) => {
        const x = toStr(a(sh, r, c)); if (x instanceof XErr) return x;
        const y = toStr(b(sh, r, c)); if (y instanceof XErr) return y;
        return x + y;
      };
      default: {
        const t = op;
        return (sh, r, c) => {
          const d = cmpVals(a(sh, r, c), b(sh, r, c));
          if (d instanceof XErr) return d;
          switch (t) {
            case 0x09: return d < 0;
            case 0x0a: return d <= 0;
            case 0x0b: return d === 0;
            case 0x0c: return d >= 0;
            case 0x0d: return d > 0;
            default: return d !== 0;
          }
        };
      }
    }
  }

  // 참조/목록/값에서 숫자를 꺼낸다 (참조 안의 글자·논리값·빈칸은 무시, 오류는 돌려줌)
  eachNum(v, fn, direct = true) {
    if (v instanceof Ref) {
      const sh = v.sh, re = Math.min(v.r2, sh.nr - 1), ce = Math.min(v.c2, sh.nc - 1);
      for (let r = v.r1; r <= re; r++) {
        for (let c = v.c1; c <= ce; c++) {
          const x = this.cell(sh, r, c);
          if (typeof x === 'number') fn(x);
          else if (x instanceof XErr) return x;
        }
      }
      return null;
    }
    if (v instanceof RefList) {
      for (const q of v.list) { const e = this.eachNum(q, fn); if (e) return e; }
      return null;
    }
    if (typeof v === 'number') { fn(v); return null; }
    if (v instanceof XErr) return v;
    if (!direct) return null;
    if (typeof v === 'boolean') { fn(v ? 1 : 0); return null; }
    if (v === null) { fn(0); return null; }
    if (typeof v === 'string') {
      const x = textToNum(v);
      if (x instanceof XErr) return x;
      fn(x);
      return null;
    }
    return E.VALUE;
  }

  eachCell(ref, fn) {
    const sh = ref.sh, re = Math.min(ref.r2, sh.nr - 1), ce = Math.min(ref.c2, sh.nc - 1);
    for (let r = ref.r1; r <= re; r++) for (let c = ref.c1; c <= ce; c++) fn(this.cell(sh, r, c));
  }

  compFn(n, mode) {
    const wb = this;
    const name = FNAME[n.fid];
    const args = n.args;
    const cv = (i) => (i < args.length ? this.comp(args[i], V) : () => null);
    const cr = (i) => (i < args.length ? this.comp(args[i], R) : () => null);
    const has = (i) => i < args.length && args[i].k !== K_MISS;
    const out = (fnRef) => (mode === V
      ? (sh, r, c) => { const v = fnRef(sh, r, c); return v instanceof Ref ? wb.refValue(v, r, c) : (v instanceof RefList ? E.VALUE : v); }
      : fnRef);

    switch (name) {
      case 'IF': {
        const cond = cv(0);
        const t = args.length > 1 ? this.comp(args[1], mode) : () => true;
        const f = args.length > 2 ? this.comp(args[2], mode) : () => false;
        const tMiss = args.length > 1 && args[1].k === K_MISS, fMiss = args.length > 2 && args[2].k === K_MISS;
        return (sh, r, c) => {
          const b = toBool(cond(sh, r, c));
          if (b instanceof XErr) return b;
          if (b) return tMiss ? 0 : t(sh, r, c);
          return fMiss ? 0 : f(sh, r, c);
        };
      }
      case 'IFERROR': {
        const a = this.comp(args[0], mode), b = has(1) ? this.comp(args[1], mode) : () => 0;
        return (sh, r, c) => {
          const v = a(sh, r, c);
          if (v instanceof XErr) return b(sh, r, c);
          if (v instanceof Ref && v.r1 === v.r2 && v.c1 === v.c2 && wb.cell(v.sh, v.r1, v.c1) instanceof XErr) return b(sh, r, c);
          return v;
        };
      }
      case 'CHOOSE': {
        const ix = cv(0);
        const opts = args.slice(1).map((a) => this.comp(a, mode));
        return (sh, r, c) => {
          const i = toNum(ix(sh, r, c));
          if (i instanceof XErr) return i;
          const k = Math.trunc(i);
          if (k < 1 || k > opts.length) return E.VALUE;
          return opts[k - 1](sh, r, c);
        };
      }
      case 'AND': case 'OR': {
        const isAnd = name === 'AND';
        const fs = args.map((_, i) => cr(i));
        return (sh, r, c) => {
          let any = false, acc = isAnd;
          const take = (b) => { any = true; acc = isAnd ? (acc && b) : (acc || b); };
          for (const f of fs) {
            const v = f(sh, r, c);
            if (v instanceof XErr) return v;
            if (v instanceof Ref || v instanceof RefList) {
              const list = v instanceof Ref ? [v] : v.list;
              for (const q of list) {
                let err = null;
                wb.eachCell(q, (x) => {
                  if (err) return;
                  if (typeof x === 'boolean') take(x);
                  else if (typeof x === 'number') take(x !== 0);
                  else if (x instanceof XErr) err = x;
                });
                if (err) return err;
              }
            } else if (typeof v === 'boolean') take(v);
            else if (typeof v === 'number') take(v !== 0);
            else if (typeof v === 'string') {
              const u = v.toUpperCase();
              if (u === 'TRUE') take(true); else if (u === 'FALSE') take(false);
            }
          }
          return any ? acc : E.VALUE;
        };
      }
      case 'NOT': {
        const a = cv(0);
        return (sh, r, c) => { const b = toBool(a(sh, r, c)); return b instanceof XErr ? b : !b; };
      }
      case 'TRUE': return () => true;
      case 'FALSE': return () => false;
      case 'NA': return () => E.NA;
      case 'PI': return () => Math.PI;
      case 'SUM': case 'AVERAGE': case 'MAX': case 'MIN': case 'COUNT': {
        const fs = args.map((_, i) => cr(i));
        return (sh, r, c) => {
          let s = 0, k = 0, mx = -Infinity, mn = Infinity;
          const fn = (x) => { s += x; k++; if (x > mx) mx = x; if (x < mn) mn = x; };
          for (const f of fs) {
            const v = f(sh, r, c);
            if (name === 'COUNT') {
              if (v instanceof Ref || v instanceof RefList) wb.eachNum(v, () => { k++; });
              else if (typeof v === 'number' || typeof v === 'boolean' || (typeof v === 'string' && !(textToNum(v) instanceof XErr))) k++;
              continue;
            }
            const e = wb.eachNum(v, fn);
            if (e) return e;
          }
          switch (name) {
            case 'SUM': return fin(s);
            case 'AVERAGE': return k === 0 ? E.DIV0 : fin(s / k);
            case 'MAX': return k === 0 ? 0 : mx;
            case 'MIN': return k === 0 ? 0 : mn;
            default: return k;
          }
        };
      }
      case 'COUNTA': {
        const fs = args.map((_, i) => cr(i));
        return (sh, r, c) => {
          let k = 0;
          for (const f of fs) {
            const v = f(sh, r, c);
            if (v instanceof Ref || v instanceof RefList) {
              for (const q of (v instanceof Ref ? [v] : v.list)) wb.eachCell(q, (x) => { if (x !== null) k++; });
            } else if (v !== null) k++;
          }
          return k;
        };
      }
      case 'LARGE': case 'SMALL': {
        const a = cr(0), kf = cv(1);
        const big = name === 'LARGE';
        return (sh, r, c) => {
          const arr = [];
          const e = wb.eachNum(a(sh, r, c), (x) => arr.push(x));
          if (e) return e;
          let k = toNum(kf(sh, r, c));
          if (k instanceof XErr) return k;
          k = Math.ceil(k);
          if (k < 1 || k > arr.length) return E.NUM;
          arr.sort((x, y) => (big ? y - x : x - y));
          return arr[k - 1];
        };
      }
      case 'COUNTIFS': case 'COUNTIF': case 'SUMIF': case 'SUMIFS': {
        let ranges, crits, sumR = null;
        if (name === 'SUMIFS') {
          sumR = cr(0);
          ranges = []; crits = [];
          for (let i = 1; i + 1 < args.length + 1; i += 2) { if (i < args.length) { ranges.push(cr(i)); crits.push(cv(i + 1)); } }
        } else if (name === 'SUMIF') {
          ranges = [cr(0)]; crits = [cv(1)]; sumR = has(2) ? cr(2) : cr(0);
        } else {
          ranges = []; crits = [];
          for (let i = 0; i < args.length; i += 2) { ranges.push(cr(i)); crits.push(cv(i + 1)); }
        }
        return (sh, r, c) => {
          const refs = ranges.map((f) => f(sh, r, c));
          for (const q of refs) if (!(q instanceof Ref)) return q instanceof XErr ? q : E.VALUE;
          const h = refs[0].r2 - refs[0].r1 + 1, w = refs[0].c2 - refs[0].c1 + 1;
          for (const q of refs) if (q.r2 - q.r1 + 1 !== h || q.c2 - q.c1 + 1 !== w) return E.VALUE;
          const ms = crits.map((f) => makeCrit(f(sh, r, c)));
          let sref = null;
          if (sumR) {
            sref = sumR(sh, r, c);
            if (!(sref instanceof Ref)) return E.VALUE;
          }
          let lim = 0;
          for (const q of refs) lim = Math.max(lim, Math.min(h, q.sh.nr - q.r1));
          if (sref) lim = Math.max(lim, Math.min(h, sref.sh.nr - sref.r1));
          lim = Math.max(0, lim);
          let cnt = 0, sum = 0;
          for (let i = 0; i < lim; i++) {
            for (let j = 0; j < w; j++) {
              let ok = true;
              for (let k = 0; k < refs.length && ok; k++) ok = ms[k](wb.cell(refs[k].sh, refs[k].r1 + i, refs[k].c1 + j));
              if (!ok) continue;
              cnt++;
              if (sref) {
                const x = wb.cell(sref.sh, sref.r1 + i, sref.c1 + j);
                if (typeof x === 'number') sum += x;
              }
            }
          }
          if (!sref && h > lim && ms.every((m) => m(null))) cnt += (h - lim) * w;
          return sref ? sum : cnt;
        };
      }
      case 'INDEX': {
        const a = cr(0), rf = cv(1), cf = cv(2);
        const colAbsent = args.length < 3, rowMiss = !has(1), colMiss = args.length >= 3 && !has(2);
        return out((sh, r, c) => {
          const ref = a(sh, r, c);
          if (ref instanceof XErr) return ref;
          let rv = rowMiss ? 0 : toNum(rf(sh, r, c));
          if (rv instanceof XErr) return rv;
          let cv2 = colAbsent || colMiss ? 0 : toNum(cf(sh, r, c));
          if (cv2 instanceof XErr) return cv2;
          if (!(ref instanceof Ref)) {
            return (Math.trunc(rv) <= 1 && Math.trunc(cv2) <= 1) ? ref : E.REF;
          }
          const h = ref.r2 - ref.r1 + 1, w = ref.c2 - ref.c1 + 1;
          let rr = Math.trunc(rv), cc = Math.trunc(cv2);
          if (colAbsent) { if (h === 1 && w > 1) { cc = rr; rr = 1; } else if (w === 1) cc = 1; }
          if (rr < 0 || cc < 0 || rr > h || cc > w) return E.REF;
          const y1 = rr === 0 ? ref.r1 : ref.r1 + rr - 1, y2 = rr === 0 ? ref.r2 : y1;
          const x1 = cc === 0 ? ref.c1 : ref.c1 + cc - 1, x2 = cc === 0 ? ref.c2 : x1;
          return new Ref(ref.sh, y1, x1, y2, x2);
        });
      }
      case 'OFFSET': {
        const a = cr(0), rf = cv(1), cf = cv(2), hf = cv(3), wf = cv(4);
        const hAbs = !has(3), wAbs = !has(4);
        return out((sh, r, c) => {
          const ref = a(sh, r, c);
          if (ref instanceof XErr) return ref;
          if (!(ref instanceof Ref)) return E.VALUE;
          const dr = toNum(rf(sh, r, c)); if (dr instanceof XErr) return dr;
          const dc = toNum(cf(sh, r, c)); if (dc instanceof XErr) return dc;
          let h = hAbs ? ref.r2 - ref.r1 + 1 : toNum(hf(sh, r, c)); if (h instanceof XErr) return h;
          let w = wAbs ? ref.c2 - ref.c1 + 1 : toNum(wf(sh, r, c)); if (w instanceof XErr) return w;
          h = Math.trunc(h); w = Math.trunc(w);
          if (h === 0 || w === 0) return E.REF;
          let r1 = ref.r1 + Math.trunc(dr), c1 = ref.c1 + Math.trunc(dc);
          if (h < 0) { r1 += h + 1; h = -h; }
          if (w < 0) { c1 += w + 1; w = -w; }
          if (r1 < 0 || c1 < 0 || r1 + h - 1 > 0xfffff || c1 + w - 1 > 0x3fff) return E.REF;
          return new Ref(ref.sh, r1, c1, r1 + h - 1, c1 + w - 1);
        });
      }
      case 'ROW': case 'COLUMN': {
        const isRow = name === 'ROW';
        if (!args.length || !has(0)) return (sh, r, c) => (isRow ? r + 1 : c + 1);
        const a = cr(0);
        return (sh, r, c) => {
          const v = a(sh, r, c);
          if (v instanceof XErr) return v;
          if (!(v instanceof Ref)) return E.VALUE;
          return isRow ? v.r1 + 1 : v.c1 + 1;
        };
      }
      case 'MATCH': {
        const lf = cv(0), a = cr(1), tf = cv(2), tAbs = !has(2);
        return (sh, r, c) => {
          let lv = lf(sh, r, c);
          if (lv instanceof XErr) return lv;
          if (lv === null) lv = 0;
          const ref = a(sh, r, c);
          if (ref instanceof XErr) return ref;
          if (!(ref instanceof Ref) || (ref.r1 !== ref.r2 && ref.c1 !== ref.c2)) return E.NA;
          let t = 1;
          if (!tAbs) { const x = toNum(tf(sh, r, c)); if (x instanceof XErr) return x; t = Math.sign(Math.trunc(x)); }
          const byRow = ref.r1 === ref.r2 && ref.c1 !== ref.c2;
          if (t === 0) {
            const pos = wb.exactPos(ref, byRow, lv);
            return pos < 0 ? E.NA : pos + 1;
          }
          return wb.approxPos(ref, byRow, lv, t);
        };
      }
      case 'VLOOKUP': case 'HLOOKUP': {
        const isV = name === 'VLOOKUP';
        const lf = cv(0), a = cr(1), kf = cv(2), rf = cv(3), rAbs = args.length < 4;
        return (sh, r, c) => {
          let lv = lf(sh, r, c);
          if (lv instanceof XErr) return lv;
          if (lv === null) lv = 0;
          const ref = a(sh, r, c);
          if (ref instanceof XErr) return ref;
          if (!(ref instanceof Ref)) return E.NA;
          let k = toNum(kf(sh, r, c));
          if (k instanceof XErr) return k;
          k = Math.trunc(k);
          if (k < 1) return E.VALUE;
          if (k > (isV ? ref.c2 - ref.c1 + 1 : ref.r2 - ref.r1 + 1)) return E.REF;
          let exact = false;
          if (!rAbs) { const b = toBool(rf(sh, r, c)); if (b instanceof XErr) return b; exact = !b; }
          const vec = isV ? new Ref(ref.sh, ref.r1, ref.c1, ref.r2, ref.c1) : new Ref(ref.sh, ref.r1, ref.c1, ref.r1, ref.c2);
          let pos;
          if (exact) pos = wb.exactPos(vec, !isV, lv);
          else { const p = wb.approxPos(vec, !isV, lv, 1); pos = p instanceof XErr ? -1 : p - 1; }
          if (pos < 0) return E.NA;
          return isV ? wb.cell(ref.sh, ref.r1 + pos, ref.c1 + k - 1) : wb.cell(ref.sh, ref.r1 + k - 1, ref.c1 + pos);
        };
      }
      case 'CONCATENATE': {
        const fs = args.map((_, i) => cv(i));
        return (sh, r, c) => {
          let s = '';
          for (const f of fs) { const x = toStr(f(sh, r, c)); if (x instanceof XErr) return x; s += x; }
          return s;
        };
      }
      case 'FIND': {
        const ff = cv(0), wf = cv(1), sf = cv(2), sAbs = !has(2);
        return (sh, r, c) => {
          const f = toStr(ff(sh, r, c)); if (f instanceof XErr) return f;
          const w = toStr(wf(sh, r, c)); if (w instanceof XErr) return w;
          let s = 1;
          if (!sAbs) { s = toNum(sf(sh, r, c)); if (s instanceof XErr) return s; s = Math.trunc(s); }
          if (s < 1 || s > w.length + 1) return E.VALUE;
          const i = w.indexOf(f, s - 1);
          return i < 0 ? E.VALUE : i + 1;
        };
      }
      case 'MID': {
        const tf = cv(0), sf = cv(1), nf = cv(2);
        return (sh, r, c) => {
          const t = toStr(tf(sh, r, c)); if (t instanceof XErr) return t;
          let s = toNum(sf(sh, r, c)); if (s instanceof XErr) return s;
          let k = toNum(nf(sh, r, c)); if (k instanceof XErr) return k;
          s = Math.trunc(s); k = Math.trunc(k);
          if (s < 1 || k < 0) return E.VALUE;
          return t.substr(s - 1, k);
        };
      }
      case 'LEFT': case 'RIGHT': {
        const tf = cv(0), nf = cv(1), nAbs = !has(1);
        return (sh, r, c) => {
          const t = toStr(tf(sh, r, c)); if (t instanceof XErr) return t;
          let k = 1;
          if (!nAbs) { k = toNum(nf(sh, r, c)); if (k instanceof XErr) return k; k = Math.trunc(k); }
          if (k < 0) return E.VALUE;
          return name === 'LEFT' ? t.slice(0, k) : (k === 0 ? '' : t.slice(-k));
        };
      }
      case 'LEN': case 'TRIM': case 'UPPER': case 'LOWER': {
        const tf = cv(0);
        return (sh, r, c) => {
          const t = toStr(tf(sh, r, c)); if (t instanceof XErr) return t;
          if (name === 'LEN') return t.length;
          if (name === 'TRIM') return t.replace(/ +/g, ' ').trim();
          return name === 'UPPER' ? t.toUpperCase() : t.toLowerCase();
        };
      }
      case 'EXACT': {
        const a = cv(0), b = cv(1);
        return (sh, r, c) => {
          const x = toStr(a(sh, r, c)); if (x instanceof XErr) return x;
          const y = toStr(b(sh, r, c)); if (y instanceof XErr) return y;
          return x === y;
        };
      }
      case 'SUBSTITUTE': {
        const tf = cv(0), of = cv(1), nf = cv(2), inf = cv(3), iAbs = !has(3);
        return (sh, r, c) => {
          const t = toStr(tf(sh, r, c)); if (t instanceof XErr) return t;
          const o = toStr(of(sh, r, c)); if (o instanceof XErr) return o;
          const nw = toStr(nf(sh, r, c)); if (nw instanceof XErr) return nw;
          if (o === '') return t;
          if (iAbs) return t.split(o).join(nw);
          let k = toNum(inf(sh, r, c)); if (k instanceof XErr) return k;
          k = Math.trunc(k);
          if (k < 1) return E.VALUE;
          let pos = -1;
          for (let i = 0; i < k; i++) { pos = t.indexOf(o, pos + 1); if (pos < 0) return t; }
          return t.slice(0, pos) + nw + t.slice(pos + o.length);
        };
      }
      case 'VALUE': case 'N': {
        const a = cv(0);
        return (sh, r, c) => {
          const v = a(sh, r, c);
          if (name === 'N') return typeof v === 'number' ? v : typeof v === 'boolean' ? (v ? 1 : 0) : (v instanceof XErr ? v : 0);
          return toNum(v);
        };
      }
      case 'ROUND': case 'ROUNDUP': case 'ROUNDDOWN': {
        const a = cv(0), b = cv(1);
        const m = name === 'ROUND' ? 0 : name === 'ROUNDUP' ? 1 : 2;
        return (sh, r, c) => {
          const x = toNum(a(sh, r, c)); if (x instanceof XErr) return x;
          const d = toNum(b(sh, r, c)); if (d instanceof XErr) return d;
          return decRound(x, d, m);
        };
      }
      case 'TRUNC': {
        const a = cv(0), b = cv(1), bAbs = !has(1);
        return (sh, r, c) => {
          const x = toNum(a(sh, r, c)); if (x instanceof XErr) return x;
          let d = 0;
          if (!bAbs) { d = toNum(b(sh, r, c)); if (d instanceof XErr) return d; }
          return decRound(x, d, 2);
        };
      }
      case 'POWER': {
        const a = cv(0), b = cv(1);
        return (sh, r, c) => {
          const x = toNum(a(sh, r, c)); if (x instanceof XErr) return x;
          const y = toNum(b(sh, r, c)); if (y instanceof XErr) return y;
          return xlPow(x, y);
        };
      }
      case 'ABS': case 'INT': case 'SIGN': case 'SQRT': {
        const a = cv(0);
        return (sh, r, c) => {
          const x = toNum(a(sh, r, c)); if (x instanceof XErr) return x;
          if (name === 'ABS') return Math.abs(x);
          if (name === 'INT') return Math.floor(x);
          if (name === 'SIGN') return Math.sign(x);
          return x < 0 ? E.NUM : Math.sqrt(x);
        };
      }
      case 'MOD': {
        const a = cv(0), b = cv(1);
        return (sh, r, c) => {
          const x = toNum(a(sh, r, c)); if (x instanceof XErr) return x;
          const y = toNum(b(sh, r, c)); if (y instanceof XErr) return y;
          if (y === 0) return E.DIV0;
          return fin(x - y * Math.floor(x / y));
        };
      }
      case 'ISERROR': case 'ISERR': case 'ISNA': case 'ISNUMBER': case 'ISTEXT': case 'ISLOGICAL': case 'ISBLANK': {
        const a = name === 'ISBLANK' ? cr(0) : cv(0);
        return (sh, r, c) => {
          let v = a(sh, r, c);
          if (name === 'ISBLANK') {
            if (v instanceof Ref) return v.r1 === v.r2 && v.c1 === v.c2 && wb.cell(v.sh, v.r1, v.c1) === null;
            return v === null;
          }
          switch (name) {
            case 'ISERROR': return v instanceof XErr;
            case 'ISERR': return v instanceof XErr && v !== E.NA;
            case 'ISNA': return v === E.NA;
            case 'ISNUMBER': return typeof v === 'number';
            case 'ISTEXT': return typeof v === 'string';
            default: return typeof v === 'boolean';
          }
        };
      }
      default:
        this.warn.add('지원하지 않는 함수: ' + (name || '#' + n.fid));
        return () => E.NAME;
    }
  }

  // 정확 일치 위치 (0부터), 없으면 -1
  exactPos(ref, byRow, lv) {
    if (typeof lv === 'string' && /[*?~]/.test(lv)) {
      const re = wildRe(lv);
      const sh = ref.sh;
      const len = byRow ? Math.min(ref.c2, sh.nc - 1) - ref.c1 + 1 : Math.min(ref.r2, sh.nr - 1) - ref.r1 + 1;
      for (let i = 0; i < len; i++) {
        const v = byRow ? this.cell(sh, ref.r1, ref.c1 + i) : this.cell(sh, ref.r1 + i, ref.c1);
        if (typeof v === 'string' && re.test(v)) return i;
      }
      return -1;
    }
    const map = byRow ? this.vecIndex(ref.sh, ref.r1, ref.c1, ref.r1, ref.c2) : this.vecIndex(ref.sh, ref.r1, ref.c1, ref.r2, ref.c1);
    const k = typeof lv === 'string' ? lv.toLowerCase() : lv;
    const p = map.get(k);
    return p === undefined ? -1 : p;
  }

  // 근사 일치: t=-1 내림차순(크거나 같은 것 중 가장 작은 값), t=1 오름차순. 위에서부터 차례로 찾는다(엑셀 실측).
  approxPos(ref, byRow, lv, t) {
    const sh = ref.sh;
    const len = byRow ? Math.min(ref.c2, sh.nc - 1) - ref.c1 + 1 : Math.min(ref.r2, sh.nr - 1) - ref.r1 + 1;
    const ty = typeof lv;
    let cand = -1;
    for (let i = 0; i < len; i++) {
      const v = byRow ? this.cell(sh, ref.r1, ref.c1 + i) : this.cell(sh, ref.r1 + i, ref.c1);
      if (typeof v !== ty) continue;
      let d;
      if (ty === 'number') d = v === lv ? 0 : (v > lv ? 1 : -1);
      else if (ty === 'string') { const a = v.toLowerCase(), b = lv.toLowerCase(); d = a === b ? 0 : (a > b ? 1 : -1); }
      else d = v === lv ? 0 : (v ? 1 : -1);
      if (t < 0) {
        if (d > 0) { cand = i; continue; }
        if (d === 0) return i + 1;
        break;
      } else {
        if (d <= 0) { cand = i; continue; }
        break;
      }
    }
    return cand >= 0 ? cand + 1 : E.NA;
  }
}

function wildRe(p) {
  let s = '';
  for (let i = 0; i < p.length; i++) {
    const ch = p[i];
    if (ch === '~' && i + 1 < p.length && '*?~'.includes(p[i + 1])) { s += '\\' + p[++i]; continue; }
    if (ch === '*') s += '[\\s\\S]*';
    else if (ch === '?') s += '[\\s\\S]';
    else s += ch.replace(/[.+^${}()|[\]\\]/g, '\\$&');
  }
  return new RegExp('^' + s + '$', 'i');
}

function makeCrit(cv) {
  if (cv instanceof XErr) return (v) => v instanceof XErr && v.s === cv.s;
  if (typeof cv === 'number') return (v) => (typeof v === 'number' && numCmp(v, cv) === 0)
    || (typeof v === 'string' && (() => { const x = textToNum(v); return typeof x === 'number' && numCmp(x, cv) === 0; })());
  if (typeof cv === 'boolean') return (v) => v === cv;
  if (cv === null) return (v) => v === 0;
  const m = /^(<=|>=|<>|=|<|>)?([\s\S]*)$/.exec(cv);
  const op = m[1] || '=';
  const rest = m[2];
  if (rest === '') {
    if (op === '=') return (v) => v === null || v === '';
    if (op === '<>') return (v) => !(v === null || v === '');
    return () => false;
  }
  const num = textToNum(rest);
  if (typeof num === 'number') {
    const eq = (v) => (typeof v === 'number' && numCmp(v, num) === 0)
      || (typeof v === 'string' && (() => { const x = textToNum(v); return typeof x === 'number' && numCmp(x, num) === 0; })());
    switch (op) {
      case '=': return eq;
      case '<>': return (v) => !eq(v);
      case '<': return (v) => typeof v === 'number' && numCmp(v, num) < 0;
      case '<=': return (v) => typeof v === 'number' && numCmp(v, num) <= 0;
      case '>': return (v) => typeof v === 'number' && numCmp(v, num) > 0;
      default: return (v) => typeof v === 'number' && numCmp(v, num) >= 0;
    }
  }
  const up = rest.toUpperCase();
  if (up === 'TRUE' || up === 'FALSE') {
    const b = up === 'TRUE';
    if (op === '=') return (v) => v === b;
    if (op === '<>') return (v) => v !== b;
  }
  const re = wildRe(rest);
  const low = rest.toLowerCase();
  switch (op) {
    case '=': return (v) => typeof v === 'string' && re.test(v);
    case '<>': return (v) => !(typeof v === 'string' && re.test(v));
    case '<': return (v) => typeof v === 'string' && v.toLowerCase() < low;
    case '<=': return (v) => typeof v === 'string' && v.toLowerCase() <= low;
    case '>': return (v) => typeof v === 'string' && v.toLowerCase() > low;
    default: return (v) => typeof v === 'string' && v.toLowerCase() >= low;
  }
}

// 대학이 알린 정시 모집인원 표(수시 이월 포함)를 읽어 분석기의 모집단위와 짝짓는다.
//   표(격자) → 머리글에서 군·전형 찾기 → 수능 일반전형 인원 뽑기 → 모집단위 이름 맞추기
// 엑셀과 PDF 를 같은 격자 모양으로 바꾼 뒤 같은 규칙으로 읽는다: rows[줄][칸] = { t, r0, r1, c0, c1 } (병합한 칸은 같은 것을 가리킨다)
import { readSheets } from './students.js';

const flat = (s) => String(s ?? '').normalize('NFKC').replace(/\s+/g, '');

export async function readXlsxGrids(bytes) {
  const grids = [], texts = [];
  for (const { name, hidden, rows, merges } of await readSheets(bytes)) {
    if (hidden || !rows.size) continue;
    const nr = Math.min(Math.max(...rows.keys()) + 1, 5000);
    const nc = Math.min(Math.max(...[...rows.values()].map((r) => r.length)), 200);
    const g = Array.from({ length: nr }, (_, r) => Array.from({ length: nc }, (_, c) => ({ t: String(rows.get(r)?.[c] ?? ''), r0: r, r1: r, c0: c, c1: c })));
    for (const m of merges) {
      if (m.r1 >= nr || m.c1 >= nc) continue;
      const e = { ...g[m.r1][m.c1], r1: Math.min(m.r2, nr - 1), c1: Math.min(m.c2, nc - 1) };
      for (let r = m.r1; r <= e.r1; r++) for (let c = m.c1; c <= e.c1; c++) g[r][c] = e;
    }
    grids.push({ rows: g, nc, name });
    texts.push(name, ...g.map((r) => [...new Set(r)].map((e) => e.t).filter(Boolean).join(' ')));
  }
  if (!grids.length) throw new Error('엑셀에서 표를 찾지 못했습니다.');
  return { grids, text: texts.join('\n') };
}

// ------------------------------------------------------------------ 표 읽기
const NAME_HEAD = [/^모집단위(명|\(.*\))?$/, /^(모집)?(학과|학부|학부\(과\)|학과\(부\)|학부[·/,]?학과|학과[·/,]?학부|학부[·/]?전공|학과[·/]?전공)(명|\(전공\))?$/, /^(세부)?전공(명)?$/];
const TOTAL = /^(총계|합계|총합계|총합|계|전체)$/;
const SUBTOTAL = /^(소계|총계|합계|총합계|총합|계|전체|[가-힣]{0,8}소계)$/;
// 수능 일반전형이 아닌 칸
const OTHER = /농어촌|농산어촌|기회균|고른기회|특성화|실기|실적|교과|종합|특수교육|지역|재직|만학|성인|재외|북한|이탈|저소득|기초생활|차상위|계약|외국인|서해|국가보훈|군위탁|정원외|입학정원|경쟁률|비고|지원자|요강|당초|변경전|기존/;
const CARRY = /^(수시)?(이월|미충원|미등록)(이월)?(인원|인원수)?$/;
const FINAL = /최종|이월(인원)?포함|이월후|변경후|확정/;
const GUN = /(?:^|[^가-힣])([가나다])군|^([가나다])$/;
const gunOf = (t) => { const m = GUN.exec(t); return m ? m[1] || m[2] : null; };

// 칸의 인원: 숫자면 그 값, 비었거나 '*'(이월되면 모집)이면 0, 다른 글이면 null
function countOf(t) {
  const s = flat(t).replace(/,/g, '').replace(/명$/, '');
  if (s === '' || /^[*★☆※\-–—.·○]+$/.test(s)) return 0;
  return /^\d{1,4}$/.test(s) ? Number(s) : null;
}

function headerOf(grid) {
  const { rows, nc } = grid;
  for (const re of NAME_HEAD) {
    for (let r = 0; r < Math.min(rows.length, 40); r++) for (let c = 0; c < nc; c++) {
      const e = rows[r][c];
      if (e.r0 !== r || e.c0 !== c || !re.test(flat(e.t))) continue;
      let bot = e.r1;
      // 이름 머리글이 병합되지 않은 표: 이름 칸이 비고 숫자가 없는 줄까지 머리글
      while (bot + 1 < rows.length && !flat(rows[bot + 1][c].t) && rows[bot + 1].some((x) => flat(x.t)) && !rows[bot + 1].some((x) => /^\d+$/.test(flat(x.t)))) bot++;
      let top = r;
      while (top > 0 && rows[top - 1].some((x) => x.c1 - x.c0 + 1 < nc * 0.6 && (gunOf(flat(x.t)) || /수능|학생부|전형|정시|수시/.test(flat(x.t))))) top--;
      return { top, bot, nameC: c, nameEnd: e.c1 };
    }
  }
  return null;
}

// 격자들 → { cols: [{ key, gun, label, on, score }], tables }
export function analyze(grids, knownUniv = () => null) {
  const cols = new Map();
  const tables = [];
  let prev = null;
  for (const g of grids) {
    let h = headerOf(g);
    if (!h) {                                            // 머리글을 되풀이하지 않은 다음 쪽
      if (!prev || prev.nc !== g.nc) continue;
      h = { ...prev.h, top: 0, bot: -1 };
    }
    const src = h.bot < 0 ? prev.g : g, hh = h.bot < 0 ? prev.h : h;
    const body = [];
    for (let r = h.bot + 1; r < g.rows.length; r++) {
      const nm = flat(g.rows[r][h.nameC].t);
      if (NAME_HEAD.some((re) => re.test(nm))) continue;
      body.push(r);
    }
    const T = { g, h, body, cols: [], gunC: -1, typeC: -1, univC: -1 };
    for (let c = 0; c < g.nc; c++) {
      if (c >= h.nameC && c <= h.nameEnd) continue;
      const path = [];
      for (let r = hh.top; r <= hh.bot; r++) { const e = src.rows[r][c]; const t = e.t.normalize('NFKC').replace(/\s*\n\s*/g, '').trim(); if (t && e.c1 - e.c0 + 1 < g.nc * 0.95 && !path.includes(t)) path.push(t); }
      const label = path.join(' '), leaf = flat(path[path.length - 1] || ''), all = path.map(flat);
      const cells = body.map((r) => g.rows[r][c]).filter((e) => e.c0 === c);
      const texts = cells.map((e) => flat(e.t)).filter(Boolean);
      if (texts.length && texts.filter((t) => knownUniv(t)).length > texts.length * 0.6) { T.univC = c; continue; }
      if (/^(모집)?군(별)?$/.test(leaf) && texts.some((t) => gunOf(t))) { T.gunC = c; continue; }
      if (/전형(명|유형|구분)?$/.test(leaf) && texts.length && texts.filter((t) => countOf(t) === null).length > texts.length * 0.6) { T.typeC = c; continue; }
      if (!texts.some((t) => countOf(t) !== null) || texts.filter((t) => countOf(t) === null).length > texts.length * 0.3) continue;
      const gun = all.map(gunOf).find(Boolean) || null;
      if (!gun && !/인원|명|계$|최종|이월|정시|수능|일반/.test(all.join(' '))) continue;      // 순번 같은 칸
      const joined = all.join(' ');
      let score = 0;
      if (OTHER.test(joined.replace(/이월(인원)?포함/g, ''))) score = -1;
      else if (CARRY.test(leaf)) score = -1;
      else if (gun && /^(총계|소계|합계|계)$/.test(leaf)) score = 1;
      else score = 2 + (/수능/.test(joined) ? 2 : 0) + (/일반/.test(joined) ? 1 : 0) + (FINAL.test(joined) ? 3 : 0) + (!gun && /^(총계|합계|계)$/.test(leaf) ? 1 : 0);
      if (!gun && /^정원$/.test(leaf)) score = -1;
      const key = `${gun || ''}|${flat(label)}`;
      T.cols.push({ c, key, gun });
      if (!cols.has(key)) cols.set(key, { key, gun, label: label || '인원', score, on: false });
    }
    if (T.cols.length) { tables.push(T); prev = { g: src, h: hh, nc: g.nc }; }
  }
  const list = [...cols.values()];
  for (const gun of [null, '가', '나', '다']) {
    const best = list.filter((x) => x.gun === gun && x.score > 0).sort((a, b) => b.score - a.score)[0];
    if (best && (gun || !list.some((x) => x.on || (x.gun && x.score > 0)))) best.on = true;
  }
  return { cols: list, tables };
}

// 학과 이름 다듬기: 'ABEEK', '교직', '…교육인증평가' 같은 덧말과 세부 전공 줄을 뺀다
export function cleanName(t) {
  let s = String(t).normalize('NFKC').split(/\n\s*[-·•▪∙]\s*/)[0].replace(/\n/g, '').replace(/ABEEK|\[교직\]|\(교직\)|[★☆※*]/g, '').trim();
  s = s.replace(/^(.*?(?:학과|학부|계열|전공|과)(?:\([^)]*\))?)(?:교직|[가-힣]{2,4}교육인증(?:평가)?|\s)+$/, '$1');
  return s.trim();
}

// 고른 칸(keys)의 인원 뽑기 → { entries: [{ name, univ, gun, n, group }], sums: { 군: { sum, total } }, bad }
export function extract({ tables }, keys) {
  const entries = [], sums = {}, bad = [];
  let partial = false;                                   // 전형이 줄로 나뉜 표에서 뺀 줄이 있으면 총계와 견줄 수 없다
  for (const T of tables) {
    const { g, h, body } = T;
    const cols = T.cols.filter((x) => keys.has(x.key));
    const nameAt = (r) => g.rows[r][h.nameC];
    const labels = (r) => { const s = []; for (let c = 0; c <= h.nameEnd; c++) if (c !== T.univC) s.push(flat(g.rows[r][c].t)); return s; };
    const collegeAt = (r, r2) => { for (let c = h.nameC - 1; c >= 0; c--) { const e = g.rows[r][c]; if (e.t && e.r0 <= r && e.r1 >= r2 && /대학$|학부$|계열$/.test(flat(e.t))) return flat(e.t); } return ''; };
    const seen = new Set(), named = new Set(), used = new Set();
    for (const r of body) {
      const ls = labels(r);
      const isTotal = ls.some((t) => TOTAL.test(t));
      if (isTotal || ls.some((t) => SUBTOTAL.test(t))) {
        if (isTotal) for (const x of cols) { const v = countOf(g.rows[r][x.c].t); if (v !== null) (sums[x.gun || ''] ||= { sum: 0, total: null, byKey: {} }).byKey[x.key] = v; }
        continue;
      }
      const nm = nameAt(r);
      if (!flat(nm.t)) continue;
      if (/^※|추후변동|바랍니다/.test(flat(nm.t)) || nm.t.length > 90) continue;
      if (T.typeC >= 0) { const t = flat(g.rows[r][T.typeC].t); if (t && OTHER.test(t)) { partial = true; continue; } }
      named.add(nm);
      const univ = T.univC >= 0 ? flat(g.rows[r][T.univC].t) : '';
      for (const x of cols) {
        const e = g.rows[r][x.c];
        if (seen.has(e)) continue;
        seen.add(e);
        const gun = x.gun || (T.gunC >= 0 ? gunOf(flat(g.rows[r][T.gunC].t)) : null);
        const n = countOf(e.t);
        const names = [];
        for (let q = e.r0; q <= e.r1; q++) { const z = nameAt(q); if (flat(z.t) && !names.includes(z)) names.push(z); }
        const clean = names.map((z) => cleanName(z.t));
        if (n === null) { bad.push(`${clean[0]}: '${e.t.replace(/\n/g, ' ')}'`); continue; }
        (sums[x.gun || ''] ||= { sum: 0, total: null, byKey: {} }).sum += n;
        const blank = !flat(e.t);
        if (names.length > 1) {                          // 여러 학과를 묶어 뽑는 칸 → 단과대학(통합) 이름으로
          for (const z of names) if (n) used.add(z);
          if (n) entries.push({ name: collegeAt(e.r0, e.r1) || clean.join('·'), univ, gun, n, group: clean });
        } else if (!blank) { used.add(nm); entries.push({ name: clean[0], univ, gun, n, group: null, z: nm }); }
      }
    }
    // 수능 일반전형 인원이 없는 학과: 다른 전형으로는 뽑는지(other)도 적어 둔다
    const others = (z) => { let k = 0; for (const x of T.cols) if (!keys.has(x.key) && x.gun) for (let q = z.r0; q <= z.r1; q++) { const e = g.rows[q][x.c]; if (e.r0 === q) k += countOf(e.t) || 0; } return k; };
    for (const z of named) if (!used.has(z)) entries.push({ name: cleanName(z.t), univ: T.univC >= 0 ? flat(g.rows[z.r0][T.univC].t) : '', gun: null, n: 0, group: null, other: others(z) });
    for (const e of entries) if (!e.n && e.z) { e.other = others(e.z); }
    for (const e of entries) delete e.z;
  }
  for (const s of Object.values(sums)) { const v = Object.values(s.byKey); if (v.length && !partial) s.total = v.reduce((a, b) => a + b, 0); delete s.byKey; }
  return { entries, sums, bad };
}

// ------------------------------------------------------------------ 대학 찾기
export const baseUniv = (n) => flat(n).replace(/\(.*$/, '');
export function findUniv(text, univs) {
  const t = flat(text);
  let best = null, bs = 0;
  for (const u of univs) {
    const names = [baseUniv(u)];
    if (/대학교$/.test(names[0])) names.push(names[0].replace(/대학교$/, '대'));
    names.forEach((n, k) => {
      const p = n.length > 2 ? t.indexOf(n) : -1;
      if (p < 0) return;
      const s = (k ? 0 : 1e6) + n.length * 1e4 - Math.min(p, 9000);
      if (s > bs) { bs = s; best = u; }
    });
  }
  if (!best) return null;
  // 캠퍼스가 나뉜 대학: 머리 부분에 캠퍼스 이름이 있으면 그 캠퍼스, 없으면 본교
  const b = baseUniv(best), same = univs.filter((u) => baseUniv(u) === b);
  const head = t.slice(0, 400);
  const camp = same.find((u) => { const m = /\(([^)]*)\)/.exec(flat(u)); return m && (head.includes(`${b}(${m[1]}`) || head.includes(b + m[1]) || head.includes(m[1] + '캠퍼스')); });
  return camp || same.find((u) => flat(u) === b) || best;
}

// ------------------------------------------------------------------ 모집단위 짝짓기
const tight = (s) => flat(s).toUpperCase().replace(/[^0-9A-Z가-힣]/g, '');
const noParen = (s) => tight(flat(s).replace(/\([^)]*\)/g, ''));
const stem = (s) => { const t = tight(s); return t.replace(/(학과|학부|계열|전공|과|부|학)$/, '').replace(/(.{2,})학$/, '$1') || t; };
const inner = (s) => { const m = /\(([^)]*)\)/.exec(flat(s)); return m && !/[,·]/.test(m[1]) ? stem(m[1]) : ''; };
function dice(a, b) {
  const g = (s) => { const o = []; for (let i = 0; i + 1 < s.length; i++) o.push(s.slice(i, i + 2)); return o; };
  const A = g(a), B = g(b);
  if (!A.length || !B.length) return 0;
  const pool = [...B];
  let k = 0;
  for (const x of A) { const i = pool.indexOf(x); if (i >= 0) { k++; pool.splice(i, 1); } }
  return 2 * k / (A.length + B.length);
}

const TIERS = [
  ['same', tight, (u) => tight(u.major)],
  ['same', noParen, (u) => noParen(u.major)],
  ['near', (n) => stem(noParen(n)), (u) => stem(noParen(u.major))],
  ['near', (n) => stem(noParen(n)), (u) => inner(u.major)],
  ['near', (n) => stem(noParen(n)), (u) => stem(u.majorS || '')],
];

// units: 한 대학의 모집단위 [{ i, major, majorS, gun, cap }] (gun 은 분석기의 처음 값)
// → { hits: Map(i → { gun, n, name, how, group }), left: 짝을 찾지 못한 항목 }
export function match(entries, units) {
  const byName = new Map();
  for (const e of entries) { const k = tight(e.name); if (!byName.has(k)) byName.set(k, []); byName.get(k).push(e); }
  let names = [...byName.values()], rest = [...units];
  const hits = new Map(), left = [];
  const put = (e, u, how) => { hits.set(u.i, { gun: e.gun, n: e.n, name: e.name, how, group: e.group, other: e.other || 0 }); };
  const pair = (es, us, how) => {
    es = [...es]; us = [...us];
    const real = es.filter((e) => e.gun && e.n > 0);
    for (const e of [...es]) { const u = us.find((x) => x.gun === e.gun); if (u && e.gun) { put(e, u, how); es.splice(es.indexOf(e), 1); us.splice(us.indexOf(u), 1); } }
    const more = es.filter((e) => e.n > 0);
    if (us.length === 1 && more.length === 1) { put(more[0], us[0], how); es.splice(es.indexOf(more[0]), 1); us = []; }
    else if (us.length && !more.length && (es.length === 1 || real.length)) for (const u of us) put({ gun: null, n: 0, name: (es[0] || real[0]).name, group: null, other: (es[0] || real[0]).other }, u, how);
    for (const e of es) if (e.n > 0) left.push(e);
  };
  for (const [how, fn, fu] of TIERS) {
    const A = new Map(), B = new Map();
    for (const es of names) { const k = fn(es[0].name); if (k) (A.get(k) || A.set(k, []).get(k)).push(es); }
    for (const u of rest) { const k = fu(u); if (k) (B.get(k) || B.set(k, []).get(k)).push(u); }
    for (const [k, es] of A) {
      const us = B.get(k);
      if (!us || es.length !== 1) continue;
      const major = new Set(us.map((u) => u.univ + '|' + u.major));
      if (major.size > 1) continue;                      // 비슷한 이름이 둘 이상이면 넘겨짚지 않는다
      pair(es[0], us, how);
      names = names.filter((x) => x !== es[0]);
      rest = rest.filter((u) => !us.includes(u));
    }
  }
  for (const es of names) {                              // 비슷하기만 한 것은 고르라고 알려 준다
    const a = stem(noParen(es[0].name));
    const best = rest.map((u) => [dice(a, stem(noParen(u.major))), u]).sort((x, y) => y[0] - x[0])[0];
    for (const e of es) if (e.n > 0) left.push({ ...e, guess: best && best[0] >= 0.6 ? best[1].i : null });
  }
  // 통합 선발에 묶인 학과: 분석기에 따로 있으면 어디에 묶였는지 알려 준다
  const member = new Map();
  for (const e of entries) for (const n of e.group || []) for (const u of units) if (!hits.has(u.i) && stem(noParen(n)) === stem(noParen(u.major))) member.set(u.i, e);
  return { hits, left, member };
}

// 여러 기기에서 고친 인원 합치기: 모집단위마다 나중에 고친 쪽이 남는다
export function mergeCaps(a, b) {
  const out = { ...a };
  for (const [k, v] of Object.entries(b || {})) {
    if (!v || typeof v !== 'object') continue;
    const o = out[k], tv = Number(v.t) || 0, to = o ? Number(o.t) || 0 : -1;
    if (tv > to || (tv === to && JSON.stringify(v) > JSON.stringify(o))) out[k] = v;
  }
  return out;
}

// 학생 수능 성적 엑셀(.xlsx) 읽기. 머리글(반·번호·국어·수학·영어·한국사·탐구…)을 찾아 열을 정한다.
// 파일은 이 기기 메모리에서만 다룬다.
import { openZip } from './zip.js';
import { subjectKey } from './subjects.js';

const utf8 = new TextDecoder('utf-8');

function unxml(s) {
  return s
    .replace(/_x([0-9A-Fa-f]{4})_/g, (_, h) => String.fromCharCode(parseInt(h, 16)))
    .replace(/&(lt|gt|amp|quot|apos|#\d+|#x[0-9A-Fa-f]+);/g, (m, e) => {
      switch (e) {
        case 'lt': return '<';
        case 'gt': return '>';
        case 'amp': return '&';
        case 'quot': return '"';
        case 'apos': return "'";
        default: return String.fromCodePoint(e[1] === 'x' ? parseInt(e.slice(2), 16) : parseInt(e.slice(1), 10));
      }
    });
}

// <si> 안의 글자: 발음 표기(<rPh>)는 뺀다
function siText(si) {
  const body = si.replace(/<rPh\b[\s\S]*?<\/rPh>/g, '');
  let s = '';
  for (const m of body.matchAll(/<t\b[^>]*>([\s\S]*?)<\/t>|<t\b[^>]*\/>/g)) s += m[1] ? unxml(m[1]) : '';
  return s;
}

function colIndex(ref) {
  let c = 0;
  for (const ch of ref) {
    const k = ch.charCodeAt(0);
    if (k < 65 || k > 90) break;
    c = c * 26 + (k - 64);
  }
  return c - 1;
}

function parseRef(ref) {
  const m = /^([A-Z]+)(\d+)$/.exec(ref);
  return m ? { r: parseInt(m[2], 10) - 1, c: colIndex(m[1]) } : null;
}

function parseSheetXml(xml, sst) {
  const rows = new Map();
  for (const rm of xml.matchAll(/<row\b([^>]*?)(?:\/>|>([\s\S]*?)<\/row>)/g)) {
    if (!rm[2]) continue;
    const rAttr = /\br="(\d+)"/.exec(rm[1]);
    let r = rAttr ? parseInt(rAttr[1], 10) - 1 : -1;
    let cAuto = 0;
    for (const cm of rm[2].matchAll(/<c\b([^>]*?)(?:\/>|>([\s\S]*?)<\/c>)/g)) {
      const at = cm[1];
      const ref = /\br="([A-Z]+\d+)"/.exec(at);
      let c = cAuto;
      if (ref) { const p = parseRef(ref[1]); c = p.c; if (r < 0) r = p.r; }
      cAuto = c + 1;
      const inner = cm[2] || '';
      const t = (/\bt="(\w+)"/.exec(at) || [])[1] || 'n';
      const vm = /<v>([\s\S]*?)<\/v>/.exec(inner);
      let v = null;
      if (t === 's') v = vm ? sst[parseInt(vm[1], 10)] ?? '' : null;
      else if (t === 'inlineStr') { const im = /<is>([\s\S]*?)<\/is>/.exec(inner); v = im ? siText(im[1]) : ''; }
      else if (t === 'str') v = vm ? unxml(vm[1]) : null;
      else if (t === 'b') v = vm ? vm[1] === '1' : null;
      else if (t === 'e') v = null;
      else if (vm) { const x = Number(vm[1]); v = Number.isFinite(x) ? x : null; }
      if (v === null || v === '') continue;
      if (!rows.has(r)) rows.set(r, []);
      rows.get(r)[c] = v;
    }
  }
  const merges = [];
  for (const m of xml.matchAll(/<mergeCell\b[^>]*\bref="([A-Z]+\d+):([A-Z]+\d+)"/g)) {
    const a = parseRef(m[1]), b = parseRef(m[2]);
    if (a && b) merges.push({ r1: a.r, c1: a.c, r2: b.r, c2: b.c });
  }
  return { rows, merges };
}

const nospace = (s) => String(s ?? '').replace(/\s/g, '');

function groupOf(label) {
  const n = nospace(label);
  if (!n) return null;
  if (n === '반') return 'ban';
  if (n === '번호' || n === '번') return 'num';
  if (n === '성명' || n === '이름' || n === '학생명') return 'name';
  if (/석차|순위/.test(n)) return 'rank';
  if (/^국어/.test(n)) return 'kor';
  if (/^수학/.test(n)) return 'math';
  if (/^영어/.test(n)) return 'eng';
  if (/^한국사/.test(n)) return 'his';
  if (/^(제2외|2외|제2외국어|외국어)/.test(n)) return 'fl';
  if (/탐구.*1$|탐구영역1|^탐1|^탐구1/.test(n)) return 't1';
  if (/탐구.*2$|탐구영역2|^탐2|^탐구2/.test(n)) return 't2';
  return null;
}

function subOf(label) {
  const n = nospace(label);
  if (!n) return null;
  if (/표준|표점/.test(n)) return 'std';
  if (/백분/.test(n)) return 'pct';
  if (/등급/.test(n)) return 'grade';
  if (/영역|과목|선택/.test(n)) return 'sel';
  return null;
}

const toNum = (v) => {
  if (typeof v === 'number') return v;
  if (typeof v === 'string' && /^\s*-?\d+(\.\d+)?\s*$/.test(v)) return Number(v);
  return null;
};

// 한 시트에서 학생 목록 찾기
function studentsFromSheet(sheetName, { rows, merges }) {
  const keys = [...rows.keys()].sort((a, b) => a - b);
  let h = -1;
  for (const r of keys.slice(0, 30)) {
    const row = rows.get(r) || [];
    const labels = row.map(nospace);
    if (labels.includes('반') && (labels.includes('번호') || labels.includes('번'))) { h = r; break; }
  }
  if (h < 0) return null;
  const top = rows.get(h) || [];
  const sub = rows.get(h + 1) || [];
  let width = Math.max(top.length, sub.length);
  const g = new Array(width).fill(null);
  for (let c = 0; c < top.length; c++) if (top[c] !== undefined) g[c] = String(top[c]);
  for (const m of merges) {
    if (m.r1 <= h && m.r2 >= h && g[m.c1]) for (let c = m.c1; c <= m.c2; c++) { if (c >= width) width = c + 1; g[c] = g[m.c1]; }
  }
  const usesSub = sub.some((v) => subOf(v));
  const col = { ban: -1, num: -1, name: -1, rank: -1 };
  const subj = {};
  for (let c = 0; c < width; c++) {
    const gl = g[c];
    const grp = groupOf(gl);
    if (!grp) continue;
    if (grp in col) { if (col[grp] < 0) col[grp] = c; continue; }
    let s = usesSub ? subOf(sub[c]) : null;
    if (!s) s = subOf(nospace(gl).replace(/^(국어|수학|영어|한국사|탐구영역\d|탐구\d|탐\d|제2외국어|제2외|2외)/, ''));
    if (!s) s = (grp === 'eng' || grp === 'his') ? 'grade' : null;
    if (!s) continue;
    subj[grp] = subj[grp] || {};
    if (subj[grp][s] === undefined) subj[grp][s] = c;
  }
  if (col.ban < 0 || col.num < 0) return null;
  const start = usesSub ? h + 2 : h + 1;
  const list = [];
  for (const r of keys) {
    if (r < start) continue;
    const row = rows.get(r) || [];
    const ban = toNum(row[col.ban]), num = toNum(row[col.num]);
    if (ban === null || num === null) continue;
    const st = {
      sheet: sheetName, ban, num,
      name: col.name >= 0 && row[col.name] !== undefined ? String(row[col.name]).trim() : '',
      rank: col.rank >= 0 ? row[col.rank] ?? null : null,
    };
    for (const [grp, m] of Object.entries(subj)) {
      const o = {};
      for (const [s, c] of Object.entries(m)) o[s] = s === 'sel' ? (row[c] === undefined ? '' : String(row[c]).trim()) : toNum(row[c]);
      st[grp] = o;
    }
    list.push(st);
  }
  return { list, found: Object.keys(subj) };
}

// 엑셀(xlsx)의 시트를 차례로 읽는다 → [{ name, rows: Map(줄 → 칸들), merges }]
export async function readSheets(bytes) {
  const zip = await openZip(bytes);
  if (!zip.has('xl/workbook.xml')) {
    if (zip.has('xl/workbook.bin')) throw new Error('이 파일은 xlsb 입니다. 학생 성적 파일은 xlsx 로 저장해 주세요.');
    throw new Error('엑셀(xlsx) 파일이 아닙니다.');
  }
  const wbXml = utf8.decode(await zip.read('xl/workbook.xml'));
  const relXml = utf8.decode(await zip.read('xl/_rels/workbook.xml.rels'));
  const rels = {};
  for (const m of relXml.matchAll(/<Relationship\b[^>]*>/g)) {
    const id = /\bId="([^"]+)"/.exec(m[0]), tg = /\bTarget="([^"]+)"/.exec(m[0]);
    if (id && tg) rels[id[1]] = tg[1];
  }
  const sst = [];
  if (zip.has('xl/sharedStrings.xml')) {
    const x = utf8.decode(await zip.read('xl/sharedStrings.xml'));
    for (const m of x.matchAll(/<si>([\s\S]*?)<\/si>|<si\/>/g)) sst.push(m[1] ? siText(m[1]) : '');
  }
  const sheets = [];
  for (const m of wbXml.matchAll(/<sheet\b[^>]*>/g)) {
    const name = unxml((/\bname="([^"]*)"/.exec(m[0]) || [])[1] || '');
    const rid = (/\br:id="([^"]+)"/.exec(m[0]) || /\bid="([^"]+)"/.exec(m[0]) || [])[1];
    let tg = rels[rid];
    if (!tg) continue;
    tg = tg.startsWith('/') ? tg.slice(1) : 'xl/' + tg.replace(/^\.\//, '');
    const data = await zip.read(tg);
    if (!data) continue;
    sheets.push({ name, hidden: /\bstate="(hidden|veryHidden)"/.test(m[0]), ...parseSheetXml(utf8.decode(data), sst) });
  }
  return sheets;
}

export async function readStudents(bytes) {
  const out = [];
  const seen = new Set();
  const sheetsUsed = [];
  for (const { name, ...sheet } of await readSheets(bytes)) {
    const res = studentsFromSheet(name, sheet);
    if (!res || !res.list.length) continue;
    sheetsUsed.push(name);
    for (const st of res.list) {
      const k = st.ban + '-' + st.num;
      if (seen.has(k)) continue;
      seen.add(k);
      out.push(st);
    }
  }
  if (!out.length) throw new Error("학생 목록을 찾지 못했습니다. '반', '번호' 머리글이 있는 시트가 필요합니다.");
  out.sort((a, b) => a.ban - b.ban || a.num - b.num);
  return { students: out, sheets: sheetsUsed };
}

// 학생 한 명 -> 분석기 입력 { 과목키: 값 }, 알림 목록
export function toScores(st, keys) {
  const scores = {};
  const notes = [];
  const put = (label, sel, v, fallback) => {
    if (typeof v !== 'number') return;
    let k = sel ? subjectKey(sel, keys) : null;
    if (!k && !sel && fallback) { k = fallback; notes.push(`${label} 선택과목이 비어 있어 ${fallback} 으로 넣었습니다.`); }
    if (!k) { notes.push(`${label} 과목 '${sel}' 을(를) 분석기에서 찾지 못했습니다.`); return; }
    scores[k] = v;
  };
  if (st.kor) put('국어', st.kor.sel, st.kor.std, '국어(화작)');
  if (st.math) put('수학', st.math.sel, st.math.std, null);
  if (st.eng && typeof st.eng.grade === 'number') scores['영어'] = st.eng.grade;
  if (st.his && typeof st.his.grade === 'number') scores['한국사'] = st.his.grade;
  if (st.t1) put('탐구1', st.t1.sel, st.t1.std, null);
  if (st.t2) put('탐구2', st.t2.sel, st.t2.std, null);
  if (st.fl) put('제2외국어', st.fl.sel, st.fl.grade, null);
  return { scores, notes };
}

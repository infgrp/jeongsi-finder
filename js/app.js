// 화면: 파일 고르기, 학생 고르기, 점수 고치기, 필터·정렬, 상세 보기, CSV, 모집단위로 학생 찾기
// 모든 계산은 이 브라우저 안(작업자 스레드)에서 한다. 네트워크를 쓰지 않는다.
import { readStudents } from './students.js';
import { subjectKey } from './subjects.js';
import { saveFile, loadFile, removeFile } from './store.js';

const $ = (id) => document.getElementById(id);
const ESC = { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' };
const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ESC[c]);
const isNum = (x) => typeof x === 'number' && Number.isFinite(x);
const f2 = (x) => (isNum(x) ? x.toFixed(2) : '-');
// 분석기는 아직 모르는 인원(수시 이월 등)을 0.01 로 적어 둔다
const capText = (c) => (isNum(c) ? (c > 0 && c < 1 ? '<span title="인원 미정 (분석기 값 ' + c + ')">미정</span>' : String(c)) : '-');
const signed = (x) => (isNum(x) ? (x > 0 ? '+' : '') + x.toFixed(2) : '-');

const CATS = [
  { id: 'safe', label: '적정', sub: '적정점수 이상', cls: 'v-safe', color: 'var(--v-safe)' },
  { id: 'good', label: '예상', sub: '예상점수 이상', cls: 'v-good', color: 'var(--v-good)' },
  { id: 'reach', label: '소신', sub: '소신점수 이상', cls: 'v-reach', color: 'var(--v-reach)' },
  { id: 'low', label: '미만', sub: '소신점수 미만', cls: 'v-low', color: 'var(--v-low)' },
  { id: 'out', label: '제외', sub: '응시 조건이 안 맞음', cls: 'v-out', color: 'var(--v-out)' },
];
function catOf(t) {
  if (t.startsWith('적정')) return 0;
  if (t.startsWith('예상')) return 1;
  if (t.startsWith('소신점수 이상')) return 2;
  if (t.startsWith('소신')) return 3;
  return 4;
}
const outReason = (t) => { const m = /\(([^)]*)\)/.exec(t); return m ? m[1] : t; };

const SIDO_ORDER = ['서울', '경기', '인천', '강원', '대전', '세종', '충북', '충남', '광주', '전북', '전남', '대구', '경북', '부산', '울산', '경남', '제주'];
const GUN_ORDER = ['가', '나', '다', '군외', '수시이월', '4년제', '3년제', '2년제'];
const ELEM_TIP = { '백+백': '국어·수학·탐구 모두 백분위', '표+변': '국어·수학 표준점수 + 탐구 변환표준점수', '표+표': '국어·수학·탐구 모두 표준점수', '표+백': '국어·수학 표준점수 + 탐구 백분위' };

// 점수 입력 묶음 (분석기 과목 영역으로 고를 수 있는 과목을 정한다)
const GROUPS = [
  { id: 'kor', label: '국어', test: (a) => a === '국어', kind: 'std' },
  { id: 'math', label: '수학', test: (a) => a === '수학', kind: 'std' },
  { id: 'eng', label: '영어', test: (a) => a === '영어', kind: 'grade' },
  { id: 'his', label: '한국사', test: (a) => a === '한국사', kind: 'grade' },
  { id: 't1', label: '탐구1', test: (a) => /탐구/.test(a), kind: 'std' },
  { id: 't2', label: '탐구2', test: (a) => /탐구/.test(a), kind: 'std' },
  { id: 'fl', label: '제2외', test: (a) => /외국어/.test(a), kind: 'grade', optional: true },
];

const S = {
  meta: null,
  units: [],
  lines: [],
  keys: new Set(),
  analyzerInfo: null,
  students: [],
  cur: -1,
  manual: false,
  g: {},            // 묶음별 { key, val }
  gFile: {},        // 파일에 있던 값 (되돌리기용)
  fileInfo: {},     // 파일의 백분위·등급 (확인용)
  notes: [],
  res: null,
  cats: null,
  basis: 0,
  f: null,
  sort: 'cutpct',
  view: [],
  shown: 100,
  calcSeq: 0,
  unitPick: [],
  batch: null,
};

const defaultFilters = () => ({
  verdict: new Set([0, 1, 2]), gun: new Set(), sido: new Set(), sigun: '', univ: new Set(), univText: '',
  major: '', kind: new Set(), trait: new Set(), sel: new Set(), elem: new Set(), tamN: new Set(), sutam: '', combo: '', capMin: '',
});
S.f = defaultFilters();

// ------------------------------------------------------------------ 작업자
const worker = new Worker(new URL('./worker.js', import.meta.url), { type: 'module' });
const waits = new Map();
let seq = 1;
let loadProgress = null;
worker.onmessage = (ev) => {
  const m = ev.data;
  if (m.type === 'progress') { loadProgress?.(m); return; }
  if (m.type === 'batchProgress') { waits.get(m.id)?.progress?.(m); return; }
  const w = waits.get(m.id);
  if (!w) return;
  waits.delete(m.id);
  if (m.type === 'error') w.reject(new Error(m.message));
  else w.resolve(m);
};
worker.onerror = (e) => {
  toast('계산 작업자를 시작하지 못했습니다. 최신 크롬·엣지·웨일·사파리에서 열어 주세요.');
  for (const w of waits.values()) w.reject(new Error(e.message || '작업자 오류'));
  waits.clear();
};
function ask(type, payload = {}, transfer = [], progress = null) {
  const id = seq++;
  return new Promise((resolve, reject) => {
    waits.set(id, { resolve, reject, progress });
    worker.postMessage({ type, id, ...payload }, transfer);
  });
}

let toastTimer = 0;
function toast(msg) {
  const t = $('toast');
  t.textContent = msg;
  t.classList.add('show');
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => t.classList.remove('show'), 3800);
}

// ------------------------------------------------------------------ 파일 고르기
function setStatus(id, kind, html, pct = null) {
  const el = $(id);
  el.className = 'status' + (kind ? ' ' + kind : '');
  el.innerHTML = html + (pct !== null ? `<div class="bar"><i style="width:${Math.round(pct)}%"></i></div>` : '');
}

const fileDate = (ms) => { try { return new Date(ms).toLocaleDateString('ko-KR'); } catch { return ''; } };

async function loadAnalyzer(buf, info, remember) {
  $('btnStart').disabled = true;
  $('btnManual').disabled = true;
  setStatus('stAnalyzer', '', `<b>${esc(info.name)}</b> 읽는 중…`, 3);
  if (remember) {
    try {
      await saveFile('analyzer', { name: info.name, size: info.size, lastModified: info.lastModified, blob: new Blob([buf]) });
      $('forgetAnalyzer').hidden = false;
    } catch { toast('이 브라우저에 파일을 기억하지 못했습니다(저장 공간 부족 등). 계산은 그대로 됩니다.'); }
  }
  loadProgress = (p) => {
    if (p.step === 'sheet') setStatus('stAnalyzer', '', `시트 읽는 중 (${p.i + 1}/${p.n}) ${esc(p.name)}`, 5 + (p.i + 1) / p.n * 65);
    else if (p.step === 'compile') setStatus('stAnalyzer', '', '수식 24만여 개를 계산 준비하는 중…', 78);
    else if (p.step === 'warm') setStatus('stAnalyzer', '', '처음 한 번 전체를 계산하는 중…', 90);
  };
  try {
    const r = await ask('load', { bytes: buf }, [buf]);
    loadProgress = null;
    const meta = r.meta;
    S.meta = meta;
    S.units = meta.units;
    S.lines = meta.lines;
    S.keys = new Set(meta.subjects.filter((s) => !s.formula).map((s) => s.key));
    S.analyzerInfo = info;
    $('anTitle').textContent = meta.title || info.name;
    const warn = meta.warnings.length ? `<br>⚠ ${esc(meta.warnings.join(', '))}` : '';
    const auth = meta.status ? `<br>분석기 표시: ${esc(meta.status)}` : '';
    setStatus('stAnalyzer', 'ok', `✔ <b>${esc(meta.title || info.name)}</b><br>모집단위 ${S.units.length.toLocaleString()}개 · 준비 ${(r.ms / 1000).toFixed(1)}초${auth}${warn}`);
    $('btnStart').disabled = false;
    $('btnManual').disabled = false;
    if (S.students.length) refreshStudentStatus();
    onAnalyzerReady();
  } catch (e) {
    loadProgress = null;
    S.meta = null;
    setStatus('stAnalyzer', 'err', '✖ ' + esc(e.message));
  }
}

function refreshStudentStatus(name) {
  if (name) S.studentsName = name;
  name = S.studentsName;
  const bans = [...new Set(S.students.map((s) => s.ban))];
  const miss = S.meta ? S.students.filter((s) => !s.kor && !s.math).length : 0;
  setStatus('stStudents', 'ok', `✔ ${name ? `<b>${esc(name)}</b><br>` : ''}학생 ${S.students.length}명 · ${bans.length}개 반 (${Math.min(...bans)}~${Math.max(...bans)}반)${miss ? ` · 국어·수학 점수가 없는 학생 ${miss}명` : ''}`);
}

async function loadStudentsFile(buf, info, remember) {
  setStatus('stStudents', '', `<b>${esc(info.name)}</b> 읽는 중…`);
  try {
    const { students } = await readStudents(new Uint8Array(buf));
    S.students = students;
    refreshStudentStatus(info.name);
    if (remember) {
      try { await saveFile('students', { name: info.name, size: info.size, lastModified: info.lastModified, blob: new Blob([buf]) }); $('forgetStudents').hidden = false; } catch { /* 무시 */ }
    }
    if (!$('workspace').hidden) startWork(false);
  } catch (e) {
    setStatus('stStudents', 'err', '✖ ' + esc(e.message));
  }
}

function routeFile(file) {
  if (!file) return;
  const n = file.name.toLowerCase();
  const info = { name: file.name, size: file.size, lastModified: file.lastModified };
  file.arrayBuffer().then((buf) => {
    if (n.endsWith('.xlsb')) loadAnalyzer(buf, info, $('rememberAnalyzer').checked);
    else if (n.endsWith('.xlsx')) loadStudentsFile(buf, info, $('rememberStudents').checked);
    else toast('.xlsb(분석기) 또는 .xlsx(학생 성적) 파일을 골라 주세요.');
  });
}

function wireDrop(cardId, inputId) {
  const card = $(cardId), input = $(inputId);
  input.addEventListener('change', () => { routeFile(input.files[0]); input.value = ''; });
  const zone = card.querySelector('.zone');
  zone.addEventListener('keydown', (e) => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); input.click(); } });
  card.addEventListener('dragover', (e) => { e.preventDefault(); card.classList.add('over'); });
  card.addEventListener('dragleave', () => card.classList.remove('over'));
  card.addEventListener('drop', (e) => {
    e.preventDefault();
    card.classList.remove('over');
    for (const f of e.dataTransfer.files) routeFile(f);
  });
}

async function restoreRemembered() {
  const a = await loadFile('analyzer');
  if (a && a.blob) {
    $('forgetAnalyzer').hidden = false;
    setStatus('stAnalyzer', '', `기억한 파일 <b>${esc(a.name)}</b> 불러오는 중…`, 2);
    loadAnalyzer(await a.blob.arrayBuffer(), a, false);
  }
  const s = await loadFile('students');
  if (s && s.blob) {
    $('forgetStudents').hidden = false;
    $('rememberStudents').checked = true;
    loadStudentsFile(await s.blob.arrayBuffer(), s, false);
  }
}

// ------------------------------------------------------------------ 작업 화면 시작
function onAnalyzerReady() {
  buildFilterChips();
  buildScoreRows();
  if (!$('workspace').hidden) startWork(S.manual);
}

function startWork(manual) {
  if (!S.meta) return;
  S.manual = manual || !S.students.length;
  $('setup').hidden = true;
  $('workspace').hidden = false;
  $('btnFiles').hidden = false;
  $('btnPrint').hidden = false;
  $('pickFile').hidden = S.manual;
  $('stuCount').textContent = S.manual ? '' : `${S.students.length}명`;
  $('btnReset').hidden = S.manual;
  fillStudentPickers();
  fillUnitTab();
  if (S.manual) {
    S.cur = -1;
    if (!Object.keys(S.g).length) setGroupsEmpty();
    renderWho();
    renderScoreRows();
    recompute();
  } else {
    selectStudent(S.cur >= 0 && S.cur < S.students.length ? S.cur : 0);
  }
}

function fillStudentPickers() {
  const bans = [...new Set(S.students.map((s) => s.ban))].sort((a, b) => a - b);
  $('selBan').innerHTML = bans.map((b) => `<option value="${b}">${b}반</option>`).join('');
  $('stuList').innerHTML = S.students.map((s) => `<option value="${esc(`${s.ban}-${s.num} ${s.name}`)}"></option>`).join('');
  $('uBan').innerHTML = '<option value="">전체 학생</option>' + bans.map((b) => `<option value="${b}">${b}반</option>`).join('');
}

function fillNumSelect(ban) {
  const list = S.students.map((s, i) => [s, i]).filter(([s]) => s.ban === ban);
  $('selNum').innerHTML = list.map(([s, i]) => `<option value="${i}">${s.num}번${s.name ? ' ' + esc(s.name) : ''}</option>`).join('');
}

function selectStudent(i) {
  if (i < 0 || i >= S.students.length) return;
  S.cur = i;
  const st = S.students[i];
  $('selBan').value = String(st.ban);
  fillNumSelect(st.ban);
  $('selNum').value = String(i);
  groupsFromStudent(st);
  renderWho();
  renderScoreRows();
  recompute();
}

function renderWho() {
  const el = $('who');
  if (S.manual || S.cur < 0) {
    el.innerHTML = '<div><b>직접 넣은 점수</b><br><span>왼쪽 아래 표에 점수를 넣으세요</span></div>';
    $('sumTitle').innerHTML = '직접 넣은 점수';
    return;
  }
  const st = S.students[S.cur];
  const rank = st.rank !== null && st.rank !== undefined && st.rank !== '' ? `전체석차 ${esc(st.rank)}` : '';
  el.innerHTML = `<div><b>${st.ban}반 ${st.num}번 ${esc(st.name)}</b><br><span>${rank}</span></div>`;
  $('sumTitle').innerHTML = `${st.ban}반 ${st.num}번 ${esc(st.name)}<small>${rank}</small>`;
}

// ------------------------------------------------------------------ 점수 입력
function groupOptions(gr) {
  return S.meta.subjects.filter((s) => !s.formula && gr.test(s.area));
}

function setGroupsEmpty() {
  S.g = {};
  for (const gr of GROUPS) {
    const opts = groupOptions(gr);
    S.g[gr.id] = { key: gr.optional ? '' : (opts[0]?.key || ''), val: null };
  }
  if (S.g.t2 && S.g.t1) {
    const opts = groupOptions(GROUPS[5]);
    S.g.t2.key = opts[1]?.key || S.g.t2.key;
  }
  S.gFile = structuredClone(S.g);
  S.fileInfo = {};
  S.notes = [];
}

function groupsFromStudent(st) {
  const notes = [];
  const g = {};
  const fileInfo = {};
  const pick = (id, label, part, fallback) => {
    const gr = GROUPS.find((x) => x.id === id);
    const opts = groupOptions(gr);
    let key = '';
    if (part && part.sel) {
      key = subjectKey(part.sel, S.keys) || '';
      if (!key || !opts.some((o) => o.key === key)) { notes.push(`${label} 과목 '${part.sel}' 을(를) 분석기에서 찾지 못했습니다.`); key = ''; }
    }
    const v = part ? (gr.kind === 'grade' ? part.grade : part.std) : null;
    if (!key && isNum(v) && fallback) { key = fallback; notes.push(`${label} 선택과목이 비어 있어 ${fallback} 으로 넣었습니다.`); }
    if (!key && !gr.optional && opts.length === 1) key = opts[0].key;
    if (!key && !gr.optional) key = id === 't2' ? (opts[1]?.key || '') : (opts[0]?.key || '');
    g[id] = { key, val: isNum(v) ? v : null };
    if (part) fileInfo[id] = { pct: isNum(part.pct) ? part.pct : null, grade: isNum(part.grade) ? part.grade : null };
  };
  pick('kor', '국어', st.kor, '국어(화작)');
  pick('math', '수학', st.math, null);
  pick('eng', '영어', st.eng, null);
  pick('his', '한국사', st.his, null);
  pick('t1', '탐구1', st.t1, null);
  pick('t2', '탐구2', st.t2, null);
  pick('fl', '제2외국어', st.fl, null);
  if (g.t1.key && g.t1.key === g.t2.key && isNum(g.t1.val) && isNum(g.t2.val)) notes.push('탐구1과 탐구2가 같은 과목입니다. 탐구2 점수만 들어갑니다.');
  if (!isNum(g.math.val)) notes.push('수학 점수가 없습니다.');
  S.g = g;
  S.gFile = structuredClone(g);
  S.fileInfo = fileInfo;
  S.notes = notes;
}

function scoresFromGroups() {
  const out = {};
  for (const gr of GROUPS) {
    const x = S.g[gr.id];
    if (x && x.key && isNum(x.val)) out[x.key] = x.val;
  }
  return out;
}

function buildScoreRows() {
  const body = $('scoreBody');
  body.innerHTML = GROUPS.map((gr) => {
    const opts = groupOptions(gr);
    let sel;
    if (opts.length === 1 && !gr.optional) sel = `<span>${esc(opts[0].name)}</span>`;
    else {
      const byArea = new Map();
      for (const o of opts) { if (!byArea.has(o.area)) byArea.set(o.area, []); byArea.get(o.area).push(o); }
      let html = gr.optional ? '<option value="">응시 안 함</option>' : '';
      if (byArea.size > 1) for (const [a, list] of byArea) html += `<optgroup label="${esc(a)}">${list.map((o) => `<option value="${esc(o.key)}">${esc(o.name)}</option>`).join('')}</optgroup>`;
      else html += opts.map((o) => `<option value="${esc(o.key)}">${esc(o.name.replace(/^(국어|수학)\((.+)\)$/, '$2'))}</option>`).join('');
      sel = `<select class="inp" data-g="${gr.id}" data-k="key" aria-label="${gr.label} 과목">${html}</select>`;
    }
    const ph = gr.kind === 'grade' ? '등급' : '표준';
    const max = gr.kind === 'grade' ? 9 : 200;
    return `<tr data-row="${gr.id}"><td class="area">${gr.label}</td><td>${sel}</td>
      <td><input class="inp" type="number" inputmode="decimal" min="${gr.kind === 'grade' ? 1 : 0}" max="${max}" step="1" placeholder="${ph}" data-g="${gr.id}" data-k="val" aria-label="${gr.label} ${gr.kind === 'grade' ? '등급' : '표준점수'}"></td>
      <td class="d" data-d="pct">-</td><td class="d" data-d="grade">-</td></tr>`;
  }).join('');
}

function renderScoreRows() {
  for (const gr of GROUPS) {
    const tr = document.querySelector(`tr[data-row="${gr.id}"]`);
    if (!tr) continue;
    const x = S.g[gr.id] || { key: '', val: null };
    const sel = tr.querySelector('select');
    if (sel) sel.value = x.key;
    const inp = tr.querySelector('input');
    inp.value = isNum(x.val) ? String(x.val) : '';
    inp.disabled = gr.optional && !x.key;
  }
  renderDerived();
}

function renderDerived() {
  const d = S.res ? new Map(S.res.derived.map((x) => [x.key, x])) : new Map();
  const bad = [];
  for (const gr of GROUPS) {
    const tr = document.querySelector(`tr[data-row="${gr.id}"]`);
    if (!tr) continue;
    const x = S.g[gr.id] || {};
    const info = x.key ? d.get(x.key) : null;
    const v = x.key && isNum(x.val) ? info : null;
    const pctTd = tr.querySelector('[data-d="pct"]'), grTd = tr.querySelector('[data-d="grade"]');
    const inp = tr.querySelector('input');
    if (gr.kind === 'std') inp.placeholder = info && isNum(info.top) ? `최고 ${info.top}` : '표준';
    const pct = v && isNum(v.pct) && gr.kind !== 'grade' ? Math.round(v.pct) : null;
    const grade = v && isNum(v.grade) ? Math.round(v.grade) : null;
    // 분석기 표에 없는 점수: 분석기는 그 과목을 빈칸처럼 계산한다
    const missing = v && grade === null;
    pctTd.innerHTML = missing ? '<span title="분석기 표에 없는 점수라 계산에서 빠집니다">없는 점수</span>' : (pct === null ? '-' : String(pct));
    grTd.innerHTML = grade === null ? '-' : `<span class="grade-pill">${grade}</span>`;
    if (missing) bad.push(`${gr.label} ${x.val}${gr.kind === 'grade' ? '등급' : '점'}은 분석기 표에 없는 점수라 계산에서 빠집니다.${gr.kind === 'std' && isNum(info.top) ? ` (이 과목 최고 표준점수 ${info.top})` : ''}`);
    const fi = S.fileInfo[gr.id];
    let warn = missing ? '없는 점수' : '';
    const same = S.gFile[gr.id] && S.gFile[gr.id].key === x.key && S.gFile[gr.id].val === x.val;
    if (fi && same && v) {
      if (fi.pct !== null && pct !== null && fi.pct !== pct) warn += `파일 백분위 ${fi.pct}`;
      if (fi.grade !== null && grade !== null && fi.grade !== grade && gr.kind !== 'grade') warn += `${warn ? ', ' : ''}파일 등급 ${fi.grade}`;
    }
    tr.classList.toggle('warn', !!warn);
    tr.title = warn && !missing ? `분석기 환산과 학생 파일 값이 다릅니다: ${warn}` : '';
  }
  $('scoreNotes').innerHTML = [...S.notes, ...bad].map((n) => `<li>⚠ ${esc(n)}</li>`).join('');
}

let calcTimer = 0;
function onScoreInput(e) {
  const t = e.target;
  const id = t.dataset.g, k = t.dataset.k;
  if (!id) return;
  const x = S.g[id] || (S.g[id] = { key: '', val: null });
  if (k === 'key') {
    x.key = t.value;
    const inp = document.querySelector(`tr[data-row="${id}"] input`);
    const gr = GROUPS.find((g) => g.id === id);
    if (gr.optional) { inp.disabled = !x.key; if (!x.key) { x.val = null; inp.value = ''; } }
  } else {
    const v = t.value.trim();
    x.val = v === '' ? null : Number(v);
    if (!isNum(x.val)) x.val = null;
  }
  clearTimeout(calcTimer);
  calcTimer = setTimeout(recompute, 280);
}

async function recompute() {
  if (!S.meta) return;
  const my = ++S.calcSeq;
  $('calcState').innerHTML = '<span class="spin" style="display:inline-block;vertical-align:-4px;width:12px;height:12px;border-width:2px"></span>계산 중…';
  try {
    const r = await ask('compute', { scores: scoresFromGroups() });
    if (my !== S.calcSeq) return;
    S.res = r;
    const cats = new Uint8Array(S.units.length);
    const vcat = r.verdictNames.map(catOf);
    const v0 = r.bases[0].verdict;
    for (let i = 0; i < cats.length; i++) cats[i] = vcat[v0[i]];
    S.cats = cats;
    $('calcState').textContent = `계산 ${r.ms} ms`;
    renderDerived();
    S.shown = 100;
    renderResults();
  } catch (e) {
    if (my === S.calcSeq) { $('calcState').textContent = ''; toast('계산하지 못했습니다: ' + e.message); }
  }
}

// ------------------------------------------------------------------ 필터
function countBy(key) {
  const m = new Map();
  for (const u of S.units) m.set(u[key], (m.get(u[key]) || 0) + 1);
  return m;
}

function chipsHtml(values, set, labeler = (v) => v, tips = {}) {
  return values.map((v) => `<button class="chip" data-v="${esc(v)}" aria-pressed="${set.has(String(v))}"${tips[v] ? ` title="${esc(tips[v])}"` : ''}>${esc(labeler(v))}</button>`).join('');
}

function buildFilterChips() {
  const f = S.f;
  const gun = [...countBy('gun').keys()].filter((v) => v !== null && v !== '').map(String);
  gun.sort((a, b) => (GUN_ORDER.indexOf(a) + 1 || 99) - (GUN_ORDER.indexOf(b) + 1 || 99) || a.localeCompare(b));
  $('fGun').innerHTML = chipsHtml(gun, f.gun, (v) => (/^[가나다]$/.test(v) ? v + '군' : v));
  const sido = [...countBy('sido').keys()].filter(Boolean).map(String);
  sido.sort((a, b) => (SIDO_ORDER.indexOf(a) + 1 || 99) - (SIDO_ORDER.indexOf(b) + 1 || 99));
  $('fSido').innerHTML = chipsHtml(sido, f.sido);
  const kinds = [...countBy('kind').keys()].filter((v) => String(v).startsWith('★')).map(String);
  $('fKind').innerHTML = chipsHtml(kinds, f.kind, (v) => v.replace('★', ''));
  $('fTrait').innerHTML = chipsHtml([...countBy('trait').keys()].filter(Boolean).map(String), f.trait);
  $('fSel').innerHTML = chipsHtml([...countBy('sel').keys()].filter(Boolean).map(String), f.sel);
  $('fElem').innerHTML = chipsHtml([...countBy('elem').keys()].filter(Boolean).map(String), f.elem, (v) => v, ELEM_TIP);
  const tam = [...countBy('tamN').keys()].filter((v) => v !== null && v !== '').map(String).sort();
  $('fTamN').innerHTML = chipsHtml(tam, f.tamN, (v) => (v === '0' ? '탐구 반영 안 함' : `탐구 ${v}과목`));
  const sutam = [...countBy('sutam').entries()].filter(([v]) => v).sort((a, b) => b[1] - a[1]);
  $('fSutam').innerHTML = '<option value="">전체</option>' + sutam.map(([v, n]) => `<option value="${esc(v)}">${esc(v)} (${n})</option>`).join('');
  const combo = [...countBy('combo').entries()].filter(([v]) => v).sort((a, b) => b[1] - a[1]);
  $('fCombo').innerHTML = '<option value="">전체</option>' + combo.map(([v, n]) => `<option value="${esc(v)}">${esc(v)} (${n})</option>`).join('');
  const univs = [...new Set(S.units.map((u) => u.univ))].sort((a, b) => a.localeCompare(b, 'ko'));
  $('univList').innerHTML = univs.map((u) => `<option value="${esc(u)}"></option>`).join('');
  fillSigun();
  syncFilterInputs();
}

function fillSigun() {
  const f = S.f;
  const list = [...new Set(S.units.filter((u) => !f.sido.size || f.sido.has(String(u.sido))).map((u) => u.sigun).filter(Boolean))].sort((a, b) => String(a).localeCompare(String(b), 'ko'));
  if (f.sigun && !list.includes(f.sigun)) f.sigun = '';
  $('fSigun').innerHTML = '<option value="">전체</option>' + list.map((v) => `<option value="${esc(v)}">${esc(v)}</option>`).join('');
  $('fSigun').value = f.sigun;
}

function syncFilterInputs() {
  const f = S.f;
  $('fUniv').value = f.univText;
  $('fMajor').value = f.major;
  $('fSutam').value = f.sutam;
  $('fCombo').value = f.combo;
  $('fCap').value = f.capMin;
  $('fSigun').value = f.sigun;
  for (const [id, set] of [['fGun', f.gun], ['fSido', f.sido], ['fKind', f.kind], ['fTrait', f.trait], ['fSel', f.sel], ['fElem', f.elem], ['fTamN', f.tamN]]) {
    for (const b of $(id).querySelectorAll('.chip')) b.setAttribute('aria-pressed', String(set.has(b.dataset.v)));
  }
  $('univPicked').innerHTML = [...f.univ].map((u) => `<button class="chip" aria-pressed="true" data-univ="${esc(u)}">${esc(u)}<span class="x">✕</span></button>`).join('');
}

const splitTerms = (s) => s.split(/[,，]/).map((x) => x.replace(/\s/g, '')).filter(Boolean);

function passFilters(u, f, terms, ignoreVerdict, i) {
  if (!ignoreVerdict && !f.verdict.has(S.cats[i])) return false;
  if (f.gun.size && !f.gun.has(String(u.gun))) return false;
  if (f.sido.size && !f.sido.has(String(u.sido))) return false;
  if (f.sigun && u.sigun !== f.sigun) return false;
  if (f.univ.size || f.univText) {
    const t = f.univText.replace(/\s/g, '');
    const ok = f.univ.has(u.univ) || (t && (u.univ.includes(t) || String(u.univS || '').includes(t)));
    if (!ok) return false;
  }
  if (terms.length) {
    const m = u.major.replace(/\s/g, ''), ms = String(u.majorS || '');
    if (!terms.some((t) => m.includes(t) || ms.includes(t))) return false;
  }
  if (f.kind.size && !f.kind.has(String(u.kind))) return false;
  if (f.trait.size && !f.trait.has(String(u.trait))) return false;
  if (f.sel.size && !f.sel.has(String(u.sel))) return false;
  if (f.elem.size && !f.elem.has(String(u.elem))) return false;
  if (f.tamN.size && !f.tamN.has(String(u.tamN))) return false;
  if (f.sutam && u.sutam !== f.sutam) return false;
  if (f.combo && u.combo !== f.combo) return false;
  if (f.capMin !== '' && !(isNum(u.cap) && u.cap >= Number(f.capMin))) return false;
  return true;
}

function wireFilters() {
  const f = () => S.f;
  const chipSet = { fGun: 'gun', fSido: 'sido', fKind: 'kind', fTrait: 'trait', fSel: 'sel', fElem: 'elem', fTamN: 'tamN' };
  for (const [id, key] of Object.entries(chipSet)) {
    $(id).addEventListener('click', (e) => {
      const b = e.target.closest('.chip');
      if (!b) return;
      const set = f()[key];
      const v = b.dataset.v;
      if (set.has(v)) set.delete(v); else set.add(v);
      b.setAttribute('aria-pressed', String(set.has(v)));
      if (key === 'sido') fillSigun();
      S.shown = 100;
      renderResults();
    });
  }
  let t = 0;
  const later = () => { clearTimeout(t); t = setTimeout(() => { S.shown = 100; renderResults(); }, 160); };
  $('fUniv').addEventListener('input', (e) => { f().univText = e.target.value.trim(); later(); });
  // 목록에서 고르거나 Enter: 대학 이름과 똑같으면 칩으로 고정
  $('fUniv').addEventListener('change', (e) => {
    const v = e.target.value.trim();
    if (!S.units.some((u) => u.univ === v)) return;
    f().univ.add(v);
    f().univText = '';
    e.target.value = '';
    syncFilterInputs();
    S.shown = 100;
    renderResults();
  });
  $('fMajor').addEventListener('input', (e) => { f().major = e.target.value; later(); });
  $('fSigun').addEventListener('change', (e) => { f().sigun = e.target.value; S.shown = 100; renderResults(); });
  $('fSutam').addEventListener('change', (e) => { f().sutam = e.target.value; S.shown = 100; renderResults(); });
  $('fCombo').addEventListener('change', (e) => { f().combo = e.target.value; S.shown = 100; renderResults(); });
  $('fCap').addEventListener('input', (e) => { f().capMin = e.target.value; later(); });
  $('univPicked').addEventListener('click', (e) => {
    const b = e.target.closest('[data-univ]');
    if (!b) return;
    f().univ.delete(b.dataset.univ);
    syncFilterInputs();
    S.shown = 100;
    renderResults();
  });
  $('moreToggle').addEventListener('click', () => {
    const box = $('moreFilters');
    box.hidden = !box.hidden;
    $('moreToggle').setAttribute('aria-expanded', String(!box.hidden));
    $('moreToggle').textContent = box.hidden ? '세부 조건 더 보기' : '세부 조건 접기';
  });
  $('btnClearF').addEventListener('click', () => {
    S.f = defaultFilters();
    fillSigun();
    syncFilterInputs();
    S.shown = 100;
    renderResults();
  });
  $('cards').addEventListener('click', (e) => {
    const b = e.target.closest('.vcard');
    if (!b) return;
    const c = Number(b.dataset.c);
    const set = S.f.verdict;
    if (set.has(c)) set.delete(c); else set.add(c);
    S.shown = 100;
    renderResults();
  });
  $('basisSeg').addEventListener('click', (e) => {
    const b = e.target.closest('button[data-b]');
    if (!b) return;
    S.basis = Number(b.dataset.b);
    renderResults();
    if (S.batch) renderBatch();
  });
  $('sortSel').addEventListener('change', (e) => { S.sort = e.target.value; renderResults(); });
}

// ------------------------------------------------------------------ 결과
const cutAt = (b, i, k) => S.lines[b].cut[i * 6 + k];
const myScore = (b, i, k) => S.res.bases[b].score[i * 4 + k];
const marginPct = (i) => { const n = cutAt(S.basis, i, 4), h = myScore(S.basis, i, 3); return isNum(n) && isNum(h) ? n - h : NaN; };

// 숫자 비교 (없는 값은 늘 맨 뒤)
const cmpNum = (x, y, desc = false) => {
  const a = isNum(x), b = isNum(y);
  if (!a || !b) return a === b ? 0 : (a ? -1 : 1);
  return desc ? y - x : x - y;
};

function sortView(view) {
  const b = S.basis;
  const mg = new Float64Array(S.units.length);
  if (S.sort.startsWith('margin')) for (const i of view) mg[i] = marginPct(i);
  const gunRank = (i) => GUN_ORDER.indexOf(String(S.units[i].gun)) + 1 || 99;
  const by = {
    cutpct: (i, j) => cmpNum(cutAt(b, i, 4), cutAt(b, j, 4)),
    'margin-desc': (i, j) => cmpNum(mg[i], mg[j], true),
    'margin-asc': (i, j) => cmpNum(mg[i], mg[j]),
    verdict: (i, j) => S.cats[i] - S.cats[j] || cmpNum(cutAt(b, i, 4), cutAt(b, j, 4)),
    univ: (i, j) => S.units[i].univ.localeCompare(S.units[j].univ, 'ko') || S.units[i].major.localeCompare(S.units[j].major, 'ko'),
    cap: (i, j) => cmpNum(S.units[i].cap, S.units[j].cap, true),
    gun: (i, j) => gunRank(i) - gunRank(j) || cmpNum(cutAt(b, i, 4), cutAt(b, j, 4)),
    mine: (i, j) => cmpNum(myScore(b, i, 3), myScore(b, j, 3)),
  };
  view.sort(by[S.sort] || by.cutpct);
}

function renderSummary(counts, viewGun) {
  $('cards').innerHTML = CATS.map((c, k) => `<button class="vcard" data-c="${k}" style="--c:${c.color}" aria-pressed="${S.f.verdict.has(k)}">
      <span class="l">${c.label}</span><span class="n">${counts[k].toLocaleString()}</span><span class="s">${c.sub}</span></button>`).join('');
  $('basisSeg').innerHTML = S.meta.bases.map((b, k) => `<button data-b="${k}" aria-pressed="${S.basis === k}" title="${esc(b.pctName)}">${esc(b.label)} 기준</button>`).join('');
  const parts = [...viewGun.entries()].sort((a, b) => (GUN_ORDER.indexOf(a[0]) + 1 || 99) - (GUN_ORDER.indexOf(b[0]) + 1 || 99));
  $('gunline').innerHTML = parts.length ? parts.map(([g, n]) => `<span>${esc(/^[가나다]$/.test(g) ? g + '군' : g)} ${n}</span>`).join('') : '';
}

function badge(i) {
  const t = S.res.verdictNames[S.res.bases[0].verdict[i]];
  const c = S.cats[i];
  const cat = CATS[c];
  return `<span class="badge ${cat.cls}" title="${esc(t)}">${cat.label}</span>${c === 4 ? `<div class="u-sub">${esc(outReason(t))}</div>` : ''}`;
}

function renderResults() {
  if (!S.res || !S.cats) return;
  const f = S.f;
  const terms = splitTerms(f.major);
  const counts = [0, 0, 0, 0, 0];
  const view = [];
  const viewGun = new Map();
  for (let i = 0; i < S.units.length; i++) {
    const u = S.units[i];
    if (!passFilters(u, f, terms, true, i)) continue;
    counts[S.cats[i]]++;
    if (f.verdict.has(S.cats[i])) {
      view.push(i);
      const g = String(u.gun);
      viewGun.set(g, (viewGun.get(g) || 0) + 1);
    }
  }
  sortView(view);
  S.view = view;
  renderSummary(counts, viewGun);
  const bl = S.meta.bases[S.basis];
  $('resTitle').innerHTML = `조건에 맞는 모집단위 ${view.length.toLocaleString()}개<small>누백은 ${esc(bl.label)} 응시자 기준</small>`;
  $('sortSel').value = S.sort;
  renderTable();
}

function renderTable() {
  const view = S.view;
  const b = S.basis;
  const np = S.lines[b].np;
  const pastLabel = S.lines[b].pastLabel[0] || '';
  if (!view.length) {
    $('tableWrap').innerHTML = '<div class="empty">조건에 맞는 모집단위가 없습니다. 판정 카드나 조건을 바꿔 보세요.</div>';
    $('btnMore').hidden = true;
    return;
  }
  const n = Math.min(view.length, S.shown);
  const arrow = (k) => (S.sort === k || (k === 'margin' && S.sort.startsWith('margin')) ? '<span class="arr">▼</span>' : '');
  let html = `<table class="res"><thead><tr>
    <th data-sort="verdict">판정${arrow('verdict')}</th>
    <th data-sort="gun">군${arrow('gun')}</th>
    <th data-sort="univ">대학 · 모집단위${arrow('univ')}</th>
    <th class="hide-sm">지역</th>
    <th data-sort="cap" class="num">인원${arrow('cap')}</th>
    <th class="num" title="수능+내신 환산점수 (대학마다 만점이 다름)">내 점수</th>
    <th class="num" title="적정 · 예상 · 소신 점수">적정 · 예상 · 소신</th>
    <th data-sort="mine" class="num" title="내 환산점수를 누적 백분위로 바꾼 값 (작을수록 상위)">내 누백${arrow('mine')}</th>
    <th data-sort="cutpct" class="num" title="예상점수의 누적 백분위">예상 누백${arrow('cutpct')}</th>
    <th data-sort="margin" class="num" title="예상 누백 − 내 누백 (클수록 여유)">여유${arrow('margin')}</th>
    <th class="num hide-sm" title="과거 입시 결과(합격권) 누백">${esc(pastLabel)} 입결</th>
  </tr></thead><tbody>`;
  for (let k = 0; k < n; k++) {
    const i = view[k];
    const u = S.units[i];
    const tags = [];
    if (u.sel && u.sel !== '통합선발') tags.push(`<span class="tag">${esc(u.sel)}</span>`);
    if (u.sutam && u.sutam !== '자유선택') tags.push(`<span class="tag warn">${esc(u.sutam)}</span>`);
    if (String(u.kind).startsWith('★')) tags.push(`<span class="tag">${esc(String(u.kind).replace('★', ''))}</span>`);
    const mg = marginPct(i);
    const past = S.lines[b].past[i * np * 2];
    html += `<tr data-i="${i}">
      <td>${badge(i)}</td>
      <td class="c"><span class="gun">${esc(u.gun)}</span></td>
      <td><div class="u-name">${esc(u.univ)}</div><div class="u-major">${esc(u.major)}${tags.join('')}</div></td>
      <td class="hide-sm nowrap"><div>${esc(u.sido)}</div><div class="u-sub">${esc(u.sigun)}</div></td>
      <td class="num">${capText(u.cap)}</td>
      <td class="num mine">${f2(myScore(b, i, 2))}</td>
      <td class="num cut3">${f2(cutAt(b, i, 0))} · <b>${f2(cutAt(b, i, 1))}</b> · ${f2(cutAt(b, i, 2))}</td>
      <td class="num">${f2(myScore(b, i, 3))}</td>
      <td class="num">${f2(cutAt(b, i, 4))}</td>
      <td class="num ${isNum(mg) ? (mg >= 0 ? 'plus' : 'minus') : 'muted'}">${signed(mg)}</td>
      <td class="num hide-sm">${f2(past)}</td>
    </tr>`;
  }
  html += '</tbody></table>';
  $('tableWrap').innerHTML = html;
  const left = view.length - n;
  $('btnMore').hidden = left <= 0;
  $('btnMore').textContent = `${Math.min(100, left)}개 더 보기 (남은 ${left.toLocaleString()}개)`;
}

function wireTable() {
  $('tableWrap').addEventListener('click', (e) => {
    const th = e.target.closest('th[data-sort]');
    if (th) {
      const k = th.dataset.sort;
      S.sort = k === 'margin' ? (S.sort === 'margin-desc' ? 'margin-asc' : 'margin-desc') : k;
      renderResults();
      return;
    }
    const tr = e.target.closest('tr[data-i]');
    if (tr) openDrawer(Number(tr.dataset.i));
  });
  $('btnMore').addEventListener('click', () => { S.shown += 100; renderTable(); });
}

// ------------------------------------------------------------------ 상세 창
function openDrawer(i) {
  const u = S.units[i];
  const b = S.basis;
  const t = S.res.verdictNames[S.res.bases[0].verdict[i]];
  const c = S.cats[i];
  const G = myScore(b, i, 2);
  const J = cutAt(b, i, 0), K = cutAt(b, i, 1), L = cutAt(b, i, 2);
  let meter = '';
  if ([G, J, K, L].every(isNum)) {
    const lo = Math.min(G, L), hi = Math.max(G, J);
    const pad = (hi - lo) * 0.15 || 1;
    const pos = (x) => ((x - (lo - pad)) / (hi - lo + 2 * pad)) * 100;
    meter = `<div class="meter"><div class="track"></div>
      <div class="mk" style="left:${pos(L)}%">소신</div><div class="mk" style="left:${pos(K)}%">예상</div><div class="mk" style="left:${pos(J)}%">적정</div>
      <div class="me" style="left:${pos(G)}%" title="내 점수 ${f2(G)}"></div></div>`;
  }
  const np = S.lines[b].np;
  const pastRows = S.lines[b].pastLabel.map((lab, k) => `<tr><td>${esc(lab)}</td><td>${f2(S.lines[b].past[i * np * 2 + k])}</td><td>${f2(S.lines[b].past[i * np * 2 + np + k])}</td></tr>`).join('');
  const baseRows = S.meta.bases.map((bb, k) => `<tr><td>${esc(bb.label)}</td><td>${f2(myScore(k, i, 3))}</td><td>${f2(cutAt(k, i, 3))}</td><td>${f2(cutAt(k, i, 4))}</td><td>${f2(cutAt(k, i, 5))}</td><td>${esc(S.res.bases[k].rank[i])}</td></tr>`).join('');
  const eng = (u.eng || []).map((x, k) => `<td>${isNum(x) ? x : '-'}</td>`).join('');
  const kv = (label, v) => (v === null || v === undefined || v === '' ? '' : `<dt>${esc(label)}</dt><dd>${esc(v)}</dd>`);
  const w = [u.wK, u.wM, u.wT].map((x) => (x === null || x === undefined ? '-' : x)).join(' / ');
  const r = [u.rK, u.rM, u.rT].map((x) => (isNum(x) ? Math.round(x * 1000) / 10 + '%' : (x ?? '-'))).join(' / ');
  $('drawer').innerHTML = `<button class="btn small close-x" id="dClose" aria-label="닫기" style="color:var(--sky-800);border-color:rgba(3,105,161,.35)">✕ 닫기</button>
    <h2 id="dTitle">${esc(u.univ)}</h2>
    <p class="sub">${esc(u.major)} · ${esc(/^[가나다]$/.test(String(u.gun)) ? u.gun + '군' : u.gun)} · ${esc(u.sido)} ${esc(u.sigun)} · 모집 ${isNum(u.cap) && u.cap >= 1 ? u.cap + '명' : capText(u.cap)}</p>
    <div><span class="badge ${CATS[c].cls}">${esc(t)}</span></div>
    ${meter}
    <dl class="kv">
      <dt>내 점수</dt><dd>${f2(G)} <span class="u-sub">(수능 ${f2(myScore(b, i, 0))} + 내신 ${f2(myScore(b, i, 1))})</span></dd>
      <dt>적정 / 예상 / 소신</dt><dd>${f2(J)} / ${f2(K)} / ${f2(L)}</dd>
      <dt>예상점수와 차이</dt><dd class="${isNum(G - K) ? (G - K >= 0 ? 'plus' : 'minus') : ''}">${signed(G - K)}</dd>
    </dl>
    <h4>누적 백분위 (작을수록 상위)</h4>
    <table class="mini"><thead><tr><th>기준</th><th>내 누백</th><th>적정</th><th>예상</th><th>소신</th><th>전국 등수</th></tr></thead><tbody>${baseRows}</tbody></table>
    <h4>과거 입시 결과 (${esc(S.meta.bases[b].label)} 응시자 기준 누백)</h4>
    <table class="mini"><thead><tr><th>수능</th><th>합격권</th><th>상위 70%</th></tr></thead><tbody>${pastRows}</tbody></table>
    <h4>수능 반영 방법</h4>
    <dl class="kv">
      ${kv('선발 유형', u.sel)}${kv('수학·탐구 지정', u.sutam)}${kv('수능 요소', u.elem ? `${u.elem}${ELEM_TIP[u.elem] ? ` (${ELEM_TIP[u.elem]})` : ''}` : '')}
      ${kv('반영 조합', u.combo)}${kv('필수', u.req)}${kv('선택', u.opt)}${kv('가중 선택', u.wsel)}${kv('탐구 과목 수', u.tamN)}
      <dt>배점 국/수/탐</dt><dd>${esc(w)}</dd><dt>구성비 국/수/탐</dt><dd>${esc(r)}</dd>
      ${kv('대학 구분', u.kind)}${kv('학과 특성', u.trait)}${kv('환산식', u.conv)}
    </dl>
    <h4>영어 등급별 점수 (1등급 대비)</h4>
    <table class="mini"><thead><tr>${[1, 2, 3, 4, 5, 6, 7, 8, 9].map((g) => `<th>${g}</th>`).join('')}</tr></thead><tbody><tr>${eng}</tr></tbody></table>`;
  $('drawer').hidden = false;
  $('drawerBg').hidden = false;
  $('dClose').focus();
}
function closeDrawer() { $('drawer').hidden = true; $('drawerBg').hidden = true; }

// ------------------------------------------------------------------ CSV
function csvCell(v) {
  const s = v === null || v === undefined || (typeof v === 'number' && !Number.isFinite(v)) ? '' : String(v);
  return /[",\n\r]/.test(s) ? '"' + s.replace(/"/g, '""') + '"' : s;
}
function download(name, rows) {
  const text = '﻿' + rows.map((r) => r.map(csvCell).join(',')).join('\r\n');
  const url = URL.createObjectURL(new Blob([text], { type: 'text/csv;charset=utf-8' }));
  const a = document.createElement('a');
  a.href = url;
  a.download = name;
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 2000);
}
const r2 = (x) => (isNum(x) ? Math.round(x * 100) / 100 : '');

function exportCsv() {
  if (!S.res) return;
  const b = S.basis;
  const np = S.lines[b].np;
  const head = ['판정', '모집군', '대학교', '모집단위', '시도', '시군', '모집인원', '수능점수', '내신점수', '수능+내신', '내 누백', '전국등수',
    '적정점수', '예상점수', '소신점수', '적정누백', '예상누백', '소신누백', '여유(예상누백-내누백)',
    ...S.lines[b].pastLabel.map((l) => `입결 ${l} 합격권`), ...S.lines[b].pastLabel.map((l) => `입결 ${l} 상위70%`),
    '대학구분', '학과특성', '선발유형', '수탐선택', '수능요소', '수능조합'];
  const rows = [head];
  for (const i of S.view) {
    const u = S.units[i];
    rows.push([S.res.verdictNames[S.res.bases[0].verdict[i]], u.gun, u.univ, u.major, u.sido, u.sigun, u.cap,
      r2(myScore(b, i, 0)), r2(myScore(b, i, 1)), r2(myScore(b, i, 2)), r2(myScore(b, i, 3)), S.res.bases[b].rank[i],
      r2(cutAt(b, i, 0)), r2(cutAt(b, i, 1)), r2(cutAt(b, i, 2)), r2(cutAt(b, i, 3)), r2(cutAt(b, i, 4)), r2(cutAt(b, i, 5)), r2(marginPct(i)),
      ...Array.from({ length: np * 2 }, (_, k) => r2(S.lines[b].past[i * np * 2 + k])),
      u.kind, u.trait, u.sel, u.sutam, u.elem, u.combo]);
  }
  const who = S.manual || S.cur < 0 ? '직접입력' : `${S.students[S.cur].ban}반${S.students[S.cur].num}번`;
  download(`지원가능_${who}_${S.meta.bases[b].label}기준.csv`, rows);
}

// ------------------------------------------------------------------ 모집단위로 학생 찾기
function fillUnitTab() {
  $('uRun').disabled = !S.students.length || !S.unitPick.length;
  if (!S.students.length) $('uState').textContent = '학생 성적 파일을 불러와야 쓸 수 있습니다.';
  renderUnitList();
  renderUnitPicked();
}

function renderUnitList() {
  const terms = $('uFind').value.trim().split(/\s+/).filter(Boolean);
  if (!terms.length) { $('uList').innerHTML = '<div class="calc-state" style="padding:10px">대학이나 학과 이름을 넣으면 목록이 나옵니다.</div>'; return; }
  const out = [];
  for (let i = 0; i < S.units.length && out.length < 80; i++) {
    const u = S.units[i];
    const hay = (u.univ + ' ' + (u.univS || '') + ' ' + u.major + ' ' + (u.majorS || '')).replace(/\s/g, '');
    if (terms.every((t) => hay.includes(t))) out.push(i);
  }
  $('uList').innerHTML = out.length
    ? out.map((i) => { const u = S.units[i]; return `<button data-i="${i}"><span class="g">${esc(u.gun)}</span>${esc(u.univ)} ${esc(u.major)}<small>${esc(u.sido)}</small></button>`; }).join('')
    : '<div class="calc-state" style="padding:10px">찾는 모집단위가 없습니다.</div>';
}

function renderUnitPicked() {
  $('uPicked').innerHTML = S.unitPick.map((i) => `<button class="chip" aria-pressed="true" data-i="${i}">${esc(S.units[i].univS || S.units[i].univ)} ${esc(S.units[i].majorS || S.units[i].major)}<span class="x">✕</span></button>`).join('');
  $('uRun').disabled = !S.students.length || !S.unitPick.length;
}

async function runBatch() {
  const ban = $('uBan').value;
  const list = S.students.map((s, i) => [s, i]).filter(([s]) => !ban || String(s.ban) === ban);
  if (!list.length || !S.unitPick.length) return;
  const units = [...S.unitPick];
  const students = list.map(([s]) => ({ scores: scoresOf(s) }));
  $('uRun').disabled = true;
  $('uProg').hidden = false;
  const bar = $('uProg').querySelector('i');
  bar.style.width = '0%';
  $('uState').textContent = `0 / ${list.length}명`;
  const t0 = performance.now();
  try {
    const r = await ask('batch', { students, units }, [], (p) => { bar.style.width = (p.done / p.total) * 100 + '%'; $('uState').textContent = `${p.done} / ${p.total}명`; });
    S.batch = { units, rows: list.map(([s, i], k) => ({ st: s, idx: i, res: r.rows[k] })), sortU: -1 };
    $('uState').textContent = `${list.length}명 계산 ${((performance.now() - t0) / 1000).toFixed(1)}초`;
    $('uCsv').disabled = false;
    renderBatch();
  } catch (e) {
    toast('계산하지 못했습니다: ' + e.message);
    $('uState').textContent = '';
  } finally {
    $('uProg').hidden = true;
    $('uRun').disabled = false;
  }
}

// 학생 파일 값 그대로의 입력 (고친 점수는 쓰지 않음)
function scoresOf(st) {
  const save = { g: S.g, gFile: S.gFile, fileInfo: S.fileInfo, notes: S.notes };
  groupsFromStudent(st);
  const sc = scoresFromGroups();
  Object.assign(S, save);
  return sc;
}

function renderBatch() {
  const B = S.batch;
  if (!B) return;
  const b = S.basis;
  const only = $('uOnlyOk').checked;
  let rows = B.rows.filter((r) => !only || r.res.some((x) => catOf(x[0]) <= 2));
  if (B.sortU >= 0) {
    const k = B.sortU;
    rows = rows.slice().sort((p, q) => (q.res[k][1] ?? -Infinity) - (p.res[k][1] ?? -Infinity));
  }
  const units = B.units.map((i) => S.units[i]);
  $('uTitle').innerHTML = `학생 ${rows.length}명 <small>/ ${B.rows.length}명 · 누백은 ${esc(S.meta.bases[b].label)} 기준 · 모집단위 이름을 누르면 그 점수 순</small>`;
  let html = `<table class="res"><thead><tr><th>반</th><th>번호</th><th>이름</th>${units.map((u, k) => `<th data-u="${k}" style="cursor:pointer" title="${esc(u.univ + ' ' + u.major)}">${esc(u.univS || u.univ)}<br>${esc(u.majorS || u.major)}${B.sortU === k ? ' ▼' : ''}</th>`).join('')}</tr></thead><tbody>`;
  for (const r of rows) {
    html += `<tr><td>${r.st.ban}</td><td>${r.st.num}</td><td>${esc(r.st.name)}</td>`;
    for (const x of r.res) {
      const c = catOf(x[0]);
      const why = c === 4 ? `<span class="u-sub">${esc(outReason(x[0]))}</span> ` : '';
      html += `<td><span class="badge ${CATS[c].cls}" title="${esc(x[0])}">${CATS[c].label}</span> ${why}<span class="u-sub">${f2(x[1])} · 누백 ${f2(x[2 + b])}</span></td>`;
    }
    html += '</tr>';
  }
  html += '</tbody></table>';
  $('uTable').innerHTML = rows.length ? html : '<div class="empty">조건에 맞는 학생이 없습니다.</div>';
}

function exportBatch() {
  const B = S.batch;
  if (!B) return;
  const b = S.basis;
  const head = ['반', '번호', '이름'];
  for (const i of B.units) { const u = S.units[i]; head.push(`${u.univ} ${u.major} 판정`, `${u.univ} ${u.major} 점수`, `${u.univ} ${u.major} 누백`); }
  const rows = [head];
  for (const r of B.rows) {
    const line = [r.st.ban, r.st.num, r.st.name];
    for (const x of r.res) line.push(x[0], r2(x[1]), r2(x[2 + b]));
    rows.push(line);
  }
  download(`모집단위별_학생_${$('uBan').value ? $('uBan').value + '반' : '전체'}.csv`, rows);
}

function wireUnitTab() {
  let t = 0;
  $('uFind').addEventListener('input', () => { clearTimeout(t); t = setTimeout(renderUnitList, 120); });
  $('uList').addEventListener('click', (e) => {
    const b = e.target.closest('button[data-i]');
    if (!b) return;
    const i = Number(b.dataset.i);
    if (S.unitPick.includes(i)) return;
    if (S.unitPick.length >= 8) { toast('모집단위는 8개까지 고를 수 있습니다.'); return; }
    S.unitPick.push(i);
    renderUnitPicked();
  });
  $('uPicked').addEventListener('click', (e) => {
    const b = e.target.closest('[data-i]');
    if (!b) return;
    S.unitPick = S.unitPick.filter((x) => x !== Number(b.dataset.i));
    renderUnitPicked();
  });
  $('uRun').addEventListener('click', runBatch);
  $('uOnlyOk').addEventListener('change', renderBatch);
  $('uCsv').addEventListener('click', exportBatch);
  $('uTable').addEventListener('click', (e) => {
    const th = e.target.closest('th[data-u]');
    if (!th || !S.batch) return;
    const k = Number(th.dataset.u);
    S.batch.sortU = S.batch.sortU === k ? -1 : k;
    renderBatch();
  });
}

// ------------------------------------------------------------------ 연결
function selectTab(which) {
  const st = which === 'student';
  $('tabStudent').setAttribute('aria-selected', String(st));
  $('tabUnit').setAttribute('aria-selected', String(!st));
  $('viewStudent').hidden = !st;
  $('viewUnit').hidden = st;
}

function findStudent(q) {
  const s = q.trim();
  if (!s) return -1;
  const m = /^(\d+)\s*[-반.\s]\s*(\d+)/.exec(s);
  if (m) return S.students.findIndex((x) => x.ban === +m[1] && x.num === +m[2]);
  const name = s.replace(/^\d+-\d+\s*/, '');
  return S.students.findIndex((x) => x.name && x.name.includes(name));
}

function init() {
  wireDrop('dropAnalyzer', 'fileAnalyzer');
  wireDrop('dropStudents', 'fileStudents');
  wireFilters();
  wireTable();
  wireUnitTab();
  $('btnStart').addEventListener('click', () => startWork(false));
  $('btnManual').addEventListener('click', () => { S.g = {}; startWork(true); });
  $('btnFiles').addEventListener('click', () => { $('workspace').hidden = true; $('setup').hidden = false; $('btnStart').textContent = '돌아가기'; window.scrollTo(0, 0); });
  $('btnPrint').addEventListener('click', () => window.print());
  $('forgetAnalyzer').addEventListener('click', async () => { await removeFile('analyzer').catch(() => {}); $('forgetAnalyzer').hidden = true; toast('기억한 분석기 파일을 지웠습니다.'); });
  $('forgetStudents').addEventListener('click', async () => { await removeFile('students').catch(() => {}); $('forgetStudents').hidden = true; $('rememberStudents').checked = false; toast('기억한 성적 파일을 지웠습니다.'); });
  $('rememberStudents').addEventListener('change', async (e) => { if (!e.target.checked) { await removeFile('students').catch(() => {}); $('forgetStudents').hidden = true; } });
  $('rememberAnalyzer').addEventListener('change', async (e) => { if (!e.target.checked) { await removeFile('analyzer').catch(() => {}); $('forgetAnalyzer').hidden = true; } });
  $('selBan').addEventListener('change', (e) => {
    const ban = Number(e.target.value);
    const i = S.students.findIndex((s) => s.ban === ban);
    if (i >= 0) selectStudent(i);
  });
  $('selNum').addEventListener('change', (e) => selectStudent(Number(e.target.value)));
  $('prevStu').addEventListener('click', () => selectStudent(Math.max(0, S.cur - 1)));
  $('nextStu').addEventListener('click', () => selectStudent(Math.min(S.students.length - 1, S.cur + 1)));
  $('findStu').addEventListener('change', (e) => {
    const i = findStudent(e.target.value);
    if (i >= 0) { selectStudent(i); e.target.value = ''; } else toast('그런 학생을 찾지 못했습니다.');
  });
  $('scoreBody').addEventListener('input', onScoreInput);
  $('scoreBody').addEventListener('change', onScoreInput);
  $('btnReset').addEventListener('click', () => { if (S.cur >= 0) selectStudent(S.cur); });
  $('btnCsv').addEventListener('click', exportCsv);
  $('tabStudent').addEventListener('click', () => selectTab('student'));
  $('tabUnit').addEventListener('click', () => selectTab('unit'));
  $('drawerBg').addEventListener('click', closeDrawer);
  $('drawer').addEventListener('click', (e) => { if (e.target.id === 'dClose') closeDrawer(); });
  document.addEventListener('keydown', (e) => {
    if (e.key === 'Escape' && !$('drawer').hidden) closeDrawer();
    if (e.target.matches('input, select, textarea') || $('workspace').hidden || $('viewStudent').hidden) return;
    if (e.altKey && e.key === 'ArrowDown') { e.preventDefault(); $('nextStu').click(); }
    if (e.altKey && e.key === 'ArrowUp') { e.preventDefault(); $('prevStu').click(); }
  });
  window.addEventListener('beforeprint', () => { if (S.view.length > S.shown) { S.printShown = S.shown; S.shown = S.view.length; renderTable(); } });
  window.addEventListener('afterprint', () => { if (S.printShown) { S.shown = S.printShown; S.printShown = 0; renderTable(); } });
  if (!('DecompressionStream' in window)) {
    setStatus('stAnalyzer', 'err', '이 브라우저는 엑셀 압축 풀기를 지원하지 않습니다. 최신 크롬·엣지·웨일·사파리를 써 주세요.');
    return;
  }
  restoreRemembered();
}

init();

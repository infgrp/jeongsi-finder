// 화면: 파일 고르기, 학생 고르기, 점수·내신 고치기, 필터·정렬, 상세 보기, CSV, 지원 계획·상담지, 모집단위 비교, 모집단위로 학생 찾기
// 모든 계산은 이 브라우저 안(작업자 스레드)에서 한다. 네트워크를 쓰지 않는다.
import { readStudents } from './students.js';
import { subjectKey } from './subjects.js';
import { saveFile, loadFile, removeFile, savePlan, removePlan, allPlans, clearPlans } from './store.js';
import { studentTemplate, makeXlsx } from './xlsxwrite.js';
import { SyncClient, deriveKeys, hiddenName, mergePlan, samePlan, sha256hex, roomIdOk } from './sync.js';
import { readXlsxGrids, analyze, extract, match, findUniv, baseUniv, mergeCaps } from './caps.js';
import { SYNC_URL } from './config.js';

const $ = (id) => document.getElementById(id);
const ESC = { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' };
const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ESC[c]);
const isNum = (x) => typeof x === 'number' && Number.isFinite(x);
const f2 = (x) => (isNum(x) ? x.toFixed(2) : '-');
// 분석기는 아직 모르는 인원(수시 이월 등)을 0.01 로 적어 둔다
const capText = (c) => (isNum(c) ? (c > 0 && c < 1 ? '<span title="인원 미정 (분석기 값 ' + c + ')">미정</span>' : String(c)) : '-');
// 대학이 알린 인원으로 바꾼 곳은 표시를 달고, 처음 값과 출처를 알려 준다
const capHtml = (u) => (u.capBy ? `<span class="capnew${u.cap ? '' : ' none'}" title="${esc(`대학이 알린 인원 (${u.capBy.src || '직접 넣음'}) · 분석기 값: ${String(u.gun0)} ${u.cap0 > 0 && u.cap0 < 1 ? '미정' : u.cap0}`)}">${u.cap ? u.cap : '없음'}</span>` : capText(u.cap));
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

const Sync = { client: null, name: '', dirty: new Set(), capDirty: new Set(), files: {}, busy: false, again: false, timer: 0, last: 0, err: '' };
const S = {
  caps: {},         // 대학이 알린 모집인원: { '대학|모집단위|처음 군': { c: 인원(null 이면 되돌림), g: 군, src, t, by } }
  snap: new Map(),  // 계획의 지난번 모습 (바뀐 곳 찾기용)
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
  plans: new Map(),   // 학생 열쇠 -> { key, ban, num, name, nsn: { 내신입력 행: 값 }, items: [...] }
  ukIdx: new Map(),   // '대학|모집단위|군' -> 모집단위 번호 (분석기 판이 바뀌어도 계획을 찾기 위해)
  slots: [],          // 분석기 내신 입력 칸
  slotOfConv: new Map(),
  cmp: [],            // 비교할 모집단위 (최대 3)
  level: 'mid',       // 수준 맞춤
  folded: 0,
};
S.sort = 'fit';

// 수준 맞춤: 학생 누백보다 예상 누백이 지나치게 큰(너무 쉬운) 모집단위를 접는다.
// 예상누백 > 내누백 × k + f 이면 접음. 예) 보통에서 내 누백 2 → 예상누백 9 넘는 곳은 접음
const LEVELS = {
  narrow: { k: 1.6, f: 2, label: '좁게' },
  mid: { k: 2.5, f: 4, label: '보통' },
  wide: { k: 4, f: 8, label: '넓게' },
  off: null,
};

const stuKey = (st) => `${st.ban}-${st.num}-${st.name || ''}`;
const curKey = () => (S.manual || S.cur < 0 ? 'manual' : stuKey(S.students[S.cur]));
// 군은 분석기에 적힌 처음 값으로 부른다: 이월로 군이 정해져도(수시이월 → 다군) 담아 둔 계획을 그대로 찾는다
const ukOf = (u) => `${u.univ}|${u.major}|${u.gun0 ?? u.gun}`;
const gunLabel = (g) => (/^[가나다]$/.test(String(g)) ? g + '군' : String(g ?? ''));
const isGND = (g) => /^[가나다]$/.test(String(g));

function planOf(key, create = false) {
  let rec = S.plans.get(key);
  if (!rec && create) {
    const st = key === 'manual' ? null : S.students.find((x) => stuKey(x) === key);
    rec = { key, ban: st ? st.ban : null, num: st ? st.num : null, name: st ? st.name : '직접 넣은 점수', nsn: {}, items: [], updated: 0 };
    S.plans.set(key, rec);
  }
  return rec || null;
}
// 계획에서 무엇이 바뀌었는지: 지난번 모습(S.snap)과 견주어 바뀐 모집단위·내신 칸에 시각을 찍고, 뺀 것은 '뺀 시각'을 남긴다.
// 여러 기기의 계획을 합칠 때 이 시각으로 나중에 고친 쪽을 고른다 (js/sync.js mergePlan).
const snapOf = (rec) => ({ items: Object.fromEntries(rec.items.map((x) => [x.uk, x.status + '|' + (x.memo || '')])), nsn: { ...rec.nsn } });
function stampChanges(rec) {
  const now = Date.now();
  const prev = S.snap.get(rec.key) || { items: {}, nsn: {} };
  const cur = snapOf(rec);
  for (const it of rec.items) if (prev.items[it.uk] !== cur.items[it.uk]) { it.t = now; if (Sync.name) it.by = Sync.name; }
  for (const uk of Object.keys(prev.items)) if (!(uk in cur.items)) { rec.gone = rec.gone || {}; rec.gone[uk] = now; }
  if (rec.gone) for (const uk of Object.keys(cur.items)) delete rec.gone[uk];
  for (const r of new Set([...Object.keys(prev.nsn), ...Object.keys(cur.nsn)])) if (prev.nsn[r] !== cur.nsn[r]) { rec.nst = rec.nst || {}; rec.nst[r] = now; }
  S.snap.set(rec.key, cur);
}
function persist(rec) {
  rec.updated = Date.now();
  stampChanges(rec);
  const shared = !!Sync.client && rec.key !== 'manual';         // 상담방에 올릴 기록: 비어도 '뺀 시각'을 전하려고 남겨 둔다
  if (shared) { Sync.dirty.add(rec.key); syncSoon(); }
  const empty = !rec.items.length && !Object.keys(rec.nsn).length && !shared;
  if (empty) { S.plans.delete(rec.key); S.snap.delete(rec.key); removePlan(rec.key).catch(() => {}); return; }
  S.plans.set(rec.key, rec);
  savePlan(rec).catch(() => toast('이 브라우저에 계획을 저장하지 못했습니다(저장 공간 부족 등).'));
}
const naesinOf = (key) => { const r = S.plans.get(key); return r ? { ...r.nsn } : {}; };
const itemOf = (key, i) => { const r = S.plans.get(key); if (!r) return null; const k = ukOf(S.units[i]); return r.items.find((x) => x.uk === k) || null; };
const slotOf = (u) => S.slotOfConv.get(String(u.conv ?? '')) || null;
const isGyodae = (u) => String(u.kind) === '★교대';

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

async function loadAnalyzer(buf, info, remember, picked = false) {
  const fileRec = { name: info.name, size: info.size, lastModified: info.lastModified, blob: new Blob([buf]) };
  $('btnStart').disabled = true;
  $('btnManual').disabled = true;
  setStatus('stAnalyzer', '', `<b>${esc(info.name)}</b> 읽는 중…`, 3);
  if (remember) {
    try {
      await saveFile('analyzer', { name: info.name, size: info.size, lastModified: info.lastModified, blob: new Blob([buf]) });
      keepStorage();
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
    for (const u of S.units) { u.gun0 = u.gun; u.cap0 = u.cap; }
    S.keys = new Set(meta.subjects.filter((s) => !s.formula).map((s) => s.key));
    S.ukIdx = new Map(S.units.map((u, i) => [ukOf(u), i]));
    applyCaps();
    $('btnCaps').hidden = false;
    S.slots = meta.naesin || [];
    S.slotOfConv = new Map();
    for (const sl of S.slots) {
      sl.univs = [...new Set(S.units.filter((u) => sl.convs.includes(String(u.conv ?? ''))).map((u) => u.univ))];
      for (const c of sl.convs) S.slotOfConv.set(c, sl);
    }
    S.cmp = S.cmp.filter((i) => i < S.units.length);
    S.analyzerInfo = info;
    $('anTitle').textContent = meta.title || info.name;
    const warn = meta.warnings.length ? `<br>⚠ ${esc(meta.warnings.join(', '))}` : '';
    const auth = meta.status ? `<br>분석기 표시: ${esc(meta.status)}` : '';
    setStatus('stAnalyzer', 'ok', `✔ <b>${esc(meta.title || info.name)}</b><br>모집단위 ${S.units.length.toLocaleString()}개 · 준비 ${(r.ms / 1000).toFixed(1)}초${auth}${warn}`);
    $('btnStart').disabled = false;
    $('btnManual').disabled = false;
    S.analyzerFile = fileRec;
    if (S.students.length) refreshStudentStatus();
    onAnalyzerReady();
    autoStart();
    if (picked) offerUpload('analyzer');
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

async function loadStudentsFile(buf, info, remember, picked = false) {
  setStatus('stStudents', '', `<b>${esc(info.name)}</b> 읽는 중…`);
  try {
    const { students } = await readStudents(new Uint8Array(buf));
    S.students = students;
    S.studentsFile = { name: info.name, size: info.size, lastModified: info.lastModified, blob: new Blob([buf]) };
    refreshStudentStatus(info.name);
    if (remember) {
      try { await saveFile('students', { name: info.name, size: info.size, lastModified: info.lastModified, blob: new Blob([buf]) }); $('forgetStudents').hidden = false; keepStorage(); }
      catch { toast('이 기기에 성적 파일을 기억하지 못했습니다(저장 공간 부족 등). 다음에 다시 골라야 합니다.'); }
    }
    if (!$('workspace').hidden) startWork(false);
    else autoStart();
    if (picked) offerUpload('students');
  } catch (e) {
    setStatus('stStudents', 'err', '✖ ' + esc(e.message));
  }
}

function routeFile(file) {
  if (!file) return;
  S.autoStart = false;                  // 직접 파일을 고르기 시작했으면 자동으로 넘어가지 않는다
  const n = file.name.toLowerCase();
  const info = { name: file.name, size: file.size, lastModified: file.lastModified };
  file.arrayBuffer().then((buf) => {
    if (n.endsWith('.xlsb')) loadAnalyzer(buf, info, $('rememberAnalyzer').checked, true);
    else if (n.endsWith('.xlsx')) loadStudentsFile(buf, info, $('rememberStudents').checked, true);
    else if (n.endsWith('.pdf')) { if (S.meta) openCaps([file]); else toast('분석기 파일을 먼저 불러온 뒤 모집인원 PDF를 넣어 주세요.'); }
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

// 기억해 둔 두 파일이 모두 돌아왔으면 파일 고르는 화면을 건너뛰고 바로 학생 고르는 화면을 연다 (열 때 한 번만)
function autoStart() {
  if (!S.autoStart || !S.meta || !S.students.length || !$('workspace').hidden) return;
  S.autoStart = false;
  startWork(false);
}

// 설치한 앱(독립 창)으로 열었는가. 설치해 쓰는 기기는 개인 기기로 보고 성적 파일도 기본으로 기억한다.
const isInstalledApp = () => ['standalone', 'minimal-ui', 'window-controls-overlay'].some((m) => matchMedia(`(display-mode: ${m})`).matches) || navigator.standalone === true;
const PREF_STUDENTS = 'jeongsi-finder.rememberStudents';
function readPref(key, dflt = null) { try { return localStorage.getItem(key) ?? dflt; } catch { return dflt; } }
function writePref(key, on) { try { localStorage.setItem(key, on ? '1' : '0'); } catch { /* 무시 */ } }
// 브라우저가 저장 공간이 모자랄 때 기억한 파일을 지우지 않도록 요청한다
function keepStorage() { try { navigator.storage?.persist?.().catch(() => {}); } catch { /* 무시 */ } }

// 성적 파일이 없을 때 첫 화면에 까닭과 할 일을 알린다 (분석기만 기억되어 있으면 학생을 고를 수 없으므로)
function noteNoStudents() {
  if (S.students.length || $('stStudents').classList.contains('err')) return;
  const why = S.hadAnalyzer ? '분석기 파일은 기억해 두었지만 <b>성적 파일은 이 기기에 기억되어 있지 않습니다.</b> ' : '';
  setStatus('stStudents', 'warn', `${why}학생을 고르려면 성적 파일을 골라 주세요.${$('rememberStudents').checked ? '' : " 아래 '이 기기에 기억하기'를 켜면 다음부터 다시 고르지 않아도 됩니다."}`);
}

async function restoreRemembered() {
  const pref = readPref(PREF_STUDENTS);
  $('rememberStudents').checked = pref === null ? isInstalledApp() : pref === '1';
  const a = await loadFile('analyzer');
  if (a && a.blob) {
    $('forgetAnalyzer').hidden = false;
    setStatus('stAnalyzer', '', `기억한 파일 <b>${esc(a.name)}</b> 불러오는 중…`, 2);
    S.hadAnalyzer = true;
    S.autoStart = true;                  // 성적 파일도 기억되어 있으면 준비되는 대로 바로 시작
    loadAnalyzer(await a.blob.arrayBuffer(), a, false);
  }
  const s = await loadFile('students');
  if (s && s.blob) {
    $('forgetStudents').hidden = false;
    $('rememberStudents').checked = true;
    loadStudentsFile(await s.blob.arrayBuffer(), s, false);
  } else if (S.hadAnalyzer) {
    noteNoStudents();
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
  S.started = true;
  $('setup').hidden = true;
  $('workspace').hidden = false;
  $('btnFiles').hidden = false;
  $('btnPrint').hidden = false;
  $('pickFile').hidden = S.manual;
  $('pickNone').hidden = !!S.students.length;          // 성적 파일이 없으면 작업 화면에서도 바로 고를 수 있게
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
  updateTabCounts();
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
    const r = await ask('compute', { scores: scoresFromGroups(), naesin: naesinOf(curKey()) });
    if (my !== S.calcSeq) return;
    S.res = r;
    const cats = new Uint8Array(S.units.length);
    const vcat = r.verdictNames.map(catOf);
    const v0 = r.bases[0].verdict;
    for (let i = 0; i < cats.length; i++) cats[i] = vcat[v0[i]];
    S.cats = cats;
    $('calcState').textContent = `계산 ${r.ms} ms`;
    renderDerived();
    renderNaesin();
    S.shown = 100;
    renderResults();
    if (!$('viewPlan').hidden) renderPlan();
    if (!$('viewCmp').hidden) renderCmp();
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

// 지원선까지 점수 차: 적정 이상이면 '적정 +x', 아니면 바로 위 선까지 모자란 점수
const LINE = ['적정', '예상', '소신'];
function gapOf(b, i, G = myScore(b, i, 2)) {
  const c = [cutAt(b, i, 0), cutAt(b, i, 1), cutAt(b, i, 2)];
  if (!isNum(G) || !c.every(isNum)) return { txt: '-', cls: 'muted', key: Infinity, d: NaN };
  if (G >= c[0]) return { txt: `적정 +${(G - c[0]).toFixed(2)}`, cls: 'plus', key: 1e9 + (G - c[0]), d: G - c[0], line: 0 };
  const k = G >= c[1] ? 0 : G >= c[2] ? 1 : 2;
  return { txt: `${LINE[k]}까지 −${(c[k] - G).toFixed(2)}`, cls: k === 2 ? 'minus' : 'near', key: c[k] - G, d: G - c[k], line: k };
}
function tooEasy(i) {
  const L = LEVELS[S.level];
  if (!L) return false;
  const mp = myScore(S.basis, i, 3), cp = cutAt(S.basis, i, 4);
  return isNum(mp) && isNum(cp) && cp > mp * L.k + L.f;
}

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
  const fit = new Float64Array(S.units.length);
  if (S.sort === 'fit') for (const i of view) { const m = marginPct(i); fit[i] = isNum(m) ? Math.abs(m) : Infinity; }
  const gk = new Float64Array(S.units.length);
  if (S.sort === 'gap') for (const i of view) gk[i] = gapOf(b, i).key;
  const by = {
    fit: (i, j) => fit[i] - fit[j] || cmpNum(cutAt(b, i, 4), cutAt(b, j, 4)),
    gap: (i, j) => gk[i] - gk[j] || cmpNum(cutAt(b, i, 4), cutAt(b, j, 4)),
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
  let folded = 0;
  for (let i = 0; i < S.units.length; i++) {
    const u = S.units[i];
    if (!passFilters(u, f, terms, true, i)) continue;
    if (tooEasy(i)) { if (f.verdict.has(S.cats[i])) folded++; continue; }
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
  S.folded = folded;
  $('resTitle').innerHTML = `조건에 맞는 모집단위 ${view.length.toLocaleString()}개<small>누백은 ${esc(bl.label)} 응시자 기준</small>`;
  $('foldNote').innerHTML = folded
    ? `학생 수준보다 지나치게 쉬운 ${folded.toLocaleString()}곳은 접어 두었습니다 (수준 맞춤: ${LEVELS[S.level].label}). <button class="linkbtn" data-level="off">모두 펼치기</button>`
    : (S.level === 'off' ? '수준 맞춤을 끈 상태입니다. <button class="linkbtn" data-level="mid">보통으로 켜기</button>' : '');
  $('levelSel').value = S.level;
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
  const key = curKey();
  const rec = S.plans.get(key);
  const saved = new Map(rec ? rec.items.map((x) => [x.uk, x.status]) : []);
  let html = `<table class="res"><thead><tr>
    <th class="c" title="지원 계획에 담기">담기</th>
    <th data-sort="verdict">판정${arrow('verdict')}</th>
    <th data-sort="gun">군${arrow('gun')}</th>
    <th data-sort="univ">대학 · 모집단위${arrow('univ')}</th>
    <th class="hide-sm">지역</th>
    <th data-sort="cap" class="num">인원${arrow('cap')}</th>
    <th class="num" title="수능+내신 환산점수 (대학마다 만점이 다름)">내 점수</th>
    <th class="num" title="적정 · 예상 · 소신 점수">적정 · 예상 · 소신</th>
    <th data-sort="gap" class="num" title="바로 위 지원선까지 모자란 환산점수 (적정 이상이면 적정보다 높은 점수)">점수 차${arrow('gap')}</th>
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
    const gp = gapOf(b, i);
    const sv = saved.get(ukOf(u));
    html += `<tr data-i="${i}"${sv ? ' class="saved"' : ''}>
      <td class="c"><button class="star${sv === 'apply' ? ' apply' : ''}" data-star="${i}" aria-pressed="${!!sv}" title="${sv ? (sv === 'apply' ? '지원으로 정함 (누르면 계획에서 뺌)' : '계획에 담김 (누르면 뺌)') : '지원 계획에 담기'}">${sv ? '★' : '☆'}</button></td>
      <td>${badge(i)}</td>
      <td class="c"><span class="gun">${esc(u.gun)}</span></td>
      <td><div class="u-name">${esc(u.univ)}</div><div class="u-major">${esc(u.major)}${tags.join('')}</div></td>
      <td class="hide-sm nowrap"><div>${esc(u.sido)}</div><div class="u-sub">${esc(u.sigun)}</div></td>
      <td class="num">${capHtml(u)}</td>
      <td class="num mine">${f2(myScore(b, i, 2))}</td>
      <td class="num cut3">${f2(cutAt(b, i, 0))} · <b>${f2(cutAt(b, i, 1))}</b> · ${f2(cutAt(b, i, 2))}</td>
      <td class="num gap ${gp.cls}">${gp.txt}</td>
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
    const star = e.target.closest('[data-star]');
    if (star) {
      const i = Number(star.dataset.star);
      if (itemOf(curKey(), i)) unsaveUnit(i); else saveUnit(i, 'cand');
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
  $('drawer').innerHTML = `<button class="btn small close-x" id="dClose" aria-label="닫기">✕ 닫기</button>
    <h2 id="dTitle">${esc(u.univ)}</h2>
    <p class="sub">${esc(u.major)} · ${esc(/^[가나다]$/.test(String(u.gun)) ? u.gun + '군' : u.gun)} · ${esc(u.sido)} ${esc(u.sigun)} · 모집 ${capHtml(u)}${isNum(u.cap) && u.cap >= 1 ? '명' : ''}</p>
    <div><span class="badge ${CATS[c].cls}">${esc(t)}</span></div>
    ${drawerActions(i)}
    ${meter}
    <dl class="kv">
      <dt>내 점수</dt><dd>${f2(G)} <span class="u-sub">(수능 ${f2(myScore(b, i, 0))} + 내신 ${f2(myScore(b, i, 1))})</span></dd>
      <dt>적정 / 예상 / 소신</dt><dd>${f2(J)} / ${f2(K)} / ${f2(L)}</dd>
      <dt>지원선과 차이</dt><dd>적정 <span class="${isNum(G - J) ? (G - J >= 0 ? 'plus' : 'minus') : ''}">${signed(G - J)}</span> · 예상 <span class="${isNum(G - K) ? (G - K >= 0 ? 'plus' : 'minus') : ''}">${signed(G - K)}</span> · 소신 <span class="${isNum(G - L) ? (G - L >= 0 ? 'plus' : 'minus') : ''}">${signed(G - L)}</span></dd>
    </dl>
    ${drawerNaesin(i)}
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
function closeDrawer() { $('drawer').hidden = true; $('drawerBg').hidden = true; S.drawerI = -1; }

function drawerActions(i) {
  S.drawerI = i;
  const u = S.units[i];
  const it = itemOf(curKey(), i);
  const inCmp = S.cmp.includes(i);
  const apply = it && it.status === 'apply';
  return `<div class="d-actions">
      <button class="btn small ${it ? 'on' : ''}" data-act="save">${it ? '★ 계획에 담김 · 빼기' : '☆ 지원 계획에 담기'}</button>
      ${isGND(u.gun) ? `<button class="btn small ${apply ? 'on' : ''}" data-act="apply">${apply ? `✔ ${gunLabel(u.gun)} 지원으로 정함` : `${gunLabel(u.gun)} 지원으로 정하기`}</button>` : ''}
      <button class="btn small ${inCmp ? 'on' : ''}" data-act="cmp">${inCmp ? '⇆ 비교에서 빼기' : '⇆ 비교에 넣기'}</button>
    </div>
    ${it ? `<label class="d-memo">상담 메모<textarea class="memo" data-act="memo" rows="2" placeholder="예: 학생 희망 1순위, 부모님과 상의 필요">${esc(it.memo || '')}</textarea></label>` : ''}`;
}

function nsHint(sl, short = false) {
  if (sl.max !== null) return `만점 ${sl.max}`;
  if (short) {
    // '평균 이상 → 0 · … · 극히 불리 → -6' 을 '0 / -3 / -6' 처럼 줄인다
    const nums = [...new Set(S.slots.filter((x) => x.hint && x.univs.some((v) => sl.univs.includes(v))).map((x) => (/→\s*(-?\d+(\.\d+)?)/.exec(x.hint) || [])[1]).filter(Boolean))];
    if (nums.length) return `교과평가 ${nums.join(' / ')}`;
  }
  // 서울대 교과평가처럼 만점 대신 안내 글이 있는 칸: 같은 대학 칸들의 안내를 모은다
  const hints = S.slots.filter((x) => x.hint && x.univs.some((v) => sl.univs.includes(v))).map((x) => x.hint);
  return hints.length ? hints.join(' · ') : '';
}
const r2s = (x) => String(Math.round(x * 100) / 100);
function nsNow(row) { return S.res && S.res.naesin ? S.res.naesin.find((x) => x.row === row) || null : null; }

function naesinInput(sl, rec, cls = 'inp', short = false) {
  const now = nsNow(sl.row);
  const v = rec && isNum(rec.nsn[sl.row]) ? rec.nsn[sl.row] : '';
  const def = now && isNum(now.def) ? r2s(now.def) : '';
  const ph = short ? def : def ? `기본 ${def}` : '기본값 없음';
  return `<input class="${cls}" type="number" step="any" data-ns="${sl.row}" value="${v}" placeholder="${ph}" title="비우면 분석기 기본값${def ? ' ' + def : ''}" aria-label="${esc(sl.name)} 내신">`;
}

function drawerNaesin(i) {
  const u = S.units[i];
  const sl = slotOf(u);
  if (sl) {
    const rec = S.plans.get(curKey());
    const now = nsNow(sl.row);
    return `<h4>내신 (이 모집단위는 내신을 반영합니다)</h4>
      <div class="ns-one">${naesinInput(sl, rec, 'inp light')}<span class="u-sub">${esc(nsHint(sl))}${now && isNum(now.val) ? ` · 지금 쓰인 값 ${r2s(now.val)}` : ''}</span></div>
      <p class="u-sub">비우면 분석기 기본값으로 계산합니다. 같은 칸을 쓰는 환산식: ${esc(sl.convs.join(', '))}</p>`;
  }
  if (isGyodae(u)) return `<h4>내신</h4><p class="u-sub">이 분석기는 교대를 수능 환산점수만으로 판정합니다. 학생부(내신) 반영 방법은 모집 요강에서 따로 확인하세요. 내신 등급은 상담 메모에 적어 둘 수 있습니다.</p>`;
  return '';
}

// ------------------------------------------------------------------ 지원 계획 담기
function saveUnit(i, status = 'cand', quiet = false) {
  const key = curKey();
  const rec = planOf(key, true);
  const u = S.units[i];
  const k = ukOf(u);
  let it = rec.items.find((x) => x.uk === k);
  const isNew = !it;
  if (!it) { it = { uk: k, univ: u.univ, major: u.major, gun: String(u.gun ?? ''), status: 'cand', memo: '', at: Date.now() }; rec.items.push(it); }
  if (status === 'apply' && isGND(it.gun)) {
    for (const x of rec.items) if (x.gun === it.gun && x.status === 'apply') x.status = 'cand';
    it.status = 'apply';
  } else it.status = 'cand';
  persist(rec);
  refreshMarks();
  if (quiet) return;
  if (isNew) toast(`${u.univ} ${u.major} — ${status === 'apply' ? gunLabel(u.gun) + ' 지원으로 정했습니다' : '지원 계획에 담았습니다'}`);
  const sl = slotOf(u);
  if (sl && !isNum(rec.nsn[sl.row])) askNaesin(i, sl);
  else if (isNew && isGyodae(u)) askGyodae(i);
}
function unsaveUnit(i) {
  const rec = S.plans.get(curKey());
  if (!rec) return;
  const k = ukOf(S.units[i]);
  rec.items = rec.items.filter((x) => x.uk !== k);
  persist(rec);
  refreshMarks();
}
function refreshMarks() {
  if (S.res) renderTable();
  if (S.drawerI >= 0 && !$('drawer').hidden) openDrawer(S.drawerI);
  if (!$('viewPlan').hidden) renderPlan();
  if (!$('viewCmp').hidden) renderCmp();
  renderNaesin();
  updateTabCounts();
}
function setNaesinValue(row, v) {
  const rec = planOf(curKey(), true);
  if (isNum(v)) rec.nsn[row] = v; else delete rec.nsn[row];
  persist(rec);
}

// 대화 상자 (내신 넣기 등)
function openDlg(html, onOk) {
  const d = $('dlg');
  d.classList.remove('wide');
  d.dataset.kind = '';
  d.innerHTML = html;
  d.hidden = false;
  $('dlgBg').hidden = false;
  const first = d.querySelector('input, textarea');
  (first || d.querySelector('button')).focus();
  const close = () => { d.hidden = true; $('dlgBg').hidden = true; d.onclick = null; d.onkeydown = null; };
  d.onclick = (e) => {
    const b = e.target.closest('button[data-dlg]');
    if (!b) return;
    if (b.dataset.dlg === 'ok') onOk(d);
    close();
  };
  d.onkeydown = (e) => {
    if (e.key === 'Escape') close();
    if (e.key === 'Enter' && e.target.tagName === 'INPUT') { onOk(d); close(); }
  };
}

function askNaesin(i, sl) {
  const u = S.units[i];
  const now = nsNow(sl.row);
  const same = S.units.filter((x) => sl.convs.includes(String(x.conv ?? ''))).length;
  const def = now && isNum(now.def) ? r2s(now.def) : '';
  openDlg(`<h3>내신을 넣어 주세요</h3>
    <p><b>${esc(u.univ)} ${esc(u.major)}</b>은(는) 분석기에서 <b>내신을 반영</b>합니다. 넣지 않으면 분석기 기본값(${def || '없음'})으로 계산합니다.</p>
    <label class="field dark">내신 점수 <span class="u-sub">${esc(nsHint(sl))}</span>
      <input class="inp light" type="number" step="any" id="dlgNs" placeholder="${def ? '기본 ' + def : ''}"></label>
    <p class="u-sub">이 칸은 ${esc(sl.univs.join(', '))} 모집단위 ${same}개(${esc(sl.convs.join(', '))})에 함께 쓰입니다. ${sl.max !== null ? '대입정보포털이나 대학 계산기로 구한 이 대학 방식의 내신 점수를 넣으세요.' : '위 안내에 맞는 점수를 넣으세요.'}</p>
    <div class="dlg-btns"><button class="btn small" data-dlg="cancel">기본값으로 두기</button><button class="btn small primary" data-dlg="ok">저장하고 다시 계산</button></div>`, (d) => {
    const v = d.querySelector('#dlgNs').value.trim();
    if (v === '') return;
    const x = Number(v);
    if (!isNum(x)) return;
    if (sl.max !== null && (x > sl.max || x < 0)) toast(`만점(${sl.max})을 넘거나 음수입니다. 그대로 넣었으니 확인해 주세요.`);
    setNaesinValue(sl.row, x);
    recompute();
  });
}

function askGyodae(i) {
  const u = S.units[i];
  openDlg(`<h3>교대 내신 메모</h3>
    <p><b>${esc(u.univ)} ${esc(u.major)}</b>: 이 분석기는 교대를 <b>수능 환산점수만으로</b> 판정합니다. 학생부(내신)는 판정에 들어가지 않으니, 모집 요강의 내신 반영 방법을 따로 확인하세요.</p>
    <label class="field dark">상담용 내신 메모 (판정에는 쓰이지 않음)
      <input class="inp light" id="dlgMemo" placeholder="예: 전 과목 평균 2.1등급, 출결 양호"></label>
    <div class="dlg-btns"><button class="btn small" data-dlg="cancel">건너뛰기</button><button class="btn small primary" data-dlg="ok">메모 저장</button></div>`, (d) => {
    const v = d.querySelector('#dlgMemo').value.trim();
    if (!v) return;
    const it = itemOf(curKey(), i);
    if (!it) return;
    it.memo = (it.memo ? it.memo + ' / ' : '') + '내신: ' + v;
    persist(S.plans.get(curKey()));
    refreshMarks();
  });
}

// 왼쪽 점수 칸 아래: 내신 칸 (담은 모집단위에 쓰이는 칸 + 모두 보기)
const shortUniv = (x) => x.replace(/여자대학교$/, '여대').replace(/대학교$/, '대');
function renderNaesin() {
  const box = $('nsBox');
  if (!box) return;
  if (!S.slots.length || !S.meta) { box.hidden = true; return; }
  box.hidden = false;
  if (box.contains(document.activeElement)) return;   // 입력 중에는 다시 그리지 않음
  const key = curKey();
  const rec = S.plans.get(key);
  const used = new Set();
  if (rec) for (const it of rec.items) { const i = S.ukIdx.get(it.uk); if (i !== undefined) { const sl = slotOf(S.units[i]); if (sl) used.add(sl.row); } }
  for (const r of Object.keys(rec ? rec.nsn : {})) used.add(Number(r));
  const row = (sl) => {
    const now = nsNow(sl.row);
    return `<tr><td><b>${esc(sl.univs.map(shortUniv).join('·'))}</b><div class="u-sub2" title="${esc(nsHint(sl))}">${esc(sl.name)}${sl.convs.length > 1 ? ` 외 ${sl.convs.length - 1}` : ''} · ${esc(nsHint(sl, true))}</div></td>
      <td>${naesinInput(sl, rec, 'inp', true)}</td><td class="d">${now && isNum(now.val) ? r2s(now.val) : '-'}</td></tr>`;
  };
  const top = S.slots.filter((sl) => used.has(sl.row));
  const rest = S.slots.filter((sl) => !used.has(sl.row));
  const open = box.querySelector('details[open]') ? ' open' : '';
  box.innerHTML = `<h3>내신 <small>반영하는 대학만 · 비우면 기본값</small></h3>
    ${top.length ? `<table class="scores ns"><thead><tr><th>대학 (환산식)</th><th>내신</th><th class="d">쓰인 값</th></tr></thead><tbody>${top.map(row).join('')}</tbody></table>` : '<p class="calc-state">담은 모집단위 중 내신을 반영하는 곳이 없습니다. 내신 반영 대학을 담으면 여기에 칸이 생깁니다.</p>'}
    ${rest.length ? `<details class="ns-more"${open}><summary>내신 반영 대학 모두 보기 (${rest.length})</summary><table class="scores ns"><tbody>${rest.map(row).join('')}</tbody></table></details>` : ''}`;
}
let nsTimer = 0;
function onNaesinInput(e) {
  const t = e.target.closest('input[data-ns]');
  if (!t) return;
  const v = t.value.trim();
  setNaesinValue(Number(t.dataset.ns), v === '' ? null : Number(v));
  clearTimeout(nsTimer);
  nsTimer = setTimeout(recompute, 450);
}

// ------------------------------------------------------------------ 지원 계획 화면
function planUnits(rec) {
  const out = [];
  const lost = [];
  if (!rec) return { out, lost };
  for (const it of rec.items) {
    const i = S.ukIdx.get(it.uk);
    if (i === undefined) lost.push(it); else out.push({ it, i });
  }
  return { out, lost };
}

// 지원 계획 화면의 학생 바로 가기: 이 반 학생 모두(계획을 담은 학생은 진하게, 담은 수 표시) 또는 계획을 담은 전체 학생
function renderPlanRoster(st) {
  const box = $('plRoster');
  box.hidden = !st;
  if (!st) return;
  const all = $('plScope').value === 'all';
  const count = (x) => (S.plans.get(stuKey(x)) || { items: [] }).items.length;
  const list = S.students.map((x, i) => ({ x, i, n: count(x) })).filter((o) => (all ? o.n > 0 : o.x.ban === st.ban));
  const withPlan = list.filter((o) => o.n > 0).length;
  $('plRosterInfo').textContent = all ? `계획을 담은 학생 ${withPlan}명` : `${st.ban}반 ${list.length}명 · 계획을 담은 학생 ${withPlan}명`;
  $('plRosterList').innerHTML = list.length ? list.map(({ x, i, n }) => {
    const rec = S.plans.get(stuKey(x));
    const ap = rec ? rec.items.filter((it) => it.status === 'apply').map((it) => `${gunLabel(it.gun)} ${it.univ} ${it.major}`) : [];
    const tip = n ? `담은 모집단위 ${n}개${ap.length ? ' · 지원: ' + ap.join(', ') : ''}` : '아직 담은 모집단위가 없음';
    return `<button class="chip stu${n ? ' has' : ' none'}" data-stu="${i}" aria-pressed="${i === S.cur}" title="${esc(tip)}">${all ? `${x.ban}-${x.num}` : x.num} ${esc(x.name || '')}${n ? `<span class="n">${n}</span>` : ''}</button>`;
  }).join('') : '<span class="calc-state">아직 계획을 담은 학생이 없습니다.</span>';
}

function renderPlan() {
  if (!S.meta) return;
  if ($('plCols').contains(document.activeElement) && document.activeElement.tagName === 'TEXTAREA') return;
  const key = curKey();
  const rec = S.plans.get(key);
  const st = S.manual || S.cur < 0 ? null : S.students[S.cur];
  $('plWho').innerHTML = st ? `${st.ban}반 ${st.num}번 ${esc(st.name)}<small>${st.rank !== null && st.rank !== undefined && st.rank !== '' ? '전체석차 ' + esc(st.rank) : ''}</small>` : '직접 넣은 점수';
  $('plNav').hidden = !st;
  $('plClass').disabled = !st;
  $('plClass').textContent = st ? `${st.ban}반 전체 상담지 인쇄` : '반 전체 상담지 인쇄';
  renderPlanRoster(st);
  for (const id of ['plXlsClass', 'plXlsAll']) $(id).disabled = !st;
  $('plXlsClass').textContent = st ? `${st.ban}반 전체` : '반 전체';
  const { out, lost } = planUnits(rec);
  const b = S.basis;
  const cols = [['가', '가군'], ['나', '나군'], ['다', '다군'], ['etc', '그 밖 (군외·전문대 등)']];
  const card = ({ it, i }) => {
    const u = S.units[i];
    const c = S.res ? S.cats[i] : 4;
    const vt = S.res ? S.res.verdictNames[S.res.bases[0].verdict[i]] : '';
    const gp = S.res ? gapOf(b, i) : { txt: '-', cls: 'muted' };
    const sl = slotOf(u);
    const nsMissing = sl && !(rec && isNum(rec.nsn[sl.row]));
    return `<div class="pcard${it.status === 'apply' ? ' apply' : ''}" data-i="${i}">
      <div class="pc-top"><span class="badge ${CATS[c].cls}" title="${esc(vt)}">${CATS[c].label}</span>${it.status === 'apply' ? '<span class="pc-apply">지원</span>' : '<span class="pc-cand">후보</span>'}</div>
      <div class="u-name">${esc(u.univ)}</div><div class="u-major">${esc(u.major)}</div>
      <div class="pc-num"><span class="${gp.cls}">${gp.txt}</span><br>내 누백 ${S.res ? f2(myScore(b, i, 3)) : '-'} · 예상 누백 ${f2(cutAt(b, i, 4))}</div>
      ${sl ? `<div class="pc-ns${nsMissing ? ' warn' : ''}">${nsMissing ? '⚠ 내신 미입력 (기본값으로 계산)' : '내신 반영 (입력함)'}</div>` : ''}
      ${isGyodae(u) ? '<div class="pc-ns">교대: 수능만으로 판정</div>' : ''}
      <textarea class="memo" data-memo="${esc(it.uk)}" rows="2" placeholder="상담 메모">${esc(it.memo || '')}</textarea>
      ${it.by && it.t ? `<div class="pc-by">${esc(it.by)} · ${new Date(it.t).toLocaleString('ko-KR', { month: 'numeric', day: 'numeric', hour: '2-digit', minute: '2-digit' })}</div>` : ''}
      <div class="pc-btns">
        ${isGND(u.gun) ? `<button class="btn small" data-pact="apply">${it.status === 'apply' ? '후보로 되돌리기' : '지원으로 정하기'}</button>` : ''}
        <button class="btn small" data-pact="open">자세히</button>
        <button class="btn small" data-pact="cmp">${S.cmp.includes(i) ? '비교 빼기' : '비교'}</button>
        <button class="btn small" data-pact="del" title="계획에서 빼기">빼기</button>
      </div></div>`;
  };
  const rank = (x) => (x.it.status === 'apply' ? 0 : 1);
  $('plCols').innerHTML = cols.map(([g, label]) => {
    const list = out.filter(({ it }) => (g === 'etc' ? !isGND(it.gun) : it.gun === g)).sort((p, q) => rank(p) - rank(q) || cmpNum(cutAt(b, p.i, 4), cutAt(b, q.i, 4)));
    if (g === 'etc' && !list.length) return '';
    const ap = list.find((x) => x.it.status === 'apply');
    return `<div class="pcol"><h4>${label} <small>${ap ? '지원 정함' : list.length ? `후보 ${list.length}` : ''}</small></h4>${list.length ? list.map(card).join('') : '<div class="pempty">아직 없음</div>'}</div>`;
  }).join('');
  $('plLost').innerHTML = lost.length ? `⚠ 지금 분석기에서 찾지 못한 모집단위 ${lost.length}개: ${lost.map((x) => esc(x.univ + ' ' + x.major)).join(', ')} <button class="linkbtn" data-lost="1">목록에서 지우기</button>` : '';
  $('plEmpty').hidden = out.length > 0 || lost.length > 0;
  updateTabCounts();
}

function wirePlan() {
  $('plCols').addEventListener('click', (e) => {
    const b = e.target.closest('button[data-pact]');
    if (!b) return;
    const i = Number(b.closest('.pcard').dataset.i);
    const act = b.dataset.pact;
    if (act === 'apply') { const it = itemOf(curKey(), i); saveUnit(i, it && it.status === 'apply' ? 'cand' : 'apply', true); }
    else if (act === 'del') unsaveUnit(i);
    else if (act === 'open') openDrawer(i);
    else if (act === 'cmp') toggleCmp(i);
  });
  let mt = 0;
  $('plCols').addEventListener('input', (e) => {
    const t = e.target.closest('textarea[data-memo]');
    if (!t) return;
    const rec = S.plans.get(curKey());
    const it = rec && rec.items.find((x) => x.uk === t.dataset.memo);
    if (!it) return;
    it.memo = t.value;
    clearTimeout(mt);
    mt = setTimeout(() => persist(rec), 400);
  });
  $('plLost').addEventListener('click', (e) => {
    if (!e.target.closest('[data-lost]')) return;
    const rec = S.plans.get(curKey());
    if (!rec) return;
    rec.items = rec.items.filter((x) => S.ukIdx.has(x.uk));
    persist(rec);
    renderPlan();
  });
  $('plRosterList').addEventListener('click', (e) => { const b = e.target.closest('[data-stu]'); if (b) selectStudent(Number(b.dataset.stu)); });
  $('plScope').addEventListener('change', () => renderPlan());
  $('plXlsOne').addEventListener('click', () => exportPlanXlsx('one'));
  $('plXlsClass').addEventListener('click', () => exportPlanXlsx('class'));
  $('plXlsAll').addEventListener('click', () => exportPlanXlsx('all'));
  $('plPrev').addEventListener('click', () => $('prevStu').click());
  $('plNext').addEventListener('click', () => $('nextStu').click());
  $('plPrint').addEventListener('click', printCurrent);
  $('plClass').addEventListener('click', printClass);
  $('plExport').addEventListener('click', exportPlans);
  $('plImport').addEventListener('click', () => $('plFile').click());
  $('plFile').addEventListener('change', (e) => { const f = e.target.files[0]; e.target.value = ''; if (f) importPlans(f); });
  $('plToList').addEventListener('click', () => selectTab('student'));
}

function updateTabCounts() {
  const rec = S.plans.get(curKey());
  const n = rec ? rec.items.length : 0;
  $('tabPlan').innerHTML = `지원 계획·상담지${n ? ` <span class="cnt">${n}</span>` : ''}`;
  $('tabCmp').innerHTML = `모집단위 비교${S.cmp.length ? ` <span class="cnt">${S.cmp.length}</span>` : ''}`;
}

// ------------------------------------------------------------------ 모집단위 비교
function toggleCmp(i) {
  if (S.cmp.includes(i)) S.cmp = S.cmp.filter((x) => x !== i);
  else {
    if (S.cmp.length >= 3) { toast('비교는 3개까지입니다. 하나를 빼고 넣어 주세요.'); return; }
    S.cmp.push(i);
    if ($('viewCmp').hidden) toast(`비교에 넣었습니다 (${S.cmp.length}/3). '모집단위 비교' 탭에서 봅니다.`);
  }
  updateTabCounts();
  if (S.drawerI >= 0 && !$('drawer').hidden) openDrawer(S.drawerI);
  if (!$('viewPlan').hidden) renderPlan();
  if (!$('viewCmp').hidden) renderCmp();
}

function renderCmp() {
  if (!S.meta) return;
  const list = S.cmp;
  const b = S.basis;
  const st = S.manual || S.cur < 0 ? null : S.students[S.cur];
  $('cmpWho').textContent = st ? `${st.ban}반 ${st.num}번 ${st.name} 학생 점수로 계산 · 누백은 ${S.meta.bases[b].label} 기준` : '직접 넣은 점수로 계산';
  if (!list.length) { $('cmpTable').innerHTML = '<div class="empty">비교할 모집단위를 2~3개 넣으세요. 결과표나 상세 창의 ‘비교에 넣기’, 또는 위 찾기 칸을 씁니다.</div>'; return; }
  const np = S.lines[b].np;
  const U = list.map((i) => S.units[i]);
  const kvv = (v) => (v === null || v === undefined || v === '' ? '-' : isNum(v) ? r2s(v) : esc(v));
  const pct = (x) => (isNum(x) ? Math.round(x * 1000) / 10 + '%' : kvv(x));
  const rows = [
    ['판정', (i) => (S.res ? `<span class="badge ${CATS[S.cats[i]].cls}">${esc(S.res.verdictNames[S.res.bases[0].verdict[i]])}</span>` : '-')],
    ['모집군 · 지역', (i, u) => `${esc(gunLabel(u.gun))} · ${esc(u.sido)} ${esc(u.sigun)}`],
    ['모집 인원', (i, u) => capHtml(u)],
    ['내 점수 (수능+내신)', (i) => (S.res ? `<b>${f2(myScore(b, i, 2))}</b> <span class="u-sub">(${f2(myScore(b, i, 0))} + ${f2(myScore(b, i, 1))})</span>` : '-')],
    ['적정 · 예상 · 소신', (i) => `${f2(cutAt(b, i, 0))} · <b>${f2(cutAt(b, i, 1))}</b> · ${f2(cutAt(b, i, 2))}`],
    ['점수 차', (i) => { if (!S.res) return '-'; const g = gapOf(b, i); return `<span class="${g.cls}">${g.txt}</span>`; }],
    ['내 누백 / 예상 누백', (i) => `${S.res ? f2(myScore(b, i, 3)) : '-'} / ${f2(cutAt(b, i, 4))}`],
    ['여유 (예상누백−내누백)', (i) => { if (!S.res) return '-'; const m = marginPct(i); return `<span class="${isNum(m) ? (m >= 0 ? 'plus' : 'minus') : ''}">${signed(m)}</span>`; }],
    ...S.lines[b].pastLabel.map((lab, k) => [`입결 ${lab} (합격권 / 70%)`, (i) => `${f2(S.lines[b].past[i * np * 2 + k])} / ${f2(S.lines[b].past[i * np * 2 + np + k])}`]),
    ['선발 유형', (i, u) => kvv(u.sel)],
    ['수학·탐구 지정', (i, u) => kvv(u.sutam)],
    ['수능 요소', (i, u) => kvv(u.elem)],
    ['반영 조합', (i, u) => kvv(u.combo)],
    ['필수 / 선택', (i, u) => `${kvv(u.req)} / ${kvv(u.opt)}`],
    ['가중 선택', (i, u) => kvv(u.wsel)],
    ['탐구 과목 수', (i, u) => kvv(u.tamN)],
    ['배점 국/수/탐', (i, u) => [u.wK, u.wM, u.wT].map(kvv).join(' / ')],
    ['구성비 국/수/탐', (i, u) => [u.rK, u.rM, u.rT].map(pct).join(' / ')],
    ['영어 등급별 점수 1~5', (i, u) => (u.eng || []).slice(0, 5).map((x) => (isNum(x) ? r2s(x) : '-')).join(' · ')],
    ['내신', (i, u) => { const sl = slotOf(u); if (sl) { const now = nsNow(sl.row); return `반영 (${esc(nsHint(sl))})${now && isNum(now.val) ? ' · 쓰인 값 ' + r2s(now.val) : ''}`; } return isGyodae(u) ? '교대: 수능만으로 판정' : '반영 안 함'; }],
    ['대학 구분 · 학과 특성', (i, u) => `${kvv(u.kind)} · ${kvv(u.trait)}`],
  ];
  const key = curKey();
  $('cmpTable').innerHTML = `<table class="cmp"><thead><tr><th></th>${list.map((i, k) => `<th><div class="u-name">${esc(U[k].univ)}</div><div class="u-major">${esc(U[k].major)}</div>
      <div class="cmp-btns"><button class="btn small" data-cact="save" data-i="${i}">${itemOf(key, i) ? '★ 담김' : '☆ 담기'}</button><button class="btn small" data-cact="open" data-i="${i}">자세히</button><button class="btn small" data-cact="del" data-i="${i}">빼기</button></div></th>`).join('')}</tr></thead>
    <tbody>${rows.map(([lab, f]) => `<tr><th>${esc(lab)}</th>${list.map((i, k) => `<td>${f(i, U[k])}</td>`).join('')}</tr>`).join('')}</tbody></table>`;
}

function renderCmpList() {
  const terms = $('cmpFind').value.trim().split(/\s+/).filter(Boolean);
  if (!terms.length) { $('cmpList').innerHTML = ''; $('cmpList').hidden = true; return; }
  $('cmpList').hidden = false;
  const out = [];
  for (let i = 0; i < S.units.length && out.length < 40; i++) {
    const u = S.units[i];
    const hay = (u.univ + ' ' + (u.univS || '') + ' ' + u.major + ' ' + (u.majorS || '')).replace(/\s/g, '');
    if (terms.every((t) => hay.includes(t))) out.push(i);
  }
  $('cmpList').innerHTML = out.length ? out.map((i) => { const u = S.units[i]; return `<button data-i="${i}"><span class="g">${esc(u.gun)}</span>${esc(u.univ)} ${esc(u.major)}<small>${esc(u.sido)}</small></button>`; }).join('') : '<div class="calc-state" style="padding:10px">찾는 모집단위가 없습니다.</div>';
}

function wireCmp() {
  let t = 0;
  $('cmpFind').addEventListener('input', () => { clearTimeout(t); t = setTimeout(renderCmpList, 120); });
  $('cmpList').addEventListener('click', (e) => {
    const b = e.target.closest('button[data-i]');
    if (!b) return;
    const i = Number(b.dataset.i);
    if (!S.cmp.includes(i)) toggleCmp(i);
    $('cmpFind').value = '';
    renderCmpList();
  });
  $('cmpTable').addEventListener('click', (e) => {
    const b = e.target.closest('button[data-cact]');
    if (!b) return;
    const i = Number(b.dataset.i);
    if (b.dataset.cact === 'del') toggleCmp(i);
    else if (b.dataset.cact === 'open') openDrawer(i);
    else if (b.dataset.cact === 'save') { if (itemOf(curKey(), i)) unsaveUnit(i); else saveUnit(i, 'cand'); }
  });
  $('cmpClear').addEventListener('click', () => { S.cmp = []; updateTabCounts(); renderCmp(); });
}

// ------------------------------------------------------------------ 상담지 인쇄
const AREA = [['kor', '국어'], ['math', '수학'], ['eng', '영어'], ['his', '한국사'], ['t1', '탐구1'], ['t2', '탐구2'], ['fl', '제2외국어']];

function scoreRowsCurrent() {
  const d = S.res ? new Map(S.res.derived.map((x) => [x.key, x])) : new Map();
  return AREA.map(([id, label]) => {
    const x = S.g[id];
    if (!x || !x.key || !isNum(x.val)) return null;
    const info = d.get(x.key);
    const grade = GROUPS.find((g) => g.id === id).kind === 'grade';
    const sub = S.meta.subjects.find((s) => s.key === x.key);
    return { label, sel: sub ? sub.name : x.key, std: grade ? '' : x.val, pct: !grade && info && isNum(info.pct) ? Math.round(info.pct) : '', grade: info && isNum(info.grade) ? Math.round(info.grade) : (grade ? x.val : '') };
  }).filter(Boolean);
}
function scoreRowsFile(st) {
  return AREA.map(([id, label]) => {
    const p = st[id];
    if (!p) return null;
    const grade = id === 'eng' || id === 'his' || id === 'fl';
    if (grade ? !isNum(p.grade) : !isNum(p.std)) return null;
    return { label, sel: p.sel || (id === 'eng' ? '영어' : id === 'his' ? '한국사' : ''), std: grade ? '' : p.std, pct: isNum(p.pct) ? p.pct : '', grade: isNum(p.grade) ? p.grade : '' };
  }).filter(Boolean);
}

// items: [{ i, it, vt(판정 글자), tot(수능+내신), pct(내 누백) }]
function sheetHtml({ who, rank, scores, rec, items }) {
  const b = S.basis;
  const np = S.lines[b].np;
  const today = new Date().toLocaleDateString('ko-KR');
  const order = (x) => (x.it.status === 'apply' ? 0 : 1);
  const groups = [['가', '가군'], ['나', '나군'], ['다', '다군'], ['etc', '그 밖']];
  let planRows = '';
  for (const [g, label] of groups) {
    const list = items.filter((x) => (g === 'etc' ? !isGND(x.it.gun) : x.it.gun === g)).sort((p, q) => order(p) - order(q));
    if (!list.length) {
      if (g !== 'etc') planRows += `<tr class="empty-row"><td class="c">${label}</td><td colspan="8"></td></tr>`;
      continue;
    }
    list.forEach((x, k) => {
      const u = S.units[x.i];
      const c = catOf(x.vt || '');
      const gp = gapOf(b, x.i, x.tot);
      planRows += `<tr>${k === 0 ? `<td class="c" rowspan="${list.length}">${label}</td>` : ''}
        <td class="c">${x.it.status === 'apply' ? '<b>지원</b>' : '후보'}</td>
        <td><b>${esc(u.univ)}</b><br>${esc(u.major)}</td>
        <td class="c">${CATS[c].label}${c === 4 ? `<br><small>${esc(outReason(x.vt || ''))}</small>` : ''}</td>
        <td class="n">${f2(x.tot)}</td>
        <td class="n">${f2(cutAt(b, x.i, 0))}<br>${f2(cutAt(b, x.i, 1))}<br>${f2(cutAt(b, x.i, 2))}</td>
        <td class="n">${gp.txt}</td>
        <td class="n">${f2(x.pct)} / ${f2(cutAt(b, x.i, 4))}<br><small>입결 ${f2(S.lines[b].past[x.i * np * 2])}</small></td>
        <td class="memo">${esc(x.it.memo || '')}</td></tr>`;
    });
  }
  const nsList = rec ? Object.entries(rec.nsn).filter(([, v]) => isNum(v)).map(([row, v]) => { const sl = S.slots.find((y) => y.row === Number(row)); return sl ? `${esc(sl.univs.map(shortUniv).join('·'))} ${v}` : ''; }).filter(Boolean) : [];
  return `<section class="sheet">
    <header><h1>정시 지원 상담지</h1><div class="sh-who"><b>${esc(who)}</b>${rank !== null && rank !== undefined && rank !== '' ? ` · 전체석차 ${esc(rank)}` : ''}</div></header>
    <h2>수능 성적</h2>
    <table class="sh-t"><thead><tr><th>영역</th><th>과목</th><th>표준점수</th><th>백분위</th><th>등급</th></tr></thead>
      <tbody>${scores.map((r) => `<tr><td>${esc(r.label)}</td><td>${esc(r.sel)}</td><td class="n">${esc(r.std)}</td><td class="n">${esc(r.pct)}</td><td class="n">${esc(r.grade)}</td></tr>`).join('') || '<tr><td colspan="5">점수 없음</td></tr>'}</tbody></table>
    ${nsList.length ? `<p class="sh-ns">입력한 내신: ${nsList.join(' · ')}</p>` : ''}
    <h2>지원 계획 <small>점수는 대학별 환산점수(수능+내신) · 누백은 ${esc(S.meta.bases[b].label)} 응시자 기준, 작을수록 상위</small></h2>
    <table class="sh-t plan"><thead><tr><th>군</th><th>구분</th><th>대학 · 모집단위</th><th>판정</th><th>내 점수</th><th>적정<br>예상<br>소신</th><th>점수 차</th><th>내 누백 / 예상 누백</th><th>메모</th></tr></thead><tbody>${planRows}</tbody></table>
    <h2>상담 내용</h2>
    <div class="sh-box"></div>
    <div class="sh-sign"><span>학생 ______________</span><span>보호자 ______________</span><span>담임 ______________</span></div>
    <footer>${esc(S.meta.title || '')} 계산 · ${today} · 분석기 예측이며 합격을 보장하지 않습니다. 지원 전 모집 요강을 확인하세요.</footer>
  </section>`;
}

function doPrint(html) {
  $('printArea').innerHTML = html;
  document.body.classList.add('print-sheets');
  const done = () => { document.body.classList.remove('print-sheets'); $('printArea').innerHTML = ''; window.removeEventListener('afterprint', done); };
  window.addEventListener('afterprint', done);
  setTimeout(() => window.print(), 50);
}

function printCurrent() {
  if (!S.res) return;
  const rec = S.plans.get(curKey());
  const { out } = planUnits(rec);
  const b = S.basis;
  const items = out.map(({ it, i }) => ({ it, i, vt: S.res.verdictNames[S.res.bases[0].verdict[i]], tot: myScore(b, i, 2), pct: myScore(b, i, 3) }));
  const st = S.manual || S.cur < 0 ? null : S.students[S.cur];
  doPrint(sheetHtml({ who: st ? `${st.ban}반 ${st.num}번 ${st.name}` : '직접 넣은 점수', rank: st ? st.rank : '', scores: scoreRowsCurrent(), rec, items }));
}

// 여러 학생의 계획을 학생 파일 점수와 학생별 내신으로 다시 계산해 모은다. ban 이 null 이면 전체 학생.
// 돌려주는 값: [{ s(학생), rec(계획), items: [{ it, i, vt(판정 글자), tot(수능+내신), pct(내 누백) }] }]
async function planData(ban, only) {
  const list = S.students.filter((s) => ban === null || s.ban === ban).filter((s) => !only || (S.plans.get(stuKey(s)) || { items: [] }).items.length);
  const per = list.map((s) => { const rec = S.plans.get(stuKey(s)) || null; return { s, rec, out: planUnits(rec).out }; });
  const units = [...new Set(per.flatMap((p) => p.out.map((x) => x.i)))];
  let rows = per.map(() => []);
  if (units.length) {
    const calc = per.filter((p) => p.out.length);          // 계획이 없는 학생은 계산하지 않는다
    const r = await ask('batch', { students: calc.map((p) => ({ scores: scoresOf(p.s), naesin: p.rec ? { ...p.rec.nsn } : {} })), units }, [], (p) => { $('plState').textContent = `${p.done} / ${p.total}명 계산`; });
    const at = new Map(calc.map((p, k) => [p, k]));
    rows = per.map((p) => (at.has(p) ? r.rows[at.get(p)] : []));
  }
  const b = S.basis;
  const pos = new Map(units.map((i, k) => [i, k]));
  return per.map((p, k) => ({ s: p.s, rec: p.rec, items: p.out.map(({ it, i }) => { const x = rows[k][pos.get(i)]; return { it, i, vt: x[0], tot: x[1], pct: x[2 + b] }; }) }));
}

async function classSheets(ban, only) {
  const data = await planData(ban, only);
  if (!data.length) return null;
  return data.map((p) => sheetHtml({ who: `${p.s.ban}반 ${p.s.num}번 ${p.s.name}`, rank: p.s.rank, scores: scoreRowsFile(p.s), rec: p.rec, items: p.items })).join('');
}

// ------------------------------------------------------------------ 지원 계획을 엑셀로
const gunRank = (g) => { const k = ['가', '나', '다'].indexOf(String(g)); return k < 0 ? 3 : k; };
const sortPlanItems = (items) => [...items].sort((p, q) => gunRank(p.it.gun) - gunRank(q.it.gun) || (p.it.status === 'apply' ? 0 : 1) - (q.it.status === 'apply' ? 0 : 1) || cmpNum(cutAt(S.basis, p.i, 4), cutAt(S.basis, q.i, 4)));

// people: [{ ban, num, name, rank, items }] → 시트 둘: 계획 한 줄씩(거르기·정렬용), 학생별 한 줄 요약
function planWorkbook(people) {
  const b = S.basis;
  const detail = [['반', '번호', '이름', '군', '구분', '대학', '모집단위', '판정', '내 점수', '적정', '예상', '소신', '점수 차', '내 누백', '예상 누백', '상담 메모']];
  const brief = [['반', '번호', '이름', '전체석차', '가군 지원', '나군 지원', '다군 지원', '그 밖 지원', '후보 수', '담은 수']];
  for (const p of people) {
    const items = sortPlanItems(p.items);
    for (const x of items) {
      const u = S.units[x.i];
      const c = catOf(x.vt || '');
      detail.push([p.ban, p.num, p.name, gunLabel(u.gun), x.it.status === 'apply' ? '지원' : '후보', u.univ, u.major,
        CATS[c].label + (c === 4 ? ` (${outReason(x.vt || '')})` : ''), r2(x.tot), r2(cutAt(b, x.i, 0)), r2(cutAt(b, x.i, 1)), r2(cutAt(b, x.i, 2)),
        gapOf(b, x.i, x.tot).txt, r2(x.pct), r2(cutAt(b, x.i, 4)), x.it.memo || '']);
    }
    const pick = (test) => items.filter((x) => x.it.status === 'apply' && test(x.it.gun)).map((x) => `${S.units[x.i].univ} ${S.units[x.i].major}`).join(' / ');
    brief.push([p.ban, p.num, p.name, p.rank ?? '', pick((g) => g === '가'), pick((g) => g === '나'), pick((g) => g === '다'), pick((g) => !isGND(g)),
      items.filter((x) => x.it.status !== 'apply').length, items.length]);
  }
  const note = [
    [`${S.meta.title || ''} 계산 · ${new Date().toLocaleDateString('ko-KR')}`],
    [`점수는 대학별 환산점수(수능+내신), 누백은 ${S.meta.bases[b].label} 응시자 기준(작을수록 상위)입니다.`],
    ['분석기 예측이며 합격을 보장하지 않습니다. 지원 전 모집 요강을 확인하세요.'],
    ['학생 개인정보가 든 파일입니다. 학교 컴퓨터에만 보관하고 밖으로 보내지 마세요.'],
  ];
  return makeXlsx([
    { name: '지원 계획', rows: detail, widths: [5, 5, 9, 6, 6, 18, 28, 12, 9, 9, 9, 9, 16, 9, 9, 40], headRows: 1 },
    { name: '학생별 요약', rows: brief, widths: [5, 5, 9, 9, 34, 34, 34, 30, 8, 8], headRows: 1 },
    { name: '안내', rows: note, widths: [100] },
  ]);
}

async function exportPlanXlsx(scope) {
  if (!S.res) return;
  const d = new Date();
  const stamp = `${d.getFullYear()}${String(d.getMonth() + 1).padStart(2, '0')}${String(d.getDate()).padStart(2, '0')}`;
  const st = S.manual || S.cur < 0 ? null : S.students[S.cur];
  let people, name;
  try {
    if (scope === 'one') {
      const b = S.basis;
      const items = planUnits(S.plans.get(curKey())).out.map(({ it, i }) => ({ it, i, vt: S.res.verdictNames[S.res.bases[0].verdict[i]], tot: myScore(b, i, 2), pct: myScore(b, i, 3) }));
      if (!items.length) { toast('이 학생은 아직 담은 모집단위가 없습니다.'); return; }
      people = [st ? { ban: st.ban, num: st.num, name: st.name, rank: st.rank, items } : { ban: '', num: '', name: '직접 넣은 점수', rank: '', items }];
      name = st ? `지원계획_${st.ban}반${st.num}번_${st.name || ''}_${stamp}.xlsx` : `지원계획_직접입력_${stamp}.xlsx`;
    } else {
      if (!st) return;
      $('plState').textContent = '엑셀 파일 만드는 중…';
      const data = await planData(scope === 'class' ? st.ban : null, false);
      $('plState').textContent = '';
      if (!data.some((p) => p.items.length)) { toast('계획을 담은 학생이 없습니다.'); return; }
      people = data.map((p) => ({ ban: p.s.ban, num: p.s.num, name: p.s.name, rank: p.s.rank, items: p.items }));
      name = `지원계획_${scope === 'class' ? st.ban + '반' : '전체학생'}_${stamp}.xlsx`;
    }
    saveBlob(name, new Blob([planWorkbook(people)], { type: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet' }));
    toast('학생 이름이 든 파일입니다. 학교 컴퓨터에만 보관하세요.');
  } catch (e) {
    $('plState').textContent = '';
    toast('엑셀 파일을 만들지 못했습니다: ' + e.message);
  }
}

async function printClass() {
  if (S.manual || S.cur < 0) return;
  const ban = S.students[S.cur].ban;
  $('plState').textContent = '상담지 만드는 중…';
  $('plClass').disabled = true;
  try {
    const html = await classSheets(ban, $('plOnly').checked);
    if (!html) { $('plState').textContent = ''; toast('계획을 담은 학생이 없습니다.'); return; }
    $('plState').textContent = `${ban}반 상담지 준비됨`;
    doPrint(html);
  } catch (e) {
    $('plState').textContent = '';
    toast('상담지를 만들지 못했습니다: ' + e.message);
  } finally {
    $('plClass').disabled = false;
  }
}

// ------------------------------------------------------------------ 상담방 동기화
// 여러 기기에서 상담한 계획·내신·메모와 두 파일을 저장 서버에 맞춘다. 서버에는 암호문만 간다 (js/sync.js).
const hhmm = (ms) => { const d = new Date(ms); return `${d.getHours()}:${String(d.getMinutes()).padStart(2, '0')}`; };

function setSyncPill() {
  const b = $('btnSync');
  b.hidden = !SYNC_URL;
  if (!Sync.client) { b.textContent = '☁ 상담방'; b.className = 'btn small'; b.title = '여러 기기에서 같은 상담 자료를 쓰려면 상담방에 들어갑니다'; return; }
  const st = Sync.busy ? '맞추는 중…' : Sync.err ? '연결 안 됨' : Sync.dirty.size + Sync.capDirty.size ? `올릴 것 ${Sync.dirty.size + Sync.capDirty.size}` : Sync.last ? hhmm(Sync.last) : '';
  b.textContent = `☁ ${Sync.client.st.room}${st ? ' · ' + st : ''}`;
  b.className = 'btn small sync-on' + (Sync.err ? ' err' : '');
  b.title = Sync.err ? `${Sync.err} — 고친 내용은 이 기기에 남아 있고, 연결되면 올립니다.` : '상담방에 연결됨. 누르면 자세히 봅니다.';
}

const saveSyncState = () => (Sync.client ? saveFile('sync', { ...Sync.client.st, name: Sync.name, dirty: [...Sync.dirty], capDirty: [...Sync.capDirty], files: Sync.files }).catch(() => {}) : Promise.resolve());

function syncSoon(ms = 1200) {
  if (!Sync.client) return;
  clearTimeout(Sync.timer);
  Sync.timer = setTimeout(syncNow, ms);
  setSyncPill();
}

// 서버에서 온 계획을 이 기기 것과 합친다. 화면에 보이는 내용이 바뀌었으면 true
function adoptPlan(remote) {
  if (!remote || typeof remote.key !== 'string' || !Array.isArray(remote.items) || remote.key === 'manual') return false;
  remote.nsn = remote.nsn || {};
  const local = S.plans.get(remote.key);
  const merged = local ? mergePlan(local, remote) : remote;
  if (local && !samePlan(merged, remote)) Sync.dirty.add(remote.key);        // 이 기기에만 있는 내용이 있다 → 올린다
  if (local && samePlan(merged, local)) return false;
  fixGuns(merged);
  S.plans.set(merged.key, merged);
  S.snap.set(merged.key, snapOf(merged));
  savePlan(merged).catch(() => {});
  return true;
}

async function fileSha(slot) {
  const f = slot === 'analyzer' ? S.analyzerFile : S.studentsFile;
  if (!f) return '';
  if (!f.sha) f.sha = await sha256hex(await f.blob.arrayBuffer());
  return f.sha;
}

// 서버의 파일 안내를 보고, 이 기기 파일과 다르면 내려받아 바꾼다
async function adoptFile(slot, meta) {
  if ((slot !== 'analyzer' && slot !== 'students') || !meta || typeof meta.blob !== 'string') return;
  Sync.files[slot] = meta;
  if (await fileSha(slot) === meta.sha) return;
  const label = slot === 'analyzer' ? '분석기' : '성적';
  setStatus(slot === 'analyzer' ? 'stAnalyzer' : 'stStudents', '', `상담방에서 ${label} 파일 <b>${esc(meta.name)}</b> 받는 중…`, 30);
  const bytes = await Sync.client.getFile(meta.blob);
  if (await sha256hex(bytes) !== meta.sha) throw new Error(`${label} 파일이 깨져서 받지 못했습니다.`);
  const rec = { name: meta.name, size: meta.size, lastModified: meta.lastModified, blob: new Blob([bytes]), sha: meta.sha };
  await saveFile(slot, rec).catch(() => {});
  if (!S.started) S.autoStart = true;
  const buf = bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength);
  if (slot === 'analyzer') { $('forgetAnalyzer').hidden = false; await loadAnalyzer(buf, rec, false); S.analyzerFile.sha = meta.sha; }
  else { $('forgetStudents').hidden = false; await loadStudentsFile(buf, rec, false); if (S.studentsFile) S.studentsFile.sha = meta.sha; }
  toast(`상담방의 ${label} 파일을 받았습니다${meta.by ? ` (${meta.by} 올림)` : ''}.`);
}

async function syncNow() {
  if (!Sync.client) return;
  if (Sync.busy) { Sync.again = true; return; }
  clearTimeout(Sync.timer);
  Sync.busy = true; Sync.again = false;
  setSyncPill();
  let touched = false, curTouched = false, capsTouched = false;
  try {
    for (const c of await Sync.client.pull()) {
      if (c.kind === 'plan') { if (adoptPlan(c.value)) { touched = true; if (c.value.key === curKey()) curTouched = true; } }
      else if (c.kind === 'file') await adoptFile(c.name, c.value);
      else if (c.kind === 'info' && c.value.type === 'caps') { if (adoptCaps(c.value)) capsTouched = true; }
    }
    for (const univ of [...Sync.capDirty]) {
      const items = capsOf(univ), sent = JSON.stringify(items);
      const final = await Sync.client.push('info', await hiddenName(Sync.client.st.idKey, 'caps|' + univ), { type: 'caps', univ, items }, (mine, theirs) => (theirs && theirs.items ? { ...mine, items: mergeCaps(mine.items, theirs.items) } : mine));
      if (JSON.stringify(capsOf(univ)) !== sent) continue;                      // 올리는 사이에 또 고쳤다
      if (adoptCaps(final)) capsTouched = true;
      Sync.capDirty.delete(univ);
    }
    for (const key of [...Sync.dirty]) {
      const rec = S.plans.get(key);
      if (!rec || key === 'manual') { Sync.dirty.delete(key); continue; }
      const sentAt = rec.updated;
      const final = await Sync.client.push('plan', await hiddenName(Sync.client.st.idKey, key), structuredClone(rec), (mine, theirs) => mergePlan(mine, theirs));
      const now = S.plans.get(key);
      if (now && now.updated !== sentAt) continue;                             // 올리는 사이에 또 고쳤다 → 다음에 다시
      Sync.dirty.delete(key);
      if (now && !samePlan(now, final)) { S.plans.set(key, final); S.snap.set(key, snapOf(final)); savePlan(final).catch(() => {}); touched = true; if (key === curKey()) curTouched = true; }
    }
    Sync.err = '';
    Sync.last = Date.now();
  } catch (e) {
    Sync.err = e.message || '동기화 오류';
    if (e.status === 401) Sync.err = '상담방 이름이나 암호가 맞지 않습니다';
  } finally {
    Sync.busy = false;
    await saveSyncState();
    setSyncPill();
    if (!$('dlg').hidden && $('dlg').dataset.kind === 'sync') renderSyncDlg();
    if (capsTouched) refreshCaps();
    if (touched && !(document.activeElement && document.activeElement.tagName === 'TEXTAREA')) {   // 메모를 쓰는 중에는 화면을 건드리지 않는다
      refreshMarks();
      if (curTouched && S.res) recompute();
    }
    if (Sync.again || ((Sync.dirty.size || Sync.capDirty.size) && !Sync.err)) syncSoon(Sync.again ? 300 : 4000);
  }
}

// 이 기기에서 고른 파일을 상담방의 모든 기기가 쓰도록 올린다
async function uploadFile(slot) {
  const f = slot === 'analyzer' ? S.analyzerFile : S.studentsFile;
  if (!Sync.client || !f) return;
  const label = slot === 'analyzer' ? '분석기' : '성적';
  try {
    toast(`${label} 파일을 암호화해서 올리는 중…`);
    const bytes = new Uint8Array(await f.blob.arrayBuffer());
    const sha = await fileSha(slot);
    const id = await Sync.client.putFile(bytes);
    const old = Sync.files[slot];
    const meta = { slot, name: f.name, size: f.size, lastModified: f.lastModified, sha, blob: id, by: Sync.name, at: Date.now() };
    await Sync.client.push('file', slot, meta);
    Sync.files[slot] = meta;
    if (old && old.blob && old.blob !== id) Sync.client.delFile(old.blob);
    await saveFile(slot, { ...f, sha }).catch(() => {});
    $(slot === 'analyzer' ? 'forgetAnalyzer' : 'forgetStudents').hidden = false;
    await saveSyncState();
    toast(`${label} 파일을 상담방에 올렸습니다. 다른 기기는 다음에 맞출 때 받습니다.`);
  } catch (e) {
    toast(`${label} 파일을 올리지 못했습니다: ${e.message}`);
  }
  if (!$('dlg').hidden && $('dlg').dataset.kind === 'sync') renderSyncDlg();
}

async function offerUpload(slot) {
  if (!Sync.client) return;
  const sha = await fileSha(slot);
  if (!sha || (Sync.files[slot] && Sync.files[slot].sha === sha)) return;
  const label = slot === 'analyzer' ? '분석기' : '성적';
  const cur = Sync.files[slot];
  openDlg(`<h3>${label} 파일을 상담방에 올릴까요?</h3>
    <p>올리면 상담방 <b>${esc(Sync.client.st.room)}</b>에 들어온 <b>모든 기기</b>가 이 파일로 바뀝니다. 암호화해서 올립니다.</p>
    ${cur ? `<p class="u-sub">지금 상담방의 파일: ${esc(cur.name)} (${esc(cur.by || '')} · ${new Date(cur.at).toLocaleString('ko-KR')})</p>` : `<p class="u-sub">상담방에는 아직 ${label} 파일이 없습니다.</p>`}
    <div class="dlg-btns"><button class="btn small" data-dlg="cancel">이 기기에서만 쓰기</button><button class="btn small primary" data-dlg="ok">상담방에 올리기</button></div>`, () => uploadFile(slot));
}

function renderSyncDlg(msg = '') {
  const d = $('dlg');
  d.dataset.kind = 'sync';
  if (!Sync.client) {
    const keep = (id) => { const el = d.querySelector('#' + id); return el ? esc(el.value) : ''; };
    const making = d.dataset.make === '1';
    d.innerHTML = `<h3>${making ? '새 상담방 만들기' : '상담방 들어가기'}</h3>
      <p>같은 상담방에 들어온 기기들은 분석기·성적 파일과 지원 계획·내신·메모를 함께 씁니다. 자료는 <b>이 기기에서 암호화한 뒤</b> 저장 서버에 올라가고, 암호는 서버로 가지 않습니다.</p>
      <label class="field dark">상담방 이름 <span class="u-sub">영문 소문자·숫자·- (3~40자)</span><input class="inp light" id="syRoom" autocomplete="off" autocapitalize="none" spellcheck="false" value="${keep('syRoom')}"></label>
      <label class="field dark">상담방 암호 <span class="u-sub">10자 이상. 잊으면 되찾을 수 없습니다</span><input class="inp light" id="syPass" type="password" autocomplete="off" value="${keep('syPass')}"></label>
      <label class="field dark">내 이름 <span class="u-sub">누가 고쳤는지 표시됩니다</span><input class="inp light" id="syName" autocomplete="off" value="${keep('syName') || esc(readPref('jeongsi-finder.syncName', '') || '')}"></label>
      ${making ? `<label class="field dark">관리 암호 <span class="u-sub">서버를 만든 사람만 압니다</span><input class="inp light" id="syAdmin" type="password" autocomplete="off" value="${keep('syAdmin')}"></label>` : ''}
      <p class="u-sub">들어가면 상담방의 파일과 계획이 이 기기에 저장됩니다. 여럿이 쓰는 컴퓨터에서는 다 쓴 뒤 '나가면서 이 기기 자료 지우기'를 누르세요.</p>
      <p class="sync-msg" id="syMsg">${esc(msg)}</p>
      <div class="dlg-btns"><button class="btn small" data-sy="close">닫기</button><button class="btn small" data-sy="mode">${making ? '있는 상담방에 들어가기' : '새 상담방 만들기'}</button><button class="btn small primary" data-sy="join">${making ? '만들고 들어가기' : '들어가기'}</button></div>`;
    return;
  }
  const fileLine = (slot, label) => {
    const m = Sync.files[slot];
    const mine = slot === 'analyzer' ? S.analyzerFile : S.studentsFile;
    const differs = mine && (!m || (mine.sha && mine.sha !== m.sha) || (!mine.sha && mine.name !== m.name));
    return `<div class="sync-file"><b>${label}</b> ${m ? `${esc(m.name)} <span class="u-sub">${esc(m.by || '')} · ${new Date(m.at).toLocaleString('ko-KR')}</span>` : '<span class="u-sub">상담방에 아직 없음</span>'}
      ${differs ? `<button class="btn small" data-sy="up-${slot}">이 기기의 파일 올리기</button>` : ''}</div>`;
  };
  const shared = [...S.plans.values()].filter((r) => r.key !== 'manual' && r.items.length).length;
  d.innerHTML = `<h3>상담방 ${esc(Sync.client.st.room)}</h3>
    <p>${Sync.err ? `⚠ ${esc(Sync.err)}. 고친 내용은 이 기기에 남아 있고 연결되면 올립니다.` : Sync.busy ? '맞추는 중…' : `맞춤 ${Sync.last ? hhmm(Sync.last) : '-'} · 계획을 담은 학생 ${shared}명${Sync.dirty.size ? ` · 올릴 것 ${Sync.dirty.size}` : ''}`}</p>
    <p class="u-sub">내 이름: ${esc(Sync.name || '(없음)')}</p>
    ${fileLine('analyzer', '분석기')}${fileLine('students', '성적 파일')}
    <p class="sync-msg" id="syMsg">${esc(msg)}</p>
    <div class="dlg-btns wrap"><button class="btn small" data-sy="wipe" title="상담방에서 나가고 이 기기에 저장된 파일과 계획을 모두 지웁니다 (서버의 자료는 그대로)">나가면서 이 기기 자료 지우기</button><button class="btn small" data-sy="leave" title="이 기기의 자료는 그대로 두고 더는 맞추지 않습니다">나가기</button><button class="btn small" data-sy="now">지금 맞추기</button><button class="btn small primary" data-sy="close">닫기</button></div>`;
}

function openSyncDlg() {
  const d = $('dlg');
  d.classList.remove('wide');
  d.dataset.make = '';
  renderSyncDlg();
  d.hidden = false;
  $('dlgBg').hidden = false;
  const close = () => { d.hidden = true; $('dlgBg').hidden = true; d.onclick = null; d.onkeydown = null; d.dataset.kind = ''; };
  d.onkeydown = (e) => { if (e.key === 'Escape') close(); };
  d.onclick = async (e) => {
    const b = e.target.closest('button[data-sy]');
    if (!b) return;
    const act = b.dataset.sy;
    if (act === 'close') close();
    else if (act === 'mode') { d.dataset.make = d.dataset.make === '1' ? '' : '1'; renderSyncDlg(); }
    else if (act === 'now') syncNow();
    else if (act === 'up-analyzer' || act === 'up-students') { b.disabled = true; uploadFile(act.slice(3)); }
    else if (act === 'leave' || act === 'wipe') {
      if (act === 'wipe' && !confirm('이 기기에 저장된 분석기·성적 파일과 모든 지원 계획을 지웁니다. 상담방(서버)의 자료는 그대로 남습니다. 지울까요?')) return;
      if (act === 'leave' && Sync.dirty.size + Sync.capDirty.size && !confirm(`아직 올리지 못한 것이 ${Sync.dirty.size + Sync.capDirty.size}건 있습니다. 그래도 나갈까요?`)) return;
      await leaveRoom(act === 'wipe');
      close();
    } else if (act === 'join') {
      const room = d.querySelector('#syRoom').value.trim().toLowerCase();
      const pass = d.querySelector('#syPass').value;
      const name = d.querySelector('#syName').value.trim().slice(0, 20);
      const admin = d.querySelector('#syAdmin') ? d.querySelector('#syAdmin').value : null;
      const say = (t) => { d.querySelector('#syMsg').textContent = t; };
      if (!roomIdOk(room)) return say('상담방 이름은 영문 소문자·숫자·- 로 3~40자입니다.');
      if (pass.length < 10) return say('암호는 10자 이상으로 정해 주세요.');
      if (!name) return say('내 이름을 넣어 주세요.');
      b.disabled = true;
      say('암호로 열쇠를 만드는 중…');
      try {
        const keys = await deriveKeys(room, pass);
        if (admin !== null) { say('상담방을 만드는 중…'); await SyncClient.create(SYNC_URL, room, keys.token, admin); }
        const client = new SyncClient({ url: SYNC_URL, room, ...keys, since: 0, vers: {}, capsV: 1 });
        say('상담방에 들어가는 중…');
        await client.req('GET', `/r/${room}/changes?since=2000000000`);       // 이름·암호가 맞는지 먼저 본다
        Sync.client = client; Sync.name = name; Sync.files = {}; Sync.err = '';
        try { localStorage.setItem('jeongsi-finder.syncName', name); } catch { /* 무시 */ }
        for (const r of S.plans.values()) if (r.key !== 'manual') Sync.dirty.add(r.key);   // 이 기기에 있던 계획도 올린다
        for (const k of Object.keys(S.caps)) Sync.capDirty.add(k.split('|')[0]);
        await saveSyncState();
        keepStorage();
        renderSyncDlg('들어왔습니다. 자료를 맞추는 중…');
        await syncNow();
      } catch (err) {
        b.disabled = false;
        say(err.message || '들어가지 못했습니다.');
      }
    }
  };
}

async function leaveRoom(wipe) {
  clearTimeout(Sync.timer);
  Sync.client = null; Sync.dirty.clear(); Sync.capDirty.clear(); Sync.files = {}; Sync.err = '';
  await removeFile('sync').catch(() => {});
  if (wipe) {
    await Promise.all([clearPlans().catch(() => {}), removeFile('analyzer').catch(() => {}), removeFile('students').catch(() => {}), removeFile('caps').catch(() => {})]);
    location.reload();
    return;
  }
  setSyncPill();
  toast('상담방에서 나왔습니다. 이 기기의 자료는 그대로 있습니다.');
}

async function restoreSync() {
  setSyncPill();
  if (!SYNC_URL) return;
  const st = await loadFile('sync');
  if (!st || !st.enc || !st.token) return;
  Sync.client = new SyncClient({ url: SYNC_URL, room: st.room, enc: st.enc, idKey: st.idKey, token: st.token, since: st.capsV ? st.since : 0, vers: st.vers, capsV: 1 });   // 모집인원 기록을 모르던 판에서 올라왔으면 처음부터 다시 받는다
  Sync.name = st.name || '';
  Sync.files = st.files || {};
  for (const k of st.dirty || []) Sync.dirty.add(k);
  for (const k of st.capDirty || []) Sync.capDirty.add(k);
  setSyncPill();
  syncNow();
}

function wireSync() {
  $('btnSync').addEventListener('click', openSyncDlg);
  setInterval(() => { if (Sync.client && document.visibilityState === 'visible') syncNow(); }, 25000);
  document.addEventListener('visibilitychange', () => { if (document.visibilityState === 'visible') syncNow(); });
  window.addEventListener('online', () => syncNow());
}

// ------------------------------------------------------------------ 정시 모집인원 바꾸기 (수시 이월 반영)
// 대학이 보낸 PDF·엑셀을 읽어 고칠 곳을 보여 주고, 확인한 것만 바꾼다. 분석기 파일과 판정 계산은 건드리지 않는다.
const capsOf = (univ) => Object.fromEntries(Object.entries(S.caps).filter(([k]) => k.startsWith(univ + '|')));
// 대학 고르기의 값: 대학 이름 그대로, 또는 '이름|*' (모든 캠퍼스)
const inCapUniv = (univ) => (Cap.univ.endsWith('|*') ? baseUniv(univ) === Cap.univ.slice(0, -2) : univ === Cap.univ);
const saveCaps = () => saveFile('caps', { items: S.caps }).catch(() => toast('이 브라우저에 모집인원을 저장하지 못했습니다.'));

function fixGuns(rec) {
  for (const it of rec.items) { const i = S.ukIdx.get(it.uk); if (i !== undefined) it.gun = String(S.units[i].gun ?? ''); }
}
function applyCaps() {
  for (const u of S.units) {
    const o = S.caps[ukOf(u)];
    const on = o && isNum(o.c);
    u.cap = on ? o.c : u.cap0;
    u.gun = on && isGND(o.g) ? o.g : u.gun0;
    u.capBy = on ? o : null;
  }
  for (const rec of S.plans.values()) fixGuns(rec);
}
function refreshCaps() {
  if (!S.meta) return;
  applyCaps();
  buildFilterChips();
  if (S.res) { renderResults(); refreshMarks(); }
  if (S.drawerI >= 0) openDrawer(S.drawerI);
  if (!$('viewCmp').hidden) renderCmp();
}
function adoptCaps(v) {
  if (!v || typeof v.univ !== 'string' || !v.items || typeof v.items !== 'object') return false;
  const clean = {};
  for (const [k, o] of Object.entries(v.items)) {
    if (!k.startsWith(v.univ + '|') || !o || !(o.c === null || (Number.isInteger(o.c) && o.c >= 0 && o.c < 10000))) continue;
    clean[k] = { c: o.c, g: isGND(o.g) ? o.g : '', src: String(o.src || '').slice(0, 120), t: Number(o.t) || 0, by: String(o.by || '').slice(0, 20) };
  }
  const next = mergeCaps(S.caps, clean);
  if (Object.keys(clean).every((k) => JSON.stringify(next[k]) === JSON.stringify(S.caps[k]))) return false;
  S.caps = next;
  saveCaps();
  return true;
}

const Cap = { queue: [], total: 0, at: 0, file: null, univ: '', an: null, keys: null, rows: [], left: [], info: null, msg: '', busy: false, seq: 0 };

function openCaps(files = []) {
  const d = $('dlg');
  Object.assign(Cap, { queue: [], total: 0, at: 0, file: null, univ: '', an: null, keys: null, rows: [], left: [], info: null, msg: '', busy: false });
  d.dataset.kind = 'caps';
  d.classList.add('wide');
  d.hidden = false;
  $('dlgBg').hidden = false;
  d.onkeydown = (e) => { if (e.key === 'Escape') closeCaps(); };
  d.onclick = onCapsClick;
  d.onchange = onCapsChange;
  d.oninput = (e) => { if (e.target.matches('input[data-n]')) editCap(e.target); };
  d.ondragover = (e) => { if (d.dataset.kind === 'caps') e.preventDefault(); };
  d.ondrop = (e) => { if (d.dataset.kind !== 'caps') return; e.preventDefault(); addCapFiles([...e.dataTransfer.files]); };
  renderCaps();
  if (files.length) addCapFiles(files);
}
function closeCaps() {
  const d = $('dlg');
  Cap.seq++;
  d.hidden = true; $('dlgBg').hidden = true;
  d.classList.remove('wide');
  d.dataset.kind = '';
  d.onclick = d.onkeydown = d.onchange = d.oninput = d.ondragover = d.ondrop = null;
}

function addCapFiles(files) {
  if (!files.length || Cap.busy) return;
  if (!Cap.queue.length) { Cap.total = 0; Cap.at = 0; }
  Cap.queue.push(...files.map((file) => ({ file })));
  Cap.total += files.length;
  nextCap();
}

// 줄 선 파일을 하나씩 읽는다
async function nextCap() {
  const q = Cap.queue.shift();
  if (!q) { Object.assign(Cap, { file: null, an: null, rows: [], left: [], info: null, univ: '', msg: '' }); renderCaps(); return; }
  Cap.at++;
  const seq = ++Cap.seq;
  Object.assign(Cap, { file: q.file.name, an: null, univ: '', rows: [], left: [], info: null, msg: '', busy: true });
  renderCaps();
  try {
    const low = q.file.name.toLowerCase();
    if (!/\.(pdf|xlsx)$/.test(low)) throw new Error(/\.xls$/.test(low) ? '예전 엑셀(.xls)은 읽지 못합니다. 엑셀에서 .xlsx 로 저장해 주세요.' : 'PDF 또는 엑셀(.xlsx) 파일을 골라 주세요. 한글 파일은 PDF로 저장하면 됩니다.');
    const bytes = new Uint8Array(await q.file.arrayBuffer());
    const got = low.endsWith('.pdf') ? await (await import('./pdfgrid.js')).readPdf(bytes) : await readXlsxGrids(bytes);
    if (seq !== Cap.seq) return;
    const univs = [...new Set(S.units.map((u) => u.univ))];
    const bases = new Map(univs.map((u) => [baseUniv(u), u]));
    for (const u of univs) { const b = baseUniv(u); if (/대학교$/.test(b) && !bases.has(b.replace(/대학교$/, '대'))) bases.set(b.replace(/대학교$/, '대'), u); }
    Cap.bases = bases;
    Cap.an = analyze(got.grids, (t) => bases.get(t) || null);
    Cap.keys = new Set(Cap.an.cols.filter((c) => c.on).map((c) => c.key));
    const u = findUniv(got.text.slice(0, 3000), univs) || findUniv(q.file.name, univs) || findUniv(got.text, univs);
    Cap.univ = u || '';
    if (!Cap.an.tables.length) Cap.msg = "이 파일에서 '모집단위'와 군별 인원이 있는 표를 찾지 못했습니다. 아래에 직접 넣을 수 있습니다.";
    else if (!Cap.keys.size) Cap.msg = '수능 일반전형 인원 칸을 찾지 못했습니다. 아래에서 읽을 칸을 골라 주세요.';
    else if (!u) Cap.msg = '어느 대학의 파일인지 찾지 못했습니다. 대학을 골라 주세요.';
  } catch (e) {
    if (seq !== Cap.seq) return;
    Cap.msg = e && e.name === 'PasswordException' ? '암호가 걸린 PDF입니다. 암호를 푼 파일을 골라 주세요.' : e && e.name === 'InvalidPDFException' ? 'PDF 파일이 깨졌거나 PDF가 아닙니다.' : (e && e.message) || '파일을 읽지 못했습니다.';
  }
  Cap.busy = false;
  buildCapRows();
  renderCaps();
}

// 고른 대학의 모집단위마다 새 군·인원을 정한다
function buildCapRows() {
  Cap.rows = []; Cap.left = []; Cap.info = null;
  if (!Cap.univ) return;
  const units = S.units.filter((u) => inCapUniv(u.univ));
  let m = { hits: new Map(), left: [], member: new Map() };
  if (Cap.an && Cap.keys.size) {
    const x = extract(Cap.an, Cap.keys);
    Cap.info = x;
    const mine = x.entries.filter((e) => !e.univ || baseUniv(Cap.bases.get(e.univ) || e.univ) === baseUniv(Cap.univ.replace('|*', '')));
    m = match(mine, units.map((u) => ({ i: u.i, univ: u.univ, major: u.major, majorS: String(u.majorS || ''), gun: String(u.gun0) })));
  }
  for (const u of units) {
    const h = m.hits.get(u.i), g = m.member.get(u.i);
    const r = { i: u.i, n: u.cap >= 1 || u.capBy ? u.cap : null, g: isGND(u.gun) ? u.gun : '', on: false, note: '', how: h ? h.how : '' };
    if (h) {
      r.file = h.name;
      if (h.n === 0 && h.other) r.note = `수능 일반전형 없음 (다른 전형 ${h.other}명)`;
      else {
        r.n = h.n;
        if (isGND(h.gun)) r.g = h.gun;
        r.on = capChanged(u, r);
        if (h.group) r.note = `통합 선발: ${h.group.join(', ')}`;
        else if (!h.n) r.note = '파일에 인원 없음';
        else if (h.how === 'near') r.note = `파일의 이름: ${h.name}`;
      }
    } else if (g) r.note = `${g.name} ${g.gun || ''}군 ${g.n}명 통합 선발에 들어감`;
    else if (Cap.info) r.note = '파일에 없음';
    Cap.rows.push(r);
  }
  const rank = (r) => (r.on ? 0 : r.how ? 1 : 2);
  Cap.rows.sort((a, b) => rank(a) - rank(b));
  Cap.left = m.left;
}
const capChanged = (u, r) => isNum(r.n) && (r.n !== u.cap || (isGND(r.g) && r.g !== u.gun));
const capNow = (u) => (isNum(u.cap) && u.cap > 0 && u.cap < 1 ? '미정' : u.cap === 0 ? '없음' : u.cap);

function capRowHtml(r) {
  const u = S.units[r.i];
  return `<tr data-i="${r.i}" class="${r.on ? 'on' : ''}">
    <td class="c"><input type="checkbox" data-on ${r.on ? 'checked' : ''} aria-label="${esc(u.major)} 바꾸기"></td>
    <td><b>${esc(u.major)}</b>${u.univ !== Cap.univ ? ` <span class="u-sub">${esc(u.univ)}</span>` : ''}${r.note ? `<div class="u-sub${r.how === 'near' ? ' near' : ''}">${esc(r.note)}</div>` : ''}</td>
    <td class="now">${esc(gunLabel(u.gun))} ${esc(capNow(u))}</td>
    <td class="new"><select data-g aria-label="군"><option value="">${isGND(u.gun) ? '-' : '군'}</option>${['가', '나', '다'].map((g) => `<option value="${g}"${r.g === g ? ' selected' : ''}>${g}군</option>`).join('')}</select><input type="number" min="0" max="9999" step="1" inputmode="numeric" data-n value="${isNum(r.n) ? r.n : ''}" placeholder="-" aria-label="새 인원"></td></tr>`;
}

function capSumHtml() {
  const s = Cap.info && Cap.info.sums;
  if (!s) return '';
  const parts = Object.entries(s).filter(([, v]) => v.sum || v.total).map(([g, v]) => {
    const ok = v.total === null ? null : v.total === v.sum;
    return `<span class="capsum ${ok === null ? '' : ok ? 'ok' : 'bad'}">${g ? g + '군' : '합계'} ${v.sum}명${ok === null ? '' : ok ? ' ✔' : ` ⚠ 파일의 총계 ${v.total}명과 다름`}</span>`;
  });
  const all = Object.values(s).filter((v) => v.sum || v.total);
  const good = all.length && all.every((v) => v.total === v.sum);
  return `<div class="capsums">읽은 인원 ${parts.join(' ')}${good ? '<span class="u-sub">파일의 총계와 맞습니다</span>' : all.some((v) => v.total !== null && v.total !== v.sum) ? '<span class="u-sub">표를 잘못 읽었을 수 있으니 아래 인원을 파일과 견주어 보세요</span>' : ''}</div>${Cap.info.bad.length ? `<p class="u-sub">숫자로 읽지 못한 칸: ${esc(Cap.info.bad.slice(0, 6).join(', '))}</p>` : ''}`;
}

function renderCaps() {
  const d = $('dlg');
  const keep = d.querySelector('.captable'), top = keep ? keep.scrollTop : 0;
  const univs = [...new Set(S.units.map((u) => u.univ))].sort((a, b) => a.localeCompare(b, 'ko'));
  const cnt = new Map();
  for (const u of univs) cnt.set(baseUniv(u), (cnt.get(baseUniv(u)) || 0) + 1);
  const opts = univs.map((u) => [u, u]);
  for (const [b, k] of cnt) if (k > 1) { const at = opts.findIndex(([v]) => baseUniv(v) === b); opts.splice(at, 0, [b + '|*', `${b} (모든 캠퍼스)`]); }
  const n = Cap.rows.filter((r) => r.on).length;
  const changed = S.units.filter((u) => u.capBy).length;
  const mine = Cap.univ ? S.units.filter((u) => u.capBy && inCapUniv(u.univ)).length : 0;
  const free = Cap.rows.filter((r) => !r.how);
  d.innerHTML = `<h3>정시 모집인원 바꾸기 ${Cap.total > 1 && Cap.file ? `<small>${Cap.at}/${Cap.total}</small>` : ''}</h3>
    ${Cap.file ? `<p class="capfile">📄 <b>${esc(Cap.file)}</b> ${Cap.busy ? '읽는 중…' : ''}</p>` : `<p>대학이 보낸 <b>수시 이월이 반영된 모집인원</b> 파일(PDF·엑셀)을 넣으면 모집단위마다 군과 인원을 찾아 줍니다. 확인한 뒤 적용합니다.</p>
    <label class="zone capzone" tabindex="0"><input type="file" id="capFile" accept=".pdf,.xlsx" multiple hidden><b>모집인원 파일 고르기</b><small>여러 대학 파일을 한 번에 골라도 됩니다. 여기에 끌어다 놓아도 됩니다.</small></label>`}
    ${Cap.msg ? `<p class="capmsg">⚠ ${esc(Cap.msg)}</p>` : ''}
    ${Cap.busy ? '' : `<div class="caprow"><label>대학 <select class="inp light" id="capUniv"><option value="">${Cap.file ? '대학을 고르세요' : '파일 없이 직접 고치려면 대학을 고르세요'}</option>${opts.map(([v, t]) => `<option value="${esc(v)}"${v === Cap.univ ? ' selected' : ''}>${esc(t)}</option>`).join('')}</select></label>${changed ? `<span class="u-sub">지금까지 ${changed}개 모집단위를 바꿈</span>` : ''}</div>`}
    ${Cap.univ ? capSumHtml() : ''}
    ${Cap.an && Cap.an.cols.length && !Cap.busy ? `<details class="capcols"${Cap.keys.size ? '' : ' open'}><summary>읽은 칸: ${esc(Cap.an.cols.filter((c) => Cap.keys.has(c.key)).map((c) => c.label).join(' / ') || '없음')}</summary><div class="chips">${Cap.an.cols.map((c, i) => `<button class="chip" data-col="${i}" aria-pressed="${Cap.keys.has(c.key)}">${esc(c.label)}</button>`).join('')}</div></details>` : ''}
    ${Cap.left.length ? `<div class="capleft"><b>분석기에서 짝을 찾지 못한 모집단위</b>${Cap.left.map((e, k) => `<div><span>${esc(e.name)} · ${e.gun ? e.gun + '군 ' : ''}${e.n}명</span><select data-left="${k}"><option value="">분석기에 없음 (넘어가기)</option>${[...free].sort((a, b) => (b.i === e.guess) - (a.i === e.guess)).map((r) => `<option value="${r.i}"${e.to === r.i ? ' selected' : ''}>${r.i === e.guess ? '비슷함: ' : ''}${esc(S.units[r.i].major)}</option>`).join('')}</select></div>`).join('')}</div>` : ''}
    ${Cap.rows.length ? `<div class="captable"><table><thead><tr><th class="c">적용</th><th>모집단위</th><th>지금</th><th>새 군 · 인원</th></tr></thead><tbody>${Cap.rows.map(capRowHtml).join('')}</tbody></table></div>
    <p class="u-sub">수능 일반전형 인원입니다. 판정(적정·예상·소신)은 분석기 계산 그대로이며, 인원이 늘면 실제 합격선은 달라질 수 있습니다.</p>` : ''}
    <div class="dlg-btns wrap">${mine ? `<button class="btn small" data-cap="reset" title="이 대학의 인원을 분석기에 적힌 값으로 되돌립니다">분석기 값으로 되돌리기</button>` : ''}<button class="btn small" data-cap="close">닫기</button>${Cap.file && !Cap.busy ? `<button class="btn small" data-cap="skip">${Cap.queue.length ? '건너뛰고 다음 파일' : '다른 파일'}</button>` : ''}${Cap.rows.length ? `<button class="btn small primary" data-cap="apply" ${n ? '' : 'disabled'}>${n}개 적용</button>` : ''}</div>`;
  const t = d.querySelector('.captable');
  if (t) t.scrollTop = top;
}

const capRowOf = (el) => { const tr = el.closest('tr[data-i]'); return tr ? [Cap.rows.find((r) => r.i === Number(tr.dataset.i)), tr] : [null, null]; };
function markCap(r, tr) {
  tr.classList.toggle('on', r.on);
  tr.querySelector('[data-on]').checked = r.on;
  const n = Cap.rows.filter((x) => x.on).length, b = $('dlg').querySelector('[data-cap="apply"]');
  b.textContent = `${n}개 적용`; b.disabled = !n;
}
function editCap(el) {
  const [r, tr] = capRowOf(el);
  if (!r) return;
  const s = tr.querySelector('[data-n]').value.trim();
  r.n = /^\d{1,4}$/.test(s) ? Number(s) : null;
  r.g = tr.querySelector('[data-g]').value;
  r.on = capChanged(S.units[r.i], r);
  markCap(r, tr);
}
function onCapsChange(e) {
  const t = e.target;
  if (t.id === 'capFile') addCapFiles([...t.files]);
  else if (t.id === 'capUniv') { Cap.univ = t.value; if (!Cap.an) Cap.msg = ''; else if (Cap.keys.size) Cap.msg = ''; buildCapRows(); renderCaps(); }
  else if (t.matches('[data-g]')) editCap(t);
  else if (t.matches('[data-on]')) {
    const [r, tr] = capRowOf(t);
    r.on = t.checked && isNum(r.n);
    if (t.checked && !r.on) toast('새 인원을 먼저 넣어 주세요.');
    markCap(r, tr);
  } else if (t.matches('[data-left]')) {
    const e2 = Cap.left[Number(t.dataset.left)];
    const old = Cap.rows.find((r) => r.i === e2.to), u0 = old && S.units[old.i];
    if (old) { old.n = u0.cap >= 1 || u0.capBy ? u0.cap : null; old.g = isGND(u0.gun) ? u0.gun : ''; old.on = false; old.note = '파일에 없음'; }
    e2.to = t.value === '' ? undefined : Number(t.value);
    const r = Cap.rows.find((x) => x.i === e2.to);
    if (r) { r.n = e2.n; if (isGND(e2.gun)) r.g = e2.gun; r.note = `파일의 이름: ${e2.name}`; r.on = capChanged(S.units[r.i], r); Cap.rows = [r, ...Cap.rows.filter((x) => x !== r)]; }
    renderCaps();
  }
}
function onCapsClick(e) {
  const c = e.target.closest('button[data-col]');
  if (c) {
    const k = Cap.an.cols[Number(c.dataset.col)].key;
    if (Cap.keys.has(k)) Cap.keys.delete(k); else Cap.keys.add(k);
    buildCapRows(); renderCaps();
    const det = $('dlg').querySelector('.capcols'); if (det) det.open = true;
    return;
  }
  const b = e.target.closest('button[data-cap]');
  if (!b) return;
  const act = b.dataset.cap;
  if (act === 'close') closeCaps();
  else if (act === 'skip') nextCap();
  else if (act === 'reset') {
    setCaps(S.units.filter((u) => u.capBy && inCapUniv(u.univ)).map((u) => [u, null, '']), '');
    toast(`${Cap.univ.replace('|*', '')} 모집인원을 분석기 값으로 되돌렸습니다.`);
    buildCapRows(); renderCaps();
  } else if (act === 'apply') {
    const list = Cap.rows.filter((r) => r.on && isNum(r.n)).map((r) => [S.units[r.i], r.n, r.g]);
    setCaps(list, Cap.file || '');
    toast(`${Cap.univ.replace('|*', '')} 모집인원 ${list.length}개를 바꿨습니다.`);
    if (Cap.queue.length) nextCap(); else closeCaps();
  }
}
function setCaps(list, src) {
  const t = Date.now();
  for (const [u, c, g] of list) {
    S.caps[ukOf(u)] = { c, g: isGND(g) ? g : '', src: String(src).slice(0, 120), t, by: Sync.name || '' };
    if (Sync.client) Sync.capDirty.add(u.univ);
  }
  saveCaps();
  keepStorage();
  refreshCaps();
  if (Sync.client) saveSyncState().then(() => syncSoon());
}

// ------------------------------------------------------------------ 계획 파일로 저장·불러오기
function saveBlob(name, blob) {
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = name;
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 2000);
}
function exportPlans() {
  const plans = [...S.plans.values()];
  if (!plans.length) { toast('저장할 계획이 없습니다.'); return; }
  const data = { app: 'jeongsi-finder', kind: 'plans', version: 1, saved: new Date().toISOString(), analyzer: S.meta ? S.meta.title : '', plans };
  const d = new Date();
  const stamp = `${d.getFullYear()}${String(d.getMonth() + 1).padStart(2, '0')}${String(d.getDate()).padStart(2, '0')}`;
  saveBlob(`정시_지원계획_${stamp}.json`, new Blob([JSON.stringify(data, null, 1)], { type: 'application/json' }));
  toast('학생 이름과 내신이 든 파일입니다. 학교 컴퓨터에만 보관하세요.');
}
async function importPlans(file) {
  try {
    const data = JSON.parse(await file.text());
    if (!data || data.app !== 'jeongsi-finder' || !Array.isArray(data.plans)) throw new Error('이 앱에서 저장한 계획 파일이 아닙니다.');
    let n = 0, merged = 0;
    for (const p of data.plans) {
      if (!p || typeof p.key !== 'string' || !Array.isArray(p.items)) continue;
      const rec = { key: p.key, ban: p.ban ?? null, num: p.num ?? null, name: String(p.name ?? ''), nsn: {}, items: [], updated: 0 };
      for (const [r, v] of Object.entries(p.nsn || {})) if (isNum(v)) rec.nsn[r] = v;
      for (const it of p.items) {
        if (!it || typeof it.uk !== 'string') continue;
        rec.items.push({ uk: it.uk, univ: String(it.univ ?? ''), major: String(it.major ?? ''), gun: String(it.gun ?? ''), status: it.status === 'apply' ? 'apply' : 'cand', memo: String(it.memo ?? '').slice(0, 2000), at: Number(it.at) || Date.now() });
      }
      const old = S.plans.get(rec.key);
      if (old) {
        merged++;
        for (const it of rec.items) if (!old.items.some((x) => x.uk === it.uk)) old.items.push(it);
        Object.assign(old.nsn, rec.nsn);
        persist(old);
      } else persist(rec);
      n++;
    }
    toast(`학생 ${n}명의 계획을 불러왔습니다${merged ? ` (이미 있던 ${merged}명은 합침)` : ''}.`);
    refreshMarks();
    if (S.res) recompute();
  } catch (e) {
    toast('계획 파일을 읽지 못했습니다: ' + e.message);
  }
}

function downloadTemplate() {
  saveBlob('학생_수능성적_양식.xlsx', new Blob([studentTemplate()], { type: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet' }));
}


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
    '적정점수', '예상점수', '소신점수', '점수 차', '적정누백', '예상누백', '소신누백', '여유(예상누백-내누백)',
    ...S.lines[b].pastLabel.map((l) => `입결 ${l} 합격권`), ...S.lines[b].pastLabel.map((l) => `입결 ${l} 상위70%`),
    '대학구분', '학과특성', '선발유형', '수탐선택', '수능요소', '수능조합'];
  const rows = [head];
  for (const i of S.view) {
    const u = S.units[i];
    rows.push([S.res.verdictNames[S.res.bases[0].verdict[i]], u.gun, u.univ, u.major, u.sido, u.sigun, u.cap,
      r2(myScore(b, i, 0)), r2(myScore(b, i, 1)), r2(myScore(b, i, 2)), r2(myScore(b, i, 3)), S.res.bases[b].rank[i],
      r2(cutAt(b, i, 0)), r2(cutAt(b, i, 1)), r2(cutAt(b, i, 2)), gapOf(b, i).txt.replace('−', '-'), r2(cutAt(b, i, 3)), r2(cutAt(b, i, 4)), r2(cutAt(b, i, 5)), r2(marginPct(i)),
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
  const students = list.map(([s]) => ({ scores: scoresOf(s), naesin: naesinOf(stuKey(s)) }));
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
const TABS = { student: ['tabStudent', 'viewStudent'], plan: ['tabPlan', 'viewPlan'], cmp: ['tabCmp', 'viewCmp'], unit: ['tabUnit', 'viewUnit'] };
function selectTab(which) {
  for (const [k, [tab, view]] of Object.entries(TABS)) {
    $(tab).setAttribute('aria-selected', String(k === which));
    $(view).hidden = k !== which;
  }
  // 지원 계획·비교 화면에서도 왼쪽(학생·점수·내신)은 그대로 쓴다
  const side = $('studentSide');
  const host = which === 'plan' ? $('planSideHost') : which === 'cmp' ? $('cmpSideHost') : $('studentSideHost');
  if (which !== 'unit' && side.parentElement !== host) host.appendChild(side);
  if (which === 'plan') renderPlan();
  if (which === 'cmp') renderCmp();
  window.scrollTo({ top: 0 });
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
  wirePlan();
  wireCmp();
  $('nsBox').addEventListener('input', onNaesinInput);
  $('levelSel').addEventListener('change', (e) => { S.level = e.target.value; S.shown = 100; renderResults(); });
  $('foldNote').addEventListener('click', (e) => { const b = e.target.closest('[data-level]'); if (!b) return; S.level = b.dataset.level; S.shown = 100; renderResults(); });
  $('btnTemplate').addEventListener('click', downloadTemplate);
  $('dlgBg').addEventListener('click', () => { $('dlg').hidden = true; $('dlgBg').hidden = true; });
  $('btnStart').addEventListener('click', () => {
    if (!S.students.length && !S.started) {          // 성적 파일이 없으면 학생을 고를 수 없다: 조용히 직접 입력으로 넘기지 않고 알린다
      noteNoStudents();
      toast("성적 파일을 먼저 골라 주세요. 점수만 넣어 보려면 '점수 직접 넣기'를 누르세요.");
      $('dropStudents').querySelector('.zone').focus();
      return;
    }
    startWork(false);
  });
  $('btnPickStudents').addEventListener('click', () => $('fileStudents').click());
  $('btnManual').addEventListener('click', () => { S.g = {}; startWork(true); });
  $('btnFiles').addEventListener('click', () => { $('workspace').hidden = true; $('setup').hidden = false; $('btnStart').textContent = '돌아가기'; window.scrollTo(0, 0); });
  $('btnPrint').addEventListener('click', () => window.print());
  $('forgetAnalyzer').addEventListener('click', async () => { await removeFile('analyzer').catch(() => {}); $('forgetAnalyzer').hidden = true; toast('기억한 분석기 파일을 지웠습니다.'); });
  $('forgetStudents').addEventListener('click', async () => { await removeFile('students').catch(() => {}); $('forgetStudents').hidden = true; $('rememberStudents').checked = false; writePref(PREF_STUDENTS, false); toast('기억한 성적 파일을 지웠습니다.'); });
  $('rememberStudents').addEventListener('change', async (e) => {
    writePref(PREF_STUDENTS, e.target.checked);
    if (!e.target.checked) { await removeFile('students').catch(() => {}); $('forgetStudents').hidden = true; }
    else if (S.studentsFile) {                        // 이미 읽은 파일이 있으면 다시 고르지 않아도 지금 기억한다
      try { await saveFile('students', S.studentsFile); $('forgetStudents').hidden = false; keepStorage(); toast('성적 파일을 이 기기에 기억했습니다.'); }
      catch { toast('이 기기에 성적 파일을 기억하지 못했습니다(저장 공간 부족 등).'); }
    }
    noteNoStudents();
  });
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
  $('tabPlan').addEventListener('click', () => selectTab('plan'));
  $('tabCmp').addEventListener('click', () => selectTab('cmp'));
  $('tabUnit').addEventListener('click', () => selectTab('unit'));
  $('drawerBg').addEventListener('click', closeDrawer);
  $('drawer').addEventListener('click', (e) => {
    if (e.target.id === 'dClose') { closeDrawer(); return; }
    const b = e.target.closest('button[data-act]');
    if (!b || S.drawerI < 0) return;
    const i = S.drawerI;
    const it = itemOf(curKey(), i);
    if (b.dataset.act === 'save') { if (it) unsaveUnit(i); else saveUnit(i, 'cand'); }
    else if (b.dataset.act === 'apply') saveUnit(i, it && it.status === 'apply' ? 'cand' : 'apply');
    else if (b.dataset.act === 'cmp') toggleCmp(i);
  });
  let dm = 0;
  $('drawer').addEventListener('input', (e) => {
    if (e.target.matches('textarea[data-act="memo"]') && S.drawerI >= 0) {
      const rec = S.plans.get(curKey());
      const it = itemOf(curKey(), S.drawerI);
      if (!it) return;
      it.memo = e.target.value;
      clearTimeout(dm);
      dm = setTimeout(() => { persist(rec); if (!$('viewPlan').hidden) renderPlan(); }, 400);
    } else if (e.target.matches('input[data-ns]')) {
      onNaesinInput(e);
    }
  });
  document.addEventListener('keydown', (e) => {
    if (e.key === 'Escape' && !$('drawer').hidden) closeDrawer();
    if (e.key === 'Escape' && !$('dlg').hidden) { $('dlg').hidden = true; $('dlgBg').hidden = true; }
    if (e.target.matches('input, select, textarea') || $('workspace').hidden || !$('viewUnit').hidden) return;
    if (e.altKey && e.key === 'ArrowDown') { e.preventDefault(); $('nextStu').click(); }
    if (e.altKey && e.key === 'ArrowUp') { e.preventDefault(); $('prevStu').click(); }
  });
  window.addEventListener('beforeprint', () => { if (S.view.length > S.shown) { S.printShown = S.shown; S.shown = S.view.length; renderTable(); } });
  window.addEventListener('afterprint', () => { if (S.printShown) { S.shown = S.printShown; S.printShown = 0; renderTable(); } });
  if (!('DecompressionStream' in window)) {
    setStatus('stAnalyzer', 'err', '이 브라우저는 엑셀 압축 풀기를 지원하지 않습니다. 최신 크롬·엣지·웨일·사파리를 써 주세요.');
    return;
  }
  allPlans().then((list) => {
    for (const r of list) if (r && r.key) { r.nsn = r.nsn || {}; r.items = r.items || []; S.plans.set(r.key, r); S.snap.set(r.key, snapOf(r)); }
    if (S.res) { recompute(); updateTabCounts(); }
  });
  $('btnCaps').addEventListener('click', () => openCaps());
  loadFile('caps').then((r) => { if (r && r.items) S.caps = mergeCaps(S.caps, r.items); }).then(restoreRemembered).then(restoreSync);
  wireSync();
}

init();

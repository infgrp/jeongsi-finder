// 고속성장분석기(실채점판) 파일을 읽어 학생 점수로 모집단위별 판정을 계산한다.
// 시트·열 위치는 파일의 머리글에서 찾는다(이름으로 찾으므로 판이 바뀌어도 웬만하면 그대로 동작).
import { readXlsb } from './xlsb.js';
import { Workbook, XErr } from './engine.js';
import { normSubject } from './subjects.js';

export const BASES = [
  { key: 'all', label: '전체', sheet: '전체기준분석결과' },
  { key: 'sci', label: '이과', sheet: '이과기준분석결과' },
  { key: 'lib', label: '문과', sheet: '문과기준분석결과' },
];

const txt = (v) => (v === null || v === undefined ? '' : v instanceof XErr ? v.s : String(v));

export class Analyzer {
  static async fromBytes(bytes, progress) {
    const raw = await readXlsb(bytes, progress);
    progress?.({ step: 'compile' });
    return new Analyzer(raw);
  }

  constructor(raw) {
    const wb = (this.wb = new Workbook(raw));
    for (const n of ['수능입력', ...BASES.map((b) => b.sheet)]) {
      if (!wb.sheet(n)) throw new Error(`'${n}' 시트가 없습니다. 고속성장분석기 실채점판(xlsb) 파일인지 확인해 주세요.`);
    }
    this.su = wb.sheet('수능입력');
    this.title = txt(wb.cell(this.su, 0, 0));
    this.findSubjects();
    this.findNaesin();
    this.findColumns();
    this.readUnits();
  }

  // 수능입력: '과목' 머리글 아래 B열 과목, C열 입력, D 백분위, E 등급, F 누적(%)
  findSubjects() {
    const { wb, su } = this;
    let head = -1;
    for (let r = 0; r < 30 && head < 0; r++) if (txt(wb.cell(su, r, 1)) === '과목') head = r;
    if (head < 0) throw new Error("'수능입력' 시트에서 과목 표를 찾지 못했습니다.");
    let r = head + 1;
    while (r < head + 5 && !txt(wb.cell(su, r, 1))) r++;
    if (txt(wb.cell(su, r, 1)) === '과목' || /표준점수/.test(txt(wb.cell(su, r, 2)))) r++;
    this.subjects = [];
    let area = '';
    for (; r < head + 80; r++) {
      const name = txt(wb.cell(su, r, 1));
      if (!name) break;
      const a = txt(wb.cell(su, r, 0));
      if (a) area = a;
      const key = normSubject(name);
      const formula = wb.isFormula(su, r, 2);
      const grade = /영어|한국사|외국어/.test(area);
      this.subjects.push({ row: r, name, key, area, formula, kind: grade ? 'grade' : 'std' });
      if (!formula) wb.markInput(su, r, 2);
    }
    this.inputs = this.subjects.filter((s) => !s.formula);
    this.keys = new Set(this.inputs.map((s) => s.key));
    if (!this.keys.has('영어') || !this.keys.has('국어(화작)')) throw new Error('수능 입력 과목을 알아보지 못했습니다.');
  }

  // 내신입력: 노란 칸(직접입력)에 넣은 값이 어느 환산식의 내신점수를 바꾸는지 찾는다.
  // 분석결과 시트를 계산하기 전에 입력 칸으로 표시해야 다시 계산된다(엔진이 첫 계산 때 의존 관계를 적어 둔다).
  findNaesin() {
    const { wb } = this;
    this.ns = null;
    const sh = wb.sheet('내신입력');
    if (!sh) return;
    let h = -1;
    for (let r = 0; r < 20 && h < 0; r++) for (let c = 0; c < 6; c++) if (txt(wb.cell(sh, r, c)).replace(/\s/g, '') === '환산식') { h = r; break; }
    if (h < 0) return;
    const names = [];
    for (let c = 0; c < 12; c++) names.push(txt(wb.cell(sh, h, c)).replace(/\s/g, ''));
    const cConv = names.indexOf('환산식');
    const cIn = names.indexOf('직접입력');
    const cOut = names.indexOf('내신점수');
    const cDef = names.findIndex((x) => /^비교내신/.test(x));
    const cMax = names.findIndex((x) => /만점/.test(x));
    if (cConv < 0 || cIn < 0 || cOut < 0) return;
    const rows = [];
    for (let r = h + 1; r < Math.min(sh.nr, h + 300); r++) {
      if (!txt(wb.cell(sh, r, cConv))) break;
      rows.push(r);
      if (!wb.isFormula(sh, r, cIn)) wb.markInput(sh, r, cIn);
    }
    const inputs = rows.filter((r) => !wb.isFormula(sh, r, cIn));
    const out = () => rows.map((r) => wb.cell(sh, r, cOut));
    wb.nextGeneration();
    const base = out();
    const slots = [];
    for (const r of inputs) {
      for (const q of inputs) wb.setInput(sh, q, cIn, null);
      wb.setInput(sh, r, cIn, 7.123456);
      wb.nextGeneration();
      const now = out();
      const convs = rows.filter((q, k) => now[k] !== base[k]).map((q) => txt(wb.cell(sh, q, cConv)));
      if (!convs.length) continue;
      const mx = cMax >= 0 ? wb.cell(sh, r, cMax) : null;
      slots.push({ row: r, name: txt(wb.cell(sh, r, cConv)), convs, max: typeof mx === 'number' ? mx : null, hint: typeof mx === 'string' ? mx.trim() : '' });
    }
    for (const q of inputs) wb.setInput(sh, q, cIn, null);
    wb.nextGeneration();
    this.ns = { sh, cIn, cOut, cDef, slots };
  }

  setNaesin(naesin) {
    if (!this.ns) return;
    const { wb } = this;
    for (const s of this.ns.slots) {
      const v = naesin ? naesin[s.row] : null;
      wb.setInput(this.ns.sh, s.row, this.ns.cIn, typeof v === 'number' && Number.isFinite(v) ? v : null);
    }
  }

  // 지금 학생으로 본 내신 칸: 기본값(비교내신)과 실제로 쓰인 내신점수
  naesinValues() {
    if (!this.ns) return [];
    const { wb } = this;
    const { sh, cDef, cOut } = this.ns;
    const num = (v) => (typeof v === 'number' && Number.isFinite(v) ? v : null);
    return this.ns.slots.map((s) => ({ row: s.row, def: cDef >= 0 ? num(wb.cell(sh, s.row, cDef)) : null, val: num(wb.cell(sh, s.row, cOut)) }));
  }

  findColumns() {
    const { wb } = this;
    this.cols = [];
    for (const b of BASES) {
      const sh = wb.sheet(b.sheet);
      let head = -1;
      for (let r = 0; r < 15 && head < 0; r++) {
        for (let c = 0; c < 10; c++) if (txt(wb.cell(sh, r, c)) === '합격가능성') { head = r; break; }
      }
      if (head < 0) throw new Error(`'${b.sheet}' 시트에서 머리글을 찾지 못했습니다.`);
      const names = [];
      for (let c = 0; c < sh.nc; c++) names.push(txt(wb.cell(sh, head, c)).trim());
      const find = (pred, from = 0) => { for (let c = from; c < names.length; c++) if (pred(names[c])) return c; return -1; };
      const at = (n) => find((x) => x === n);
      const m = {
        gye: at('계열'), univ: at('대학교'), major: at('전공'), verdict: at('합격가능성'),
        su: at('수능점수'), ns: at('내신점수'), tot: at('수능+내신'),
      };
      m.pct = find((x) => /누백$/.test(x) && !/^(적정|예상|소신)/.test(x), m.tot + 1);
      m.rank = find((x) => /^전국등수/.test(x), m.tot + 1);
      m.cut = [at('적정점수'), at('예상점수'), at('소신점수')];
      m.cutPct = [at('적정누백'), at('예상누백'), at('소신누백')];
      const years = [];
      for (let c = Math.max(...m.cutPct) + 1; c < names.length && /^\d{4}$/.test(names[c]); c++) years.push(c);
      m.past = years.slice(0, years.length >> 1);
      m.past70 = years.slice(years.length >> 1);
      m.pastLabel = m.past.map((c) => names[c]);
      for (const [k, v] of Object.entries(m)) {
        if (v === -1 || (Array.isArray(v) && v.some((x) => x === -1))) {
          throw new Error(`'${b.sheet}' 시트에 '${k}' 열이 없습니다.`);
        }
      }
      const opt = {};
      const OPT = {
        kind: '대학구분', gun: '모집군', cap: '정원', sido: '시도', sigun: '시군', trait: '학과특성',
        univS: '대학교(약칭)', majorS: '전공(약칭)', sel: '선발유형', conv: '점수환산', sutam: '수탐선택',
        elem: '수능요소', combo: '수능조합', req: '필수', opt: '선택', wsel: '가중택', tamN: '탐구과목수',
        wK: '국어배점', wM: '수학배점', wT: '탐구배점', rK: '국어구성비', rM: '수학구성비', rT: '탐구구성비',
      };
      for (const [k, n] of Object.entries(OPT)) opt[k] = at(n);
      opt.eng = [];
      for (let g = 1; g <= 9; g++) opt.eng.push(at(`영어${g}환점`));
      this.cols.push({ sh, head, m, opt, pctName: names[m.pct] });
    }
  }

  readUnits() {
    const { wb } = this;
    const { sh, head, m, opt } = this.cols[0];
    const start = head + 1;
    let end = start;
    while (end < sh.nr && txt(wb.cell(sh, end, m.univ))) end++;
    this.start = start;
    this.n = end - start;
    const val = (r, c) => {
      if (c < 0) return null;
      const v = wb.cell(sh, r, c);
      return v instanceof XErr ? null : v;
    };
    this.units = [];
    for (let i = 0; i < this.n; i++) {
      const r = start + i;
      const u = {
        i, gye: txt(val(r, m.gye)), univ: txt(val(r, m.univ)), major: txt(val(r, m.major)),
      };
      for (const [k, c] of Object.entries(opt)) {
        if (k === 'eng') u.eng = c.map((x) => val(r, x));
        else u[k] = val(r, c);
      }
      this.units.push(u);
    }
    // 세 기준 시트의 행 순서가 같은지 확인
    this.sameRows = this.cols.every(({ sh: s, m: mm }) => {
      for (let i = 0; i < this.n; i += 97) {
        if (txt(wb.cell(s, start + i, mm.univ)) !== this.units[i].univ || txt(wb.cell(s, start + i, mm.major)) !== this.units[i].major) return false;
      }
      return true;
    });
    if (!this.sameRows) throw new Error('세 분석결과 시트의 모집단위 순서가 서로 다릅니다.');
    // 기준별 지원선·과거 입결 (학생 점수와 무관)
    this.lines = this.cols.map(({ sh: s, m: mm }) => {
      const cut = new Float64Array(this.n * 6).fill(NaN);
      const past = new Float64Array(this.n * mm.past.length * 2).fill(NaN);
      const np = mm.past.length;
      for (let i = 0; i < this.n; i++) {
        const r = start + i;
        for (let k = 0; k < 3; k++) {
          const a = wb.cell(s, r, mm.cut[k]), b = wb.cell(s, r, mm.cutPct[k]);
          if (typeof a === 'number') cut[i * 6 + k] = a;
          if (typeof b === 'number') cut[i * 6 + 3 + k] = b;
        }
        for (let k = 0; k < np; k++) {
          const a = wb.cell(s, r, mm.past[k]), b = wb.cell(s, r, mm.past70[k]);
          if (typeof a === 'number') past[i * np * 2 + k] = a;
          if (typeof b === 'number') past[i * np * 2 + np + k] = b;
        }
      }
      return { cut, past, np, pastLabel: mm.pastLabel };
    });
  }

  // 학생 점수 넣고 계산. scores: { 과목키: 숫자 } (없는 과목은 빈칸)
  compute(scores, naesin) {
    const { wb, su } = this;
    for (const s of this.inputs) {
      const v = scores[s.key];
      wb.setInput(su, s.row, 2, typeof v === 'number' && Number.isFinite(v) ? v : null);
    }
    this.setNaesin(naesin);
    wb.nextGeneration();
    const derived = this.subjects.map((s) => ({
      key: s.key,
      score: wb.cell(su, s.row, 2),
      pct: wb.cell(su, s.row, 3),
      grade: wb.cell(su, s.row, 4),
      cum: wb.cell(su, s.row, 5),
      top: wb.cell(su, s.row, 6),     // 만점자의 점수
    }));
    const verdictCodes = new Map();
    const verdictNames = [];
    const code = (v) => {
      const t = txt(v);
      let k = verdictCodes.get(t);
      if (k === undefined) { k = verdictNames.length; verdictNames.push(t); verdictCodes.set(t, k); }
      return k;
    };
    const num = (v) => (typeof v === 'number' ? v : NaN);
    const out = this.cols.map(({ sh, m }) => {
      const n = this.n;
      const verdict = new Uint8Array(n);
      const score = new Float64Array(n * 4);       // 수능, 내신, 수능+내신, 누백
      const rank = new Array(n);
      for (let i = 0; i < n; i++) {
        const r = this.start + i;
        verdict[i] = code(wb.cell(sh, r, m.verdict));
        score[i * 4] = num(wb.cell(sh, r, m.su));
        score[i * 4 + 1] = num(wb.cell(sh, r, m.ns));
        score[i * 4 + 2] = num(wb.cell(sh, r, m.tot));
        score[i * 4 + 3] = num(wb.cell(sh, r, m.pct));
        rank[i] = txt(wb.cell(sh, r, m.rank));
      }
      return { verdict, score, rank };
    });
    return { derived, verdictNames, bases: out, naesin: this.naesinValues() };
  }

  // 고른 모집단위만 계산 (여러 학생을 빠르게 훑을 때). 결과: 단위마다 [판정 글자, 수능+내신, 기준별 누백 3개]
  // naesin: { 내신입력 행 번호: 직접 넣은 내신 } (없으면 분석기 기본값)
  computeSome(scores, idxs, naesin) {
    const { wb, su } = this;
    for (const s of this.inputs) {
      const v = scores[s.key];
      wb.setInput(su, s.row, 2, typeof v === 'number' && Number.isFinite(v) ? v : null);
    }
    this.setNaesin(naesin);
    wb.nextGeneration();
    const num = (v) => (typeof v === 'number' ? v : null);
    return idxs.map((i) => {
      const r = this.start + i;
      const c0 = this.cols[0];
      return [
        txt(wb.cell(c0.sh, r, c0.m.verdict)),
        num(wb.cell(c0.sh, r, c0.m.tot)),
        ...this.cols.map(({ sh, m }) => num(wb.cell(sh, r, m.pct))),
      ];
    });
  }

  // 검증용: 아무 칸이나 읽기
  value(sheetName, r, c) {
    const sh = this.wb.sheet(sheetName);
    return sh ? this.wb.cell(sh, r, c) : null;
  }
}

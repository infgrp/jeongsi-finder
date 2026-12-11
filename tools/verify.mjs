// 개발용 검증: JS 계산 엔진 결과를 엑셀(COM)로 만든 정답과 칸마다 대조한다.
// 사용: node tools/verify.mjs <분석기.xlsb> <정답 폴더> [시작 끝] [--students=<석차순.xlsx>]
// 정답 폴더에는 tools/make_truth.py 가 만든 sNNN.json.gz, static.json.gz 가 있어야 한다.
// --students 를 주면 학생 파일 읽기·과목 맞추기 결과가 엑셀에 넣은 입력과 같은지도 본다.
// 학생 성적이 담긴 정답 파일은 저장소에 넣지 않는다.
import { readFile, readdir } from 'node:fs/promises';
import { gunzipSync } from 'node:zlib';
import path from 'node:path';
import { Analyzer } from '../js/analyzer.js';
import { XErr, x87 } from '../js/engine.js';
import { readStudents, toScores } from '../js/students.js';

if (process.env.X87 !== undefined) x87.mode = +process.env.X87;

const opts = Object.fromEntries(process.argv.slice(2).filter((s) => s.startsWith('--')).map((s) => s.slice(2).split('=')));
const [xlsbPath, truthDir, a0, b0] = process.argv.slice(2).filter((s) => !s.startsWith('--'));
if (!xlsbPath || !truthDir) {
  console.error('사용: node tools/verify.mjs <분석기.xlsb> <정답 폴더> [시작 끝] [--students=<석차순.xlsx>]');
  process.exit(2);
}
const loadGz = async (p) => JSON.parse(gunzipSync(await readFile(p)).toString('utf8'));

const t0 = performance.now();
const an = await Analyzer.fromBytes(new Uint8Array(await readFile(xlsbPath)));
console.log(`분석기 준비 ${(performance.now() - t0).toFixed(0)} ms, 모집단위 ${an.n}, 수식 모양 ${an.wb.patterns}, 경고 ${[...an.wb.warn].join(', ') || '없음'}`);

const colName = (c) => { let s = ''; c++; while (c) { const m = (c - 1) % 26; s = String.fromCharCode(65 + m) + s; c = Math.floor((c - 1) / 26); } return s; };

// 엑셀 값과 엔진 값 비교: 0 같음, 1 아주 작은 차이(상대 1e-12 이하), 2 다름
function cmp(truth, mine) {
  if (typeof truth === 'string' && truth.startsWith('#ERR:')) {
    return mine instanceof XErr && mine.s === truth.slice(5) ? 0 : 2;
  }
  if (mine instanceof XErr) return 2;
  if (truth === null) return mine === null || mine === '' || mine === 0 ? 0 : 2;
  if (typeof truth === 'number') {
    if (mine === null) return truth === 0 ? 0 : 2;
    if (typeof mine !== 'number') return 2;
    if (truth === mine) return 0;
    const d = Math.abs(truth - mine) / Math.max(Math.abs(truth), Math.abs(mine), 1e-300);
    return d <= 1e-12 ? 1 : 2;
  }
  if (typeof truth === 'string') return mine === truth || (truth === '' && mine === null) ? 0 : 2;
  if (typeof truth === 'boolean') return mine === truth ? 0 : 2;
  return 2;
}

const stats = { cells: 0, exact: 0, tiny: 0, bad: 0 };
const badBySheet = new Map();
const examples = [];
function check(sheet, r0, c0, grid, label) {
  const sh = an.wb.sheet(sheet);
  for (let i = 0; i < grid.length; i++) {
    for (let j = 0; j < grid[i].length; j++) {
      const r = r0 + i, c = c0 + j;
      if (sheet === '수능입력' && r < 2 && c >= 14) continue;     // 인증 칸은 보지 않는다
      const t = grid[i][j];
      const v = an.wb.cell(sh, r, c);
      const k = cmp(t, v);
      stats.cells++;
      if (k === 0) stats.exact++;
      else if (k === 1) {
        stats.tiny++;
        if (examples.length < 40) examples.push(`(작은 차이) ${label} ${sheet}!${colName(c)}${r + 1}: 엑셀=${t} 엔진=${v}`);
      } else {
        stats.bad++;
        badBySheet.set(sheet, (badBySheet.get(sheet) || 0) + 1);
        if (examples.length < 40) examples.push(`${label} ${sheet}!${colName(c)}${r + 1}: 엑셀=${JSON.stringify(t)} 엔진=${v instanceof XErr ? v.s : JSON.stringify(v)}`);
      }
    }
  }
}

// 정적 값 (학생 점수와 무관한 지원선, 배치점수)
const st = await loadGz(path.join(truthDir, 'static.json.gz'));
const keyBySheet = { r3: '전체기준분석결과', r4: '이과기준분석결과', r5: '문과기준분석결과' };

const files = (await readdir(truthDir)).filter((f) => /^s\d{3}\.json\.gz$/.test(f)).sort();
const a = a0 ? +a0 : 0, b = b0 ? +b0 : files.length;

let stuMap = null, stuBad = 0, stuChecked = 0;
if (opts.students) {
  const { students, sheets } = await readStudents(new Uint8Array(await readFile(opts.students)));
  stuMap = new Map(students.map((s) => [s.ban + '-' + s.num, s]));
  console.log(`학생 파일: ${students.length}명, 시트 ${sheets.join(', ')}`);
}

let tCompute = 0;
for (const f of files.slice(a, b)) {
  const t = await loadGz(path.join(truthDir, f));
  const scores = {};
  an.inputs.forEach((s) => {
    const i = s.row - 8;       // 정답 inputs 는 C9 부터 35칸
    const v = t.inputs[i];
    if (typeof v === 'number') scores[s.key] = v;
  });
  if (stuMap) {
    const st = stuMap.get(t.ban + '-' + t.num);
    const mine = st ? toScores(st, an.keys).scores : {};
    const ks = new Set([...Object.keys(mine), ...Object.keys(scores)]);
    stuChecked++;
    for (const k of ks) {
      if (mine[k] !== scores[k]) {
        stuBad++;
        if (examples.length < 40) examples.push(`[학생 입력 ${t.ban}반 ${t.num}번] ${k}: 엑셀 입력=${scores[k]} 앱=${mine[k]}`);
      }
    }
  }
  const t1 = performance.now();
  an.compute(scores);
  tCompute += performance.now() - t1;
  const label = `[${f} ${t.ban}반 ${t.num}번]`;
  check('수능입력', 2, 0, t.su.slice(2), label);
  check('내신입력', 0, 0, t.ns, label);
  check('환산총점계산', 0, 0, t.hw, label);
  check('분석값', 0, 0, t.av, label);
  for (const k of ['r3', 'r4', 'r5']) check(keyBySheet[k], 5, 3, t[k], label);
  if (f === files[a]) {
    check('분석값', 0, 30, st.av_ae, '[정적]');
    for (const k of ['r3', 'r4', 'r5']) check(keyBySheet[k], 5, 9, st[k + '_jo'], '[정적]');
  }
  if ((files.indexOf(f) + 1) % 20 === 0) console.log(`${f} 까지 ${stats.cells} 칸, 다름 ${stats.bad}`);
}
const nStu = files.slice(a, b).length;
console.log(`학생 ${nStu}명, 평균 계산 ${(tCompute / Math.max(1, nStu)).toFixed(0)} ms`);
console.log(`칸 ${stats.cells}: 같음 ${stats.exact}, 아주 작은 차이 ${stats.tiny}, 다름 ${stats.bad} (확장 정밀도 모드 ${x87.mode}, 보정 ${x87.fired}회)`);
console.log('시트별 다름', Object.fromEntries(badBySheet));
if (stuMap) console.log(`학생 입력 대조 ${stuChecked}명, 다른 과목 ${stuBad}`);
for (const e of examples) console.log(e);
process.exit(stats.bad || stuBad ? 1 : 0);

// 계산 작업자: 분석기 파일을 읽고 학생 점수로 계산한다. 화면이 멈추지 않도록 따로 돈다.
// 이 작업자는 네트워크를 쓰지 않는다.
import { Analyzer, BASES } from './analyzer.js';

let an = null;

const send = (msg, transfer) => self.postMessage(msg, transfer || []);

self.onmessage = async (ev) => {
  const m = ev.data;
  try {
    if (m.type === 'load') {
      an = null;
      const t0 = performance.now();
      const a = await Analyzer.fromBytes(new Uint8Array(m.bytes), (p) => send({ type: 'progress', ...p }));
      send({ type: 'progress', step: 'warm' });
      a.compute({});
      an = a;
      const sts = a.value('수능입력', 0, 15);
      send({
        type: 'ready',
        id: m.id,
        ms: Math.round(performance.now() - t0),
        meta: {
          title: a.title,
          status: typeof sts === 'string' ? sts.replace(/[☜☞]/g, '').trim() : '',
          subjects: a.subjects.map(({ row, name, key, area, formula, kind }) => ({ row, name, key, area, formula, kind })),
          units: a.units,
          lines: a.lines,
          bases: BASES.map((b, i) => ({ ...b, pctName: a.cols[i].pctName })),
          warnings: [...a.wb.warn],
          naesin: a.ns ? a.ns.slots : [],
        },
      });
    } else if (m.type === 'compute') {
      if (!an) throw new Error('분석기 파일을 먼저 불러오세요.');
      const t0 = performance.now();
      const res = an.compute(m.scores, m.naesin);
      const derived = res.derived.map((d) => ({
        key: d.key,
        pct: typeof d.pct === 'number' ? d.pct : null,
        grade: typeof d.grade === 'number' ? d.grade : null,
        cum: typeof d.cum === 'number' ? d.cum : null,
        score: typeof d.score === 'number' ? d.score : null,
        top: typeof d.top === 'number' ? d.top : null,
      }));
      const transfer = [];
      for (const b of res.bases) transfer.push(b.verdict.buffer, b.score.buffer);
      send({ type: 'result', id: m.id, ms: Math.round(performance.now() - t0), derived, verdictNames: res.verdictNames, bases: res.bases, naesin: res.naesin }, transfer);
    } else if (m.type === 'batch') {
      if (!an) throw new Error('분석기 파일을 먼저 불러오세요.');
      const out = [];
      for (let i = 0; i < m.students.length; i++) {
        out.push(an.computeSome(m.students[i].scores, m.units, m.students[i].naesin));
        if (i % 5 === 4) send({ type: 'batchProgress', id: m.id, done: i + 1, total: m.students.length });
      }
      send({ type: 'batchResult', id: m.id, rows: out });
    }
  } catch (e) {
    send({ type: 'error', id: m.id, message: e && e.message ? e.message : String(e) });
  }
};

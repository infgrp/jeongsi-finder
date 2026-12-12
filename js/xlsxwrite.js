// 아주 작은 xlsx 쓰기: 학생 성적 양식 파일을 만든다(압축 없이 묶는 ZIP).
// 이 기기 안에서 만들어 바로 내려받게 할 뿐, 어디로도 보내지 않는다.

const enc = new TextEncoder();

let CRC = null;
function crc32(u8) {
  if (!CRC) {
    CRC = new Uint32Array(256);
    for (let n = 0; n < 256; n++) {
      let c = n;
      for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
      CRC[n] = c >>> 0;
    }
  }
  let c = 0xffffffff;
  for (let i = 0; i < u8.length; i++) c = CRC[(c ^ u8[i]) & 0xff] ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
}

function zipStore(files) {
  const parts = [];
  const central = [];
  let off = 0;
  for (const [name, text] of files) {
    const nb = enc.encode(name);
    const data = typeof text === 'string' ? enc.encode(text) : text;
    const crc = crc32(data);
    const lh = new DataView(new ArrayBuffer(30));
    lh.setUint32(0, 0x04034b50, true); lh.setUint16(4, 20, true); lh.setUint16(6, 0x0800, true);
    lh.setUint16(8, 0, true); lh.setUint32(14, crc, true);
    lh.setUint32(18, data.length, true); lh.setUint32(22, data.length, true); lh.setUint16(26, nb.length, true);
    parts.push(new Uint8Array(lh.buffer), nb, data);
    const ch = new DataView(new ArrayBuffer(46));
    ch.setUint32(0, 0x02014b50, true); ch.setUint16(4, 20, true); ch.setUint16(6, 20, true); ch.setUint16(8, 0x0800, true);
    ch.setUint32(16, crc, true); ch.setUint32(20, data.length, true); ch.setUint32(24, data.length, true);
    ch.setUint16(28, nb.length, true); ch.setUint32(42, off, true);
    central.push(new Uint8Array(ch.buffer), nb);
    off += 30 + nb.length + data.length;
  }
  const cdSize = central.reduce((s, p) => s + p.length, 0);
  const end = new DataView(new ArrayBuffer(22));
  end.setUint32(0, 0x06054b50, true); end.setUint16(8, files.length, true); end.setUint16(10, files.length, true);
  end.setUint32(12, cdSize, true); end.setUint32(16, off, true);
  const all = [...parts, ...central, new Uint8Array(end.buffer)];
  const out = new Uint8Array(all.reduce((s, p) => s + p.length, 0));
  let p = 0;
  for (const a of all) { out.set(a, p); p += a.length; }
  return out;
}

const xesc = (s) => String(s).replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));
const colName = (c) => { let s = ''; c++; while (c) { const m = (c - 1) % 26; s = String.fromCharCode(65 + m) + s; c = Math.floor((c - 1) / 26); } return s; };

// sheet: { name, rows: [[값...]], merges: ['A1:A2'], widths: [열 너비], headRows: 머리글 줄 수 }
function sheetXml({ rows, merges = [], widths = [], headRows = 0 }) {
  let x = '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>\n<worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main">';
  if (headRows) x += `<sheetViews><sheetView workbookViewId="0"><pane ySplit="${headRows}" topLeftCell="A${headRows + 1}" activePane="bottomLeft" state="frozen"/></sheetView></sheetViews>`;
  if (widths.length) x += '<cols>' + widths.map((w, i) => `<col min="${i + 1}" max="${i + 1}" width="${w}" customWidth="1"/>`).join('') + '</cols>';
  x += '<sheetData>';
  rows.forEach((row, r) => {
    x += `<row r="${r + 1}">`;
    row.forEach((v, c) => {
      if (v === null || v === undefined || v === '') return;
      const ref = colName(c) + (r + 1);
      const st = r < headRows ? ' s="1"' : '';
      if (typeof v === 'number') x += `<c r="${ref}"${st}><v>${v}</v></c>`;
      else x += `<c r="${ref}" t="inlineStr"${st}><is><t xml:space="preserve">${xesc(v)}</t></is></c>`;
    });
    x += '</row>';
  });
  x += '</sheetData>';
  if (merges.length) x += `<mergeCells count="${merges.length}">` + merges.map((m) => `<mergeCell ref="${m}"/>`).join('') + '</mergeCells>';
  return x + '</worksheet>';
}

export function makeXlsx(sheets) {
  const files = [];
  files.push(['[Content_Types].xml', '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>\n<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/><Override PartName="/xl/workbook.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet.main+xml"/><Override PartName="/xl/styles.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.styles+xml"/>'
    + sheets.map((_, i) => `<Override PartName="/xl/worksheets/sheet${i + 1}.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.worksheet+xml"/>`).join('') + '</Types>']);
  files.push(['_rels/.rels', '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>\n<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="xl/workbook.xml"/></Relationships>']);
  files.push(['xl/workbook.xml', '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>\n<workbook xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"><sheets>'
    + sheets.map((s, i) => `<sheet name="${xesc(s.name)}" sheetId="${i + 1}" r:id="rId${i + 1}"/>`).join('') + '</sheets></workbook>']);
  files.push(['xl/_rels/workbook.xml.rels', '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>\n<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">'
    + sheets.map((_, i) => `<Relationship Id="rId${i + 1}" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/worksheet" Target="worksheets/sheet${i + 1}.xml"/>`).join('')
    + `<Relationship Id="rId${sheets.length + 1}" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/styles" Target="styles.xml"/></Relationships>`]);
  files.push(['xl/styles.xml', '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>\n<styleSheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main"><fonts count="2"><font><sz val="11"/><name val="맑은 고딕"/></font><font><b/><sz val="11"/><name val="맑은 고딕"/></font></fonts><fills count="3"><fill><patternFill patternType="none"/></fill><fill><patternFill patternType="gray125"/></fill><fill><patternFill patternType="solid"><fgColor rgb="FFE0F2FE"/><bgColor indexed="64"/></patternFill></fill></fills><borders count="1"><border><left/><right/><top/><bottom/><diagonal/></border></borders><cellStyleXfs count="1"><xf numFmtId="0" fontId="0" fillId="0" borderId="0"/></cellStyleXfs><cellXfs count="2"><xf numFmtId="0" fontId="0" fillId="0" borderId="0" xfId="0"/><xf numFmtId="0" fontId="1" fillId="2" borderId="0" xfId="0" applyFont="1" applyFill="1" applyAlignment="1"><alignment horizontal="center" vertical="center"/></xf></cellXfs></styleSheet>']);
  sheets.forEach((s, i) => files.push([`xl/worksheets/sheet${i + 1}.xml`, sheetXml(s)]));
  return zipStore(files);
}

// 이 앱이 읽는 학생 성적 양식 (머리글 두 줄)
export function studentTemplate(sample = []) {
  const top = ['반', '번호', '이름', '국어', '', '', '', '수학', '', '', '', '영어', '한국사', '탐구영역1', '', '', '', '탐구영역2', '', '', '', '제2외국어', ''];
  const sub = ['', '', '', '과목', '표준점수', '백분위', '등급', '과목', '표준점수', '백분위', '등급', '등급', '등급', '과목', '표준점수', '백분위', '등급', '과목', '표준점수', '백분위', '등급', '과목', '등급'];
  const merges = ['A1:A2', 'B1:B2', 'C1:C2', 'D1:G1', 'H1:K1', 'L1:L2', 'M1:M2', 'N1:Q1', 'R1:U1', 'V1:W1'];
  // 영어·한국사는 아래 칸이 '등급' 이어야 하므로 합치지 않고 둘째 줄에 둔다
  const m2 = merges.filter((m) => m !== 'L1:L2' && m !== 'M1:M2');
  const widths = [6, 6, 10, 12, 9, 8, 6, 12, 9, 8, 6, 7, 8, 14, 9, 8, 6, 14, 9, 8, 6, 12, 6];
  const guide = [
    ['학생 수능 성적 양식 — 쓰는 법'],
    [''],
    ['1. 첫 시트(성적)의 셋째 줄부터 학생마다 한 줄씩 넣습니다. 머리글 두 줄은 지우거나 바꾸지 마세요.'],
    ['2. 반·번호는 숫자로 넣습니다. 이름과 전체석차 열은 있어도 되고 없어도 됩니다.'],
    ['3. 국어·수학·탐구는 과목 이름과 표준점수를 넣습니다. 백분위·등급은 확인용입니다(계산은 분석기 표로 다시 함).'],
    ['4. 영어·한국사·제2외국어는 등급을 넣습니다. 제2외국어를 보지 않았으면 비워 둡니다.'],
    ['5. 과목 이름 예: 화법과작문, 언어와매체, 미적분, 기하, 확률과통계, 물리학1, 화학1, 생명과학1, 지구과학1,'],
    ['   생활과윤리, 윤리와사상, 한국지리, 세계지리, 동아시아사, 세계사, 경제, 정치와법, 사회문화, 일본어1 …'],
    ['   줄임말(화작, 언매, 확통, 생윤, 사문, 물1 등)도 알아봅니다.'],
    ['6. 이 파일에는 학생 개인정보가 들어갑니다. 학교 컴퓨터에만 보관하고 밖으로 보내지 마세요.'],
  ];
  return makeXlsx([
    { name: '성적', rows: [top, sub, ...sample], merges: m2, widths, headRows: 2 },
    { name: '쓰는 법', rows: guide, widths: [110] },
  ]);
}

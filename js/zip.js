// 최소 ZIP 읽기 (xlsx·xlsb 용)
// 중앙 디렉터리를 읽고, 필요한 항목만 브라우저 내장 DecompressionStream('deflate-raw')으로 푼다.
// 파일은 이 기기 안에서만 다루며 어디로도 보내지 않는다.

const utf8 = new TextDecoder('utf-8');

export async function openZip(input) {
  const u8 = input instanceof Uint8Array ? input : new Uint8Array(input);
  const dv = new DataView(u8.buffer, u8.byteOffset, u8.byteLength);
  const n = u8.length;
  let eocd = -1;
  for (let i = n - 22; i >= Math.max(0, n - 65557); i--) {
    if (dv.getUint32(i, true) === 0x06054b50) { eocd = i; break; }
  }
  if (eocd < 0) throw new Error('엑셀(ZIP) 형식의 파일이 아닙니다.');
  let count = dv.getUint16(eocd + 10, true);
  let cdOff = dv.getUint32(eocd + 16, true);
  if (count === 0xffff || cdOff === 0xffffffff) {
    // ZIP64 끝 레코드
    const loc = eocd - 20;
    if (loc >= 0 && dv.getUint32(loc, true) === 0x07064b50) {
      const z64 = Number(dv.getBigUint64(loc + 8, true));
      if (dv.getUint32(z64, true) === 0x06064b50) {
        count = Number(dv.getBigUint64(z64 + 32, true));
        cdOff = Number(dv.getBigUint64(z64 + 48, true));
      }
    }
  }
  const entries = new Map();
  let p = cdOff;
  for (let i = 0; i < count; i++) {
    if (p + 46 > n || dv.getUint32(p, true) !== 0x02014b50) throw new Error('ZIP 목록이 손상되었습니다.');
    const method = dv.getUint16(p + 10, true);
    let csize = dv.getUint32(p + 20, true);
    let usize = dv.getUint32(p + 24, true);
    const nlen = dv.getUint16(p + 28, true);
    const xlen = dv.getUint16(p + 30, true);
    const clen = dv.getUint16(p + 32, true);
    let lho = dv.getUint32(p + 42, true);
    const name = utf8.decode(u8.subarray(p + 46, p + 46 + nlen));
    if (csize === 0xffffffff || usize === 0xffffffff || lho === 0xffffffff) {
      let q = p + 46 + nlen;
      const end = q + xlen;
      while (q + 4 <= end) {
        const id = dv.getUint16(q, true), sz = dv.getUint16(q + 2, true);
        if (id === 1) {
          let r = q + 4;
          if (usize === 0xffffffff) { usize = Number(dv.getBigUint64(r, true)); r += 8; }
          if (csize === 0xffffffff) { csize = Number(dv.getBigUint64(r, true)); r += 8; }
          if (lho === 0xffffffff) { lho = Number(dv.getBigUint64(r, true)); }
        }
        q += 4 + sz;
      }
    }
    entries.set(name.replace(/\\/g, '/'), { method, csize, usize, lho });
    p += 46 + nlen + xlen + clen;
  }

  const find = (name) => {
    if (entries.has(name)) return entries.get(name);
    const low = name.toLowerCase();
    for (const [k, v] of entries) if (k.toLowerCase() === low) return v;
    return null;
  };

  return {
    names: () => [...entries.keys()],
    has: (name) => find(name) !== null,
    async read(name) {
      const e = find(name);
      if (!e) return null;
      const lh = e.lho;
      if (dv.getUint32(lh, true) !== 0x04034b50) throw new Error('ZIP 항목이 손상되었습니다: ' + name);
      const start = lh + 30 + dv.getUint16(lh + 26, true) + dv.getUint16(lh + 28, true);
      const data = u8.subarray(start, start + e.csize);
      if (e.method === 0) return data;
      if (e.method !== 8) throw new Error('지원하지 않는 압축 방식입니다: ' + name);
      const stream = new Blob([data]).stream().pipeThrough(new DecompressionStream('deflate-raw'));
      return new Uint8Array(await new Response(stream).arrayBuffer());
    },
  };
}

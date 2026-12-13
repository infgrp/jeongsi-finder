// 상담방 동기화: 여러 기기의 지원 계획·내신·메모와 두 파일을 저장 서버에 맞춘다.
// 서버에는 암호문만 간다. 암호화·복호화는 모두 이 기기에서 하고, 상담방 암호와 암호 열쇠는 보내지 않는다.
//   · 암호 → PBKDF2 → (암호 열쇠 AES-GCM, 이름 가림 열쇠 HMAC, 접속 증표)
//   · 서버가 받는 것: 접속 증표, 뜻을 알 수 없는 기록 이름(HMAC), 암호문

const te = new TextEncoder();
const td = new TextDecoder();
const ITER = 600000;

const hex = (buf) => [...new Uint8Array(buf)].map((b) => b.toString(16).padStart(2, '0')).join('');
function b64(u8) {
  let s = '';
  for (let i = 0; i < u8.length; i += 0x8000) s += String.fromCharCode.apply(null, u8.subarray(i, i + 0x8000));
  return btoa(s);
}
function unb64(s) {
  const bin = atob(s);
  const u8 = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) u8[i] = bin.charCodeAt(i);
  return u8;
}

export const roomIdOk = (s) => /^[a-z0-9][a-z0-9-]{2,39}$/.test(s);

// 상담방 이름과 암호로 열쇠 셋을 만든다. 열쇠는 꺼낼 수 없게(non-extractable) 만들어 이 기기 저장소에 둔다.
export async function deriveKeys(room, pass) {
  const base = await crypto.subtle.importKey('raw', te.encode(pass.normalize('NFKC')), 'PBKDF2', false, ['deriveBits']);
  const bits = new Uint8Array(await crypto.subtle.deriveBits({ name: 'PBKDF2', hash: 'SHA-256', salt: te.encode('jeongsi-finder|' + room), iterations: ITER }, base, 768));
  const enc = await crypto.subtle.importKey('raw', bits.slice(0, 32), 'AES-GCM', false, ['encrypt', 'decrypt']);
  const idKey = await crypto.subtle.importKey('raw', bits.slice(32, 64), { name: 'HMAC', hash: 'SHA-256' }, false, ['sign']);
  return { enc, idKey, token: hex(bits.slice(64, 96)) };
}

export async function sealBytes(enc, bytes) {
  const iv = crypto.getRandomValues(new Uint8Array(12));
  const ct = new Uint8Array(await crypto.subtle.encrypt({ name: 'AES-GCM', iv }, enc, bytes));
  const out = new Uint8Array(12 + ct.length);
  out.set(iv); out.set(ct, 12);
  return out;
}
export async function openBytes(enc, bytes) {
  const u8 = bytes instanceof Uint8Array ? bytes : new Uint8Array(bytes);
  return new Uint8Array(await crypto.subtle.decrypt({ name: 'AES-GCM', iv: u8.subarray(0, 12) }, enc, u8.subarray(12)));
}
export const sealJson = async (enc, obj) => b64(await sealBytes(enc, te.encode(JSON.stringify(obj))));
export const openJson = async (enc, s) => JSON.parse(td.decode(await openBytes(enc, unb64(s))));
export const sha256hex = async (bytes) => hex(await crypto.subtle.digest('SHA-256', bytes));

// 서버에 보이는 기록 이름: 학생 이름이 드러나지 않게 HMAC 으로 가린다
export async function hiddenName(idKey, text) {
  const mac = new Uint8Array(await crypto.subtle.sign('HMAC', idKey, te.encode(text)));
  return b64(mac.subarray(0, 24)).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

// ------------------------------------------------------------------ 계획 합치기
// 계획 기록: { key, ban, num, name, items: [{ uk, …, status, memo, t, by }], gone: { uk: 뺀 시각 }, nsn: { 칸: 값 }, nst: { 칸: 고친 시각 }, updated }
// 모집단위 하나하나를 따로 본다: 나중에 고친 쪽이 이긴다. 뺀 것은 '뺀 시각'으로 기억해서 다른 기기에서도 빠진다.
const KEEP_GONE = 90 * 86400000;

export function mergePlan(a, b, now = Date.now()) {
  if (!a) return b;
  if (!b) return a;
  const tOf = (it) => Number(it.t) || 0;
  const pickItem = (x, y) => {
    if (!x) return y;
    if (!y) return x;
    if (tOf(x) !== tOf(y)) return tOf(x) > tOf(y) ? x : y;
    return JSON.stringify(x) >= JSON.stringify(y) ? x : y;          // 시각이 같으면 어느 기기에서 합쳐도 같은 쪽을 고른다
  };
  const gone = {};
  for (const src of [a.gone || {}, b.gone || {}]) for (const [uk, t] of Object.entries(src)) gone[uk] = Math.max(gone[uk] || 0, Number(t) || 0);
  const byUk = new Map();
  for (const it of [...(a.items || []), ...(b.items || [])]) byUk.set(it.uk, pickItem(byUk.get(it.uk), it));
  const items = [];
  for (const it of byUk.values()) {
    if (gone[it.uk] !== undefined && gone[it.uk] >= tOf(it)) continue;      // 뺀 것이 더 나중이면 빠진다
    delete gone[it.uk];                                                     // 뺀 뒤에 다시 담았다
    items.push({ ...it });
  }
  for (const [uk, t] of Object.entries(gone)) if (now - t > KEEP_GONE) delete gone[uk];
  // 가·나·다군마다 '지원'은 하나: 가장 나중에 정한 것만 남긴다
  for (const g of ['가', '나', '다']) {
    const ap = items.filter((x) => x.gun === g && x.status === 'apply').sort((x, y) => tOf(y) - tOf(x) || (x.uk < y.uk ? -1 : 1));
    for (const x of ap.slice(1)) x.status = 'cand';
  }
  items.sort((x, y) => (Number(x.at) || 0) - (Number(y.at) || 0) || (x.uk < y.uk ? -1 : 1));
  const nsn = {}, nst = {};
  const rows = new Set([...Object.keys(a.nsn || {}), ...Object.keys(b.nsn || {}), ...Object.keys(a.nst || {}), ...Object.keys(b.nst || {})]);
  for (const r of rows) {
    const ta = Number((a.nst || {})[r]) || 0, tb = Number((b.nst || {})[r]) || 0;
    const va = (a.nsn || {})[r], vb = (b.nsn || {})[r];
    let src;
    if (ta !== tb) src = ta > tb ? [va, ta] : [vb, tb];
    else src = va !== undefined ? [va, ta] : [vb, tb];
    if (typeof src[0] === 'number' && Number.isFinite(src[0])) nsn[r] = src[0];
    if (src[1]) nst[r] = src[1];
  }
  return { key: a.key, ban: a.ban ?? b.ban ?? null, num: a.num ?? b.num ?? null, name: a.name || b.name || '', nsn, nst, items, gone, updated: Math.max(Number(a.updated) || 0, Number(b.updated) || 0) };
}

// 두 계획이 (합칠 때 보는 내용으로) 같은가
export function samePlan(a, b) {
  const norm = (r) => JSON.stringify([
    [...(r.items || [])].map((x) => [x.uk, x.status, x.memo || '', Number(x.t) || 0]).sort((p, q) => (p[0] < q[0] ? -1 : 1)),
    Object.entries(r.gone || {}).sort(), Object.entries(r.nsn || {}).sort(), Object.entries(r.nst || {}).sort(),
  ]);
  return norm(a) === norm(b);
}

// ------------------------------------------------------------------ 서버와 주고받기
export class SyncError extends Error {
  constructor(message, status) { super(message); this.status = status; }
}

export class SyncClient {
  // st: { url, room, name, enc, idKey, token, since, vers: { 'kind/이름': 판 } }
  constructor(st) { this.st = st; this.st.vers = this.st.vers || {}; this.st.since = this.st.since || 0; }

  async req(method, path, { body, raw, json = true } = {}) {
    let res;
    try {
      res = await fetch(this.st.url + path, {
        method, cache: 'no-store', credentials: 'omit', referrerPolicy: 'no-referrer',
        headers: { Authorization: 'Bearer ' + this.st.token, ...(body && !raw ? { 'Content-Type': 'application/json' } : {}) },
        body: body === undefined ? undefined : raw ? body : JSON.stringify(body),
      });
    } catch { throw new SyncError('서버에 연결하지 못했습니다.', 0); }
    if (res.status === 409 && json) return { status: 409, ...(await res.json()) };
    if (!res.ok) {
      let msg = `서버 오류 (${res.status})`;
      try { msg = (await res.json()).error || msg; } catch { /* 무시 */ }
      throw new SyncError(msg, res.status);
    }
    return json ? res.json() : new Uint8Array(await res.arrayBuffer());
  }

  static async create(url, room, token, admin) {
    let res;
    try { res = await fetch(url + '/rooms', { method: 'POST', cache: 'no-store', credentials: 'omit', referrerPolicy: 'no-referrer', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ id: room, auth: token, admin }) }); }
    catch { throw new SyncError('서버에 연결하지 못했습니다.', 0); }
    if (!res.ok) { let msg = `서버 오류 (${res.status})`; try { msg = (await res.json()).error || msg; } catch { /* 무시 */ } throw new SyncError(msg, res.status); }
  }

  // since 뒤에 바뀐 기록을 모두 받아 푼다 → [{ kind, name, ver, value }]
  async pull() {
    const out = [];
    for (let guard = 0; guard < 200; guard++) {
      const r = await this.req('GET', `/r/${this.st.room}/changes?since=${this.st.since}`);
      for (const rec of r.records) {
        let value = null;
        try { value = await openJson(this.st.enc, rec.data); } catch { /* 다른 암호로 쓴 기록: 건너뜀 */ }
        this.st.vers[`${rec.kind}/${rec.key}`] = rec.ver;
        if (value) out.push({ kind: rec.kind, name: rec.key, ver: rec.ver, value });
      }
      this.st.since = Math.max(this.st.since, r.seq);
      if (!r.more) break;
    }
    return out;
  }

  // 기록 하나 올리기. 서버 것이 더 새로우면 merge(내 것, 서버 것) 으로 합쳐 다시 올린다. 돌려주는 값: 서버에 남은 내용
  async push(kind, name, value, merge) {
    const k = `${kind}/${name}`;
    for (let n = 0; n < 5; n++) {
      const r = await this.req('PUT', `/r/${this.st.room}/rec/${kind}/${name}`, { body: { data: await sealJson(this.st.enc, value), base: this.st.vers[k] || 0 } });
      if (r.status !== 409) { this.st.vers[k] = r.ver; return value; }
      this.st.vers[k] = r.ver;
      let theirs = null;
      try { theirs = r.data ? await openJson(this.st.enc, r.data) : null; } catch { /* 풀 수 없으면 내 것으로 덮는다 */ }
      value = merge ? merge(value, theirs) : value;
    }
    throw new SyncError('다른 기기와 계속 겹쳐서 올리지 못했습니다. 잠시 뒤에 다시 됩니다.', 409);
  }

  async putFile(bytes) { return (await this.req('PUT', `/r/${this.st.room}/file`, { body: await sealBytes(this.st.enc, bytes), raw: true })).id; }
  async getFile(id) { return openBytes(this.st.enc, await this.req('GET', `/r/${this.st.room}/file/${id}`, { json: false })); }
  async delFile(id) { try { await this.req('DELETE', `/r/${this.st.room}/file/${id}`); } catch { /* 무시 */ } }
}

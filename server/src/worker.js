// 정시 지원 가능 대학 찾기 — 상담방 저장 서버 (Cloudflare Workers + D1 + KV)
//
// 이 서버는 암호문만 보관한다. 암호화와 복호화는 모두 앱(브라우저)에서 하고,
// 상담방 암호와 암호 열쇠는 서버로 오지 않는다. 서버가 아는 것은
//   · 상담방 이름, 접속 증표의 해시 (암호에서 만든 값의 SHA-256)
//   · 기록마다: 종류, 뜻을 알 수 없는 열쇠(HMAC), 판 번호, 고친 시각, 암호문
//   · 파일 암호문 (분석기·성적 파일)
//
// 주소
//   POST /rooms                         상담방 만들기 (관리 암호 필요)
//   GET  /r/:room/changes?since=N       N 판 뒤에 바뀐 기록
//   PUT  /r/:room/rec/:kind/:key        기록 저장 (base 판이 서버와 같을 때만. 다르면 409 와 서버 것을 돌려줌)
//   PUT  /r/:room/file                  파일 암호문 올리기 → { id }
//   GET  /r/:room/file/:id              파일 암호문 내려받기
//   DELETE /r/:room/file/:id            파일 암호문 지우기

const MAX_REC = 300_000;            // 기록 하나의 암호문(base64) 최대 글자 수
const MAX_FILE = 24 * 1024 * 1024;  // 파일 하나 최대 크기 (KV 값 한도 25MB)
const MAX_RECORDS = 20_000;         // 상담방 하나의 기록 수 한도
const MAX_FILES = 12;               // 상담방 하나에 남겨 두는 파일 수 한도
const PAGE = 400;

const hex = (buf) => [...new Uint8Array(buf)].map((b) => b.toString(16).padStart(2, '0')).join('');
const sha256 = async (s) => hex(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(s)));
const okId = (s) => typeof s === 'string' && /^[a-z0-9][a-z0-9-]{2,39}$/.test(s);
const okKey = (s) => typeof s === 'string' && /^[A-Za-z0-9_-]{1,80}$/.test(s);
const okToken = (s) => typeof s === 'string' && /^[0-9a-f]{64}$/.test(s);

// 글자 수가 같을 때만 끝까지 비교한다 (걸린 시간으로 값을 짐작하지 못하게)
function same(a, b) {
  if (typeof a !== 'string' || typeof b !== 'string' || a.length !== b.length) return false;
  let d = 0;
  for (let i = 0; i < a.length; i++) d |= a.charCodeAt(i) ^ b.charCodeAt(i);
  return d === 0;
}

function cors(req, env) {
  const origin = req.headers.get('Origin') || '';
  const allow = String(env.ALLOW_ORIGINS || '').split(',').map((s) => s.trim()).filter(Boolean);
  const h = { 'Vary': 'Origin', 'Cache-Control': 'no-store', 'X-Content-Type-Options': 'nosniff' };
  if (allow.includes(origin)) {
    h['Access-Control-Allow-Origin'] = origin;
    h['Access-Control-Allow-Methods'] = 'GET, PUT, POST, DELETE, OPTIONS';
    h['Access-Control-Allow-Headers'] = 'Authorization, Content-Type';
    h['Access-Control-Max-Age'] = '86400';
  }
  return h;
}

const json = (data, status, headers) => new Response(JSON.stringify(data), { status, headers: { ...headers, 'Content-Type': 'application/json; charset=utf-8' } });

async function room(env, id, req) {
  if (!okId(id)) return null;
  const m = /^Bearer ([0-9a-f]{64})$/.exec(req.headers.get('Authorization') || '');
  if (!m) return null;
  const row = await env.DB.prepare('SELECT id, auth_hash, seq FROM rooms WHERE id = ?').bind(id).first();
  if (!row) return null;
  return same(await sha256(m[1]), row.auth_hash) ? row : null;
}

export default {
  async fetch(req, env) {
    const H = cors(req, env);
    if (req.method === 'OPTIONS') return new Response(null, { status: 204, headers: H });
    try {
      const url = new URL(req.url);
      const p = url.pathname.split('/').filter(Boolean);

      if (p.length === 0) return json({ app: 'jeongsi-finder-sync', ok: true }, 200, H);

      // ---- 상담방 만들기
      if (p[0] === 'rooms' && p.length === 1 && req.method === 'POST') {
        const b = await req.json().catch(() => null);
        if (!b || !okId(b.id) || !okToken(b.auth)) return json({ error: '상담방 이름은 영문 소문자·숫자·- 로 3~40자여야 합니다.' }, 400, H);
        if (!env.ADMIN_KEY || !same(await sha256(String(b.admin || '')), await sha256(env.ADMIN_KEY))) return json({ error: '관리 암호가 맞지 않습니다.' }, 403, H);
        const r = await env.DB.prepare('INSERT OR IGNORE INTO rooms (id, auth_hash, seq, created) VALUES (?, ?, 0, ?)').bind(b.id, await sha256(b.auth), Date.now()).run();
        if (!r.meta.changes) return json({ error: '이미 있는 상담방 이름입니다.' }, 409, H);
        return json({ ok: true }, 201, H);
      }

      if (p[0] !== 'r' || p.length < 3) return json({ error: '없는 주소입니다.' }, 404, H);
      const rm = await room(env, p[1], req);
      if (!rm) return json({ error: '상담방 이름이나 암호가 맞지 않습니다.' }, 401, H);

      // ---- 바뀐 기록 받기
      if (p[2] === 'changes' && p.length === 3 && req.method === 'GET') {
        const since = Math.max(0, parseInt(url.searchParams.get('since') || '0', 10) || 0);
        const rs = await env.DB.prepare('SELECT kind, key, ver, updated, data FROM records WHERE room = ? AND ver > ? ORDER BY ver LIMIT ?').bind(rm.id, since, PAGE + 1).all();
        const rows = rs.results || [];
        const more = rows.length > PAGE;
        const records = more ? rows.slice(0, PAGE) : rows;
        return json({ seq: more ? records[records.length - 1].ver : rm.seq, more, records }, 200, H);
      }

      // ---- 기록 저장 (판 번호가 맞을 때만)
      if (p[2] === 'rec' && p.length === 5 && req.method === 'PUT') {
        const [kind, key] = [p[3], p[4]];
        if (!/^(plan|file|info)$/.test(kind) || !okKey(key)) return json({ error: '잘못된 기록 이름입니다.' }, 400, H);
        const b = await req.json().catch(() => null);
        if (!b || typeof b.data !== 'string' || b.data.length > MAX_REC || !/^[A-Za-z0-9+/=]*$/.test(b.data)) return json({ error: '기록이 너무 크거나 형식이 다릅니다.' }, 413, H);
        const base = Math.max(0, parseInt(b.base, 10) || 0);
        if (base === 0) {
          const c = await env.DB.prepare('SELECT COUNT(*) AS n FROM records WHERE room = ?').bind(rm.id).first();
          if (c.n >= MAX_RECORDS) return json({ error: '상담방의 기록이 너무 많습니다.' }, 507, H);
        }
        const s = await env.DB.prepare('UPDATE rooms SET seq = seq + 1 WHERE id = ? RETURNING seq').bind(rm.id).first();
        const now = Date.now();
        // base = 0 이면 새 기록일 때만, 아니면 서버 판이 base 와 같을 때만 바꾼다
        const r = await env.DB.prepare(
          `INSERT INTO records (room, kind, key, ver, updated, data) VALUES (?1, ?2, ?3, ?4, ?5, ?6)
           ON CONFLICT (room, kind, key) DO UPDATE SET ver = excluded.ver, updated = excluded.updated, data = excluded.data
           WHERE records.ver = ?7`).bind(rm.id, kind, key, s.seq, now, b.data, base).run();
        if (!r.meta.changes) {
          const cur = await env.DB.prepare('SELECT ver, data FROM records WHERE room = ? AND kind = ? AND key = ?').bind(rm.id, kind, key).first();
          return json({ conflict: true, ver: cur ? cur.ver : 0, data: cur ? cur.data : null }, 409, H);
        }
        return json({ ver: s.seq }, 200, H);
      }

      // ---- 파일 암호문
      if (p[2] === 'file') {
        if (p.length === 3 && req.method === 'PUT') {
          const len = parseInt(req.headers.get('Content-Length') || '0', 10);
          if (!len || len > MAX_FILE) return json({ error: '파일이 너무 큽니다 (최대 24MB).' }, 413, H);
          const list = await env.FILES.list({ prefix: rm.id + '/' });
          if (list.keys.length >= MAX_FILES) return json({ error: '상담방에 남은 파일이 너무 많습니다. 예전 파일을 지워 주세요.' }, 507, H);
          const id = hex(crypto.getRandomValues(new Uint8Array(16)));
          await env.FILES.put(`${rm.id}/${id}`, req.body);
          return json({ id }, 201, H);
        }
        if (p.length === 4 && /^[0-9a-f]{32}$/.test(p[3])) {
          const k = `${rm.id}/${p[3]}`;
          if (req.method === 'GET') {
            const v = await env.FILES.get(k, 'stream');
            if (!v) return json({ error: '파일이 없습니다.' }, 404, H);
            return new Response(v, { status: 200, headers: { ...H, 'Content-Type': 'application/octet-stream' } });
          }
          if (req.method === 'DELETE') { await env.FILES.delete(k); return json({ ok: true }, 200, H); }
        }
      }
      return json({ error: '없는 주소입니다.' }, 404, H);
    } catch (e) {
      return json({ error: '서버 오류: ' + (e && e.message ? e.message : String(e)) }, 500, H);
    }
  },
};

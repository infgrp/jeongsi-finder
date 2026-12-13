-- 상담방 저장 서버의 표 (Cloudflare D1). 모든 내용은 앱에서 암호화한 암호문이다.
CREATE TABLE IF NOT EXISTS rooms (
  id TEXT PRIMARY KEY,          -- 상담방 이름
  auth_hash TEXT NOT NULL,      -- 접속 증표(암호에서 만든 값)의 SHA-256
  seq INTEGER NOT NULL DEFAULT 0,  -- 이 방에서 마지막으로 매긴 판 번호
  created INTEGER NOT NULL
);
CREATE TABLE IF NOT EXISTS records (
  room TEXT NOT NULL,
  kind TEXT NOT NULL,           -- plan(학생별 계획) | file(파일 안내) | info
  key TEXT NOT NULL,            -- 뜻을 알 수 없는 열쇠 (학생 이름이 드러나지 않게 HMAC 으로 만든 값)
  ver INTEGER NOT NULL,         -- 판 번호 (방마다 1씩 늘어남)
  updated INTEGER NOT NULL,
  data TEXT NOT NULL,           -- 암호문 (base64)
  PRIMARY KEY (room, kind, key)
);
CREATE INDEX IF NOT EXISTS records_ver ON records (room, ver);

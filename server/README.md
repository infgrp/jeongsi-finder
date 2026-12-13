# 상담방 저장 서버

여러 기기(컴퓨터·스마트폰)에서 같은 상담 자료를 쓰게 해 주는 작은 서버입니다. Cloudflare Workers(코드) + D1(기록) + KV(파일)로 돌고, 무료 범위로 충분합니다.

지금 서버 주소: <https://jeongsi-finder-sync.infgrp.workers.dev>

## 무엇을 보관하나

- 서버에는 **암호문만** 있습니다. 암호화와 복호화는 앱(브라우저)에서 하고, 상담방 암호와 암호 열쇠는 서버로 오지 않습니다.
- 서버가 아는 것: 상담방 이름, 접속 증표의 해시, 기록마다 종류·뜻 모를 이름(HMAC)·판 번호·고친 시각·암호문, 파일 암호문과 그 크기.
- 서버가 모르는 것: 학생 이름·성적, 대학·모집단위, 메모, 내신, 분석기와 성적 파일의 내용·파일 이름, 누가 고쳤는지.

## 처음 배포 (한 번만)

`server` 폴더에서 차례로 실행합니다. 1번은 브라우저가 열리니 Cloudflare 계정으로 허락해 주세요.

```
npm install
npx wrangler login
npx wrangler d1 create jeongsi-finder          # 나온 database_id 를 wrangler.toml 의 [[d1_databases]] 에 적는다
npx wrangler kv namespace create FILES         # 나온 id 를 wrangler.toml 의 [[kv_namespaces]] 에 적는다
npx wrangler d1 execute jeongsi-finder --remote --file schema.sql
npx wrangler secret put ADMIN_KEY              # 상담방을 만들 때 넣을 '관리 암호'. 길게 정하고 만든 사람만 안다
npx wrangler deploy                            # 끝에 나오는 https://jeongsi-finder-sync.<계정>.workers.dev 가 서버 주소
```

그다음 앱 쪽 두 곳에 서버 주소를 적고 올립니다.

1. `js/config.js` 의 `SYNC_URL`
2. `index.html` 의 보안 정책 `connect-src 'none'` → `connect-src https://jeongsi-finder-sync.<계정>.workers.dev`

## 이 컴퓨터에서 시험

```
npm run dev                 # http://127.0.0.1:8787 (관리 암호는 .dev.vars 의 ADMIN_KEY)
node ../tools/serve.mjs     # http://127.0.0.1:4191 — 시험용으로 보안 정책에 위 주소를 넣어서 보여 준다
```

## 주소

| 주소 | 하는 일 |
|---|---|
| `POST /rooms` | 상담방 만들기 (관리 암호 필요) |
| `GET /r/:방/changes?since=N` | N 판 뒤에 바뀐 기록 |
| `PUT /r/:방/rec/:종류/:이름` | 기록 저장. 서버 판이 `base` 와 다르면 409 와 서버 것을 돌려줌 → 앱이 합쳐서 다시 올림 |
| `PUT /r/:방/file`, `GET·DELETE /r/:방/file/:id` | 파일 암호문 |

상담방 주소는 모두 `Authorization: Bearer <접속 증표>` 가 있어야 하고, `wrangler.toml` 의 `ALLOW_ORIGINS` 에 적힌 주소에서 연 앱만 쓸 수 있습니다.

## 알아 둘 점

- 상담방 암호를 잃으면 자료를 되찾을 수 없습니다. 앱의 '엑셀로 내려받기'·'계획 파일로 저장'으로 따로 보관하세요.
- 상담방 암호를 아는 사람은 그 방의 모든 자료를 읽고 고칠 수 있습니다(반별 권한 구분은 없음). 사람이 바뀌면 새 상담방을 만들어 옮기세요.
- 한도: 기록 하나 300KB, 파일 하나 24MB, 방마다 기록 2만 개·파일 12개.

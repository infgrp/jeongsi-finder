// 상담방 저장 서버 주소. 비어 있으면 동기화 기능이 꺼지고 '상담방' 단추도 보이지 않는다.
// 주소를 바꾸면 index.html 의 보안 정책(CSP) connect-src 에도 같은 주소를 적어야 한다.
const DEV = ['127.0.0.1', 'localhost'].includes(location.hostname);   // 이 컴퓨터에서 시험할 때 (tools/serve.mjs + server: npm run dev)
export const SYNC_URL = DEV ? 'http://127.0.0.1:8787' : 'https://jeongsi-finder-sync.infgrp.workers.dev';

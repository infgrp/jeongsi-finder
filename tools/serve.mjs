// 개발용 정적 서버: 이 저장소 폴더만 127.0.0.1 에서 보여 준다 (배포는 GitHub Pages).
// 사용: node tools/serve.mjs [포트] [--dev=<시험용 파일 목록.json>]
// --dev: 저장소 밖 시험용 파일을 /__dev/<이름> 으로 이 컴퓨터에서만 보여 준다(브라우저 시험용).
//        json 예: { "harness.html": "C:/.../harness.html", "analyzer.xlsb": "C:/.../분석기.xlsb" }
import http from 'node:http';
import { readFile, stat } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const args = process.argv.slice(2);
const port = Number(args.find((a) => /^\d+$/.test(a)) || 4191);
const devArg = args.find((a) => a.startsWith('--dev='));
const devFiles = devArg ? JSON.parse(await readFile(devArg.slice(6), 'utf8')) : {};
const TYPES = {
  '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.mjs': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8', '.svg': 'image/svg+xml', '.png': 'image/png', '.ico': 'image/x-icon',
  '.json': 'application/json; charset=utf-8', '.webmanifest': 'application/manifest+json', '.txt': 'text/plain; charset=utf-8',
  '.md': 'text/plain; charset=utf-8', '.bcmap': 'application/octet-stream',
};

http.createServer(async (req, res) => {
  try {
    let p = decodeURIComponent(new URL(req.url, 'http://x').pathname);
    if (p.startsWith('/__dev/')) {
      const src = devFiles[p.slice(7)];
      if (!src) { res.writeHead(404).end(); return; }
      const type = src.endsWith('.html') ? 'text/html; charset=utf-8' : 'application/octet-stream';
      res.writeHead(200, { 'Content-Type': type, 'Cache-Control': 'no-store' });
      res.end(await readFile(src));
      return;
    }
    if (p.endsWith('/')) p += 'index.html';
    const file = path.resolve(root, '.' + p);
    if (!file.startsWith(root + path.sep) || /[\\/]\.(git|claude)([\\/]|$)/.test(file)) { res.writeHead(403).end(); return; }
    const ext = path.extname(file).toLowerCase();
    if (!TYPES[ext]) { res.writeHead(404).end(); return; }
    const st = await stat(file);
    if (!st.isFile()) { res.writeHead(404).end(); return; }
    res.writeHead(200, { 'Content-Type': TYPES[ext], 'Cache-Control': 'no-store', 'X-Content-Type-Options': 'nosniff' });
    let body = await readFile(file);
    // 시험할 때만: 이 컴퓨터에서 띄운 저장 서버(server: npm run dev)에 연결할 수 있게 보안 정책을 넓혀서 보여 준다
    if (p === '/index.html') body = Buffer.from(body.toString('utf8').replace(/connect-src [^;]*;/, (m) => m.replace(/'none'/, '').replace(';', ' http://127.0.0.1:8787;')));
    res.end(body);
  } catch {
    res.writeHead(404).end();
  }
}).listen(port, '127.0.0.1', () => console.log(`http://127.0.0.1:${port}/`));

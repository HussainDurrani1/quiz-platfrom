// Local dev server (not used in production): serves public/ and runs api/*.js
// handlers the way Vercel does, with storage in .data/ (no Blob token needed).
// Usage: ADMIN_PASSWORD=secret node dev-server.mjs  → http://localhost:3000
import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';

const MIME = { '.html': 'text/html', '.js': 'text/javascript', '.css': 'text/css', '.json': 'application/json', '.svg': 'image/svg+xml' };
const server = http.createServer(async (req, res) => {
  const url = new URL(req.url, 'http://localhost');
  res.status = (code) => { res.statusCode = code; return res; };
  res.json = (obj) => { res.setHeader('content-type', 'application/json'); res.end(JSON.stringify(obj)); };
  if (url.pathname.startsWith('/api/')) {
    const name = url.pathname.slice(5);
    const file = path.join(process.cwd(), 'api', name + '.js');
    if (!fs.existsSync(file)) return res.status(404).json({ error: 'No such API route' });
    req.query = Object.fromEntries(url.searchParams);
    let raw = '';
    for await (const chunk of req) raw += chunk;
    try { req.body = raw ? JSON.parse(raw) : {}; } catch { req.body = {}; }
    const handler = (await import(pathToFileURL(file).href)).default;
    return handler(req, res);
  }
  const rel = url.pathname === '/' ? 'index.html' : url.pathname.slice(1);
  const file = path.join(process.cwd(), 'public', rel);
  if (fs.existsSync(file) && fs.statSync(file).isFile()) {
    res.setHeader('content-type', MIME[path.extname(file)] || 'application/octet-stream');
    return res.end(fs.readFileSync(file));
  }
  res.statusCode = 404; res.end('Not found');
});
server.listen(process.env.PORT || 3000, () => console.log('Dev server: http://localhost:' + (process.env.PORT || 3000)));

// Local dev server (not used in production): loads .env.local, serves public/,
// and runs api/*.js handlers with raw buffer support for local image uploads.
import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';

// Load .env.local automatically for seamless local development
const envPath = path.join(process.cwd(), '.env.local');
if (fs.existsSync(envPath)) {
  for (const line of fs.readFileSync(envPath, 'utf8').split('\n')) {
    const trimmed = line.trim();
    if (!trimmed || trimmed.startsWith('#')) continue;
    const eq = trimmed.indexOf('=');
    if (eq <= 0) continue;
    const k = trimmed.slice(0, eq).trim();
    let v = trimmed.slice(eq + 1).trim();
    if ((v.startsWith('"') && v.endsWith('"')) || (v.startsWith("'") && v.endsWith("'"))) v = v.slice(1, -1);
    if (!process.env[k]) process.env[k] = v;
  }
}

const MIME = {
  '.html': 'text/html',
  '.js': 'text/javascript',
  '.css': 'text/css',
  '.json': 'application/json',
  '.svg': 'image/svg+xml',
  '.webp': 'image/webp',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
};

const server = http.createServer(async (req, res) => {
  const url = new URL(req.url, 'http://localhost');
  res.status = (code) => { res.statusCode = code; return res; };
  res.json = (obj) => { res.setHeader('content-type', 'application/json'); res.end(JSON.stringify(obj)); };
  res.redirect = (codeOrUrl, maybeUrl) => {
    const code = typeof codeOrUrl === 'number' ? codeOrUrl : 302;
    const loc = typeof codeOrUrl === 'number' ? maybeUrl : codeOrUrl;
    res.statusCode = code;
    res.setHeader('Location', loc);
    res.end();
  };

  if (url.pathname.startsWith('/api/')) {
    const name = url.pathname.slice(5);
    const file = path.join(process.cwd(), 'api', name + '.js');
    if (!fs.existsSync(file)) return res.status(404).json({ error: 'No such API route' });
    req.query = Object.fromEntries(url.searchParams);
    const chunks = [];
    for await (const chunk of req) chunks.push(chunk);
    const buf = Buffer.concat(chunks);
    req.rawBody = buf;
    const ct = String(req.headers['content-type'] || '').toLowerCase();
    if (ct.includes('application/json') || ct === '' || ct.startsWith('text/')) {
      try { req.body = buf.length ? JSON.parse(buf.toString('utf8')) : {}; } catch { req.body = {}; }
    } else {
      req.body = buf;
    }
    const handler = (await import(pathToFileURL(file).href + '?t=' + Math.floor(fs.statSync(file).mtimeMs))).default;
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

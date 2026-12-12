// Storage layer: JSON documents in Vercel Blob (free tier) in production,
// local .data/ folder when no BLOB_READ_WRITE_TOKEN (local dev / testing).
// Keys look like: exams/<id>.json, attempts/<examId>/<studentSlug>/<ts>.json
import fs from 'node:fs';
import path from 'node:path';

const TOKEN = process.env.BLOB_READ_WRITE_TOKEN;
export const usingBlob = Boolean(TOKEN);
const LOCAL_ROOT = path.join(process.cwd(), '.data');

let blob = null;
async function getBlob() {
  if (!blob) blob = await import('@vercel/blob');
  return blob;
}

export async function putJSON(key, obj) {
  const body = JSON.stringify(obj);
  if (usingBlob) {
    const { put } = await getBlob();
    await put(key, body, {
      access: 'private',
      addRandomSuffix: false,
      allowOverwrite: true,
      contentType: 'application/json',
      token: TOKEN,
    });
  } else {
    const file = path.join(LOCAL_ROOT, key);
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, body);
  }
  return key;
}

export async function getJSON(key) {
  if (usingBlob) {
    const { list } = await getBlob();
    const { blobs } = await list({ prefix: key, limit: 10, token: TOKEN });
    const hit = blobs.find((b) => b.pathname === key);
    if (!hit) return null;
    const res = await fetch(hit.url, { headers: { authorization: `Bearer ${TOKEN}` }, cache: 'no-store' });
    if (!res.ok) return null;
    return res.json();
  }
  const file = path.join(LOCAL_ROOT, key);
  if (!fs.existsSync(file)) return null;
  return JSON.parse(fs.readFileSync(file, 'utf8'));
}

// List keys under a prefix. Returns array of keys (pathnames).
export async function listKeys(prefix) {
  if (usingBlob) {
    const { list } = await getBlob();
    const keys = [];
    let cursor;
    do {
      const page = await list({ prefix, limit: 1000, cursor, token: TOKEN });
      keys.push(...page.blobs.map((b) => b.pathname));
      cursor = page.hasMore ? page.cursor : undefined;
    } while (cursor);
    return keys;
  }
  const root = path.join(LOCAL_ROOT, prefix);
  if (!fs.existsSync(root)) return [];
  const out = [];
  const walk = (dir) => {
    for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
      const p = path.join(dir, e.name);
      if (e.isDirectory()) walk(p);
      else out.push(path.relative(LOCAL_ROOT, p).split(path.sep).join('/'));
    }
  };
  walk(root);
  return out;
}

export async function deleteKey(key) {
  if (usingBlob) {
    const { list, del } = await getBlob();
    const { blobs } = await list({ prefix: key, limit: 10, token: TOKEN });
    const hit = blobs.find((b) => b.pathname === key);
    if (hit) await del(hit.url, { token: TOKEN });
  } else {
    const file = path.join(LOCAL_ROOT, key);
    if (fs.existsSync(file)) fs.unlinkSync(file);
  }
}

export function slugify(s) {
  return String(s || 'student').toLowerCase().trim()
    .replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 40) || 'student';
}

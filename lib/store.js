// Storage layer: JSON documents in Vercel Blob (free tier) in production,
// local .data/ folder when no BLOB_READ_WRITE_TOKEN (local dev / testing).
// Keys look like: exams/<id>.json, attempts/<examId>/<studentSlug>/<ts>.json
import fs from 'node:fs';
import path from 'node:path';

const RW_TOKEN = process.env.BLOB_READ_WRITE_TOKEN
  || Object.entries(process.env).find(([k, v]) => k.endsWith('_READ_WRITE_TOKEN') && typeof v === 'string' && v.startsWith('vercel_blob_rw_'))?.[1]
  || Object.entries(process.env).find(([k, v]) => k.endsWith('_READ_WRITE_TOKEN') && Boolean(v))?.[1];
const HAS_OIDC = Boolean(process.env.BLOB_STORE_ID && (process.env.VERCEL_OIDC_TOKEN || process.env.VERCEL));
export const usingBlob = Boolean(RW_TOKEN || HAS_OIDC);
export const isVercel = Boolean(process.env.VERCEL);
const LOCAL_ROOT = path.join(process.cwd(), '.data');

let blob = null;
let blobAccess = process.env.BLOB_ACCESS === 'public' ? 'public' : 'private';

async function getBlob() {
  if (!blob) blob = await import('@vercel/blob');
  return blob;
}

function blobAuthOpts() {
  if (HAS_OIDC || !RW_TOKEN || RW_TOKEN === process.env.BLOB_READ_WRITE_TOKEN) return {};
  return { token: RW_TOKEN };
}

function assertWritableStorage() {
  if (isVercel && !usingBlob) {
    throw new Error('Vercel Blob storage is not connected (missing BLOB_STORE_ID / BLOB_READ_WRITE_TOKEN). Connect a Blob store in Vercel Project -> Storage and redeploy.');
  }
}

export async function putJSON(key, obj) {
  assertWritableStorage();
  const body = JSON.stringify(obj);
  if (usingBlob) {
    const { put } = await getBlob();
    const opts = {
      access: blobAccess,
      addRandomSuffix: false,
      allowOverwrite: true,
      contentType: 'application/json',
      ...blobAuthOpts(),
    };
    try {
      await put(key, body, opts);
    } catch (err) {
      const msg = String(err?.message || err);
      if (/public|private/i.test(msg)) {
        blobAccess = blobAccess === 'private' ? 'public' : 'private';
        await put(key, body, { ...opts, access: blobAccess });
      } else {
        throw err;
      }
    }
  } else {
    const file = path.join(LOCAL_ROOT, key);
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, body);
  }
  return key;
}

export async function getJSON(key) {
  if (isVercel && !usingBlob) return null;
  if (usingBlob) {
    const blobMod = await getBlob();
    const auth = blobAuthOpts();
    if (typeof blobMod.get === 'function') {
      try {
        const result = await blobMod.get(key, { access: blobAccess, useCache: false, ...auth });
        if (!result || result.statusCode !== 200 || !result.stream) return null;
        return await new Response(result.stream).json();
      } catch (err) {
        const msg = String(err?.message || err);
        if (/public|private/i.test(msg)) {
          blobAccess = blobAccess === 'private' ? 'public' : 'private';
          const result = await blobMod.get(key, { access: blobAccess, useCache: false, ...auth });
          if (!result || result.statusCode !== 200 || !result.stream) return null;
          return await new Response(result.stream).json();
        }
        if (err?.name === 'BlobNotFoundError' || /not found/i.test(msg)) return null;
        throw err;
      }
    }
    const { blobs } = await blobMod.list({ prefix: key, limit: 10, ...auth });
    const hit = blobs.find((b) => b.pathname === key);
    if (!hit) return null;
    const res = await fetch(hit.url, {
      ...(RW_TOKEN ? { headers: { authorization: `Bearer ${RW_TOKEN}` } } : {}),
      cache: 'no-store',
    });
    if (!res.ok) return null;
    return res.json();
  }
  const file = path.join(LOCAL_ROOT, key);
  if (!fs.existsSync(file)) return null;
  return JSON.parse(fs.readFileSync(file, 'utf8'));
}

// List keys under a prefix. Returns array of keys (pathnames).
export async function listKeys(prefix) {
  if (isVercel && !usingBlob) return [];
  if (usingBlob) {
    const { list } = await getBlob();
    const auth = blobAuthOpts();
    const keys = [];
    let cursor;
    do {
      const page = await list({ prefix, limit: 1000, cursor, ...auth });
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
  if (isVercel && !usingBlob) return;
  if (usingBlob) {
    const { list, del } = await getBlob();
    const auth = blobAuthOpts();
    const { blobs } = await list({ prefix: key, limit: 10, ...auth });
    const hit = blobs.find((b) => b.pathname === key);
    if (hit) await del(hit.url, auth);
  } else {
    const file = path.join(LOCAL_ROOT, key);
    if (fs.existsSync(file)) fs.unlinkSync(file);
  }
}

export function slugify(s) {
  return String(s || 'student').toLowerCase().trim()
    .replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 40) || 'student';
}

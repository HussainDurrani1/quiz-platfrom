// Image Attachment Storage Adapter:
// - Uses Cloudflare R2 (via S3 presigned URLs) in production/local when R2_* env vars are present.
// - Falls back to local filesystem (.data/attachments/) on localhost (!VERCEL).
// - Disables uploads gracefully on Vercel if R2 env vars have not been configured yet.
import fs from 'node:fs';
import path from 'node:path';
import { S3Client, PutObjectCommand, GetObjectCommand, DeleteObjectsCommand } from '@aws-sdk/client-s3';
import { getSignedUrl } from '@aws-sdk/s3-request-presigner';

const LOCAL_ATTACH_DIR = path.join(process.cwd(), '.data', 'attachments');

export function isR2Configured() {
  return Boolean(
    process.env.R2_ACCOUNT_ID &&
    process.env.R2_BUCKET_NAME &&
    process.env.R2_ACCESS_KEY_ID &&
    process.env.R2_SECRET_ACCESS_KEY
  );
}

export function attachmentMode() {
  if (isR2Configured()) return 'r2';
  if (!process.env.VERCEL) return 'local';
  return 'disabled_prod';
}

let _s3 = null;
function getR2Client() {
  if (_s3) return _s3;
  _s3 = new S3Client({
    region: 'auto',
    endpoint: `https://${process.env.R2_ACCOUNT_ID}.r2.cloudflarestorage.com`,
    credentials: {
      accessKeyId: process.env.R2_ACCESS_KEY_ID,
      secretAccessKey: process.env.R2_SECRET_ACCESS_KEY,
    },
  });
  return _s3;
}

export function safeLocalPath(storageKey) {
  const normalized = path.posix.normalize(String(storageKey || '')).replace(/^(\.\.(\/|\\|$))+/, '');
  const full = path.resolve(LOCAL_ATTACH_DIR, normalized);
  if (!full.startsWith(path.resolve(LOCAL_ATTACH_DIR) + path.sep)) {
    throw new Error('Invalid storage key');
  }
  return full;
}

export async function createPresignedUpload(storageKey, contentType = 'image/webp') {
  const s3 = getR2Client();
  const cmd = new PutObjectCommand({
    Bucket: process.env.R2_BUCKET_NAME,
    Key: storageKey,
    ContentType: contentType,
  });
  return getSignedUrl(s3, cmd, { expiresIn: 180 });
}

export async function createPresignedView(storageKey) {
  const s3 = getR2Client();
  const cmd = new GetObjectCommand({
    Bucket: process.env.R2_BUCKET_NAME,
    Key: storageKey,
  });
  return getSignedUrl(s3, cmd, { expiresIn: 300 });
}

export async function saveLocalAttachment(storageKey, buffer) {
  const full = safeLocalPath(storageKey);
  fs.mkdirSync(path.dirname(full), { recursive: true });
  fs.writeFileSync(full, buffer);
  return storageKey;
}

export function readLocalAttachment(storageKey) {
  const full = safeLocalPath(storageKey);
  if (!fs.existsSync(full)) return null;
  return fs.readFileSync(full);
}

export async function deleteStoredObjects(items = []) {
  if (!Array.isArray(items) || !items.length) return;
  const r2Keys = [];
  for (const it of items) {
    if (!it?.storageKey) continue;
    if (it.storageBackend === 'r2') {
      r2Keys.push({ Key: it.storageKey });
    } else if (!process.env.VERCEL) {
      try {
        const full = safeLocalPath(it.storageKey);
        if (fs.existsSync(full)) fs.unlinkSync(full);
      } catch { /* ignore */ }
    }
  }
  if (r2Keys.length && isR2Configured()) {
    const s3 = getR2Client();
    for (let i = 0; i < r2Keys.length; i += 500) {
      const chunk = r2Keys.slice(i, i + 500);
      await s3.send(new DeleteObjectsCommand({
        Bucket: process.env.R2_BUCKET_NAME,
        Delete: { Objects: chunk, Quiet: true },
      }));
    }
  }
}

// Student Image Attachment Presign / Local File Upload / Authorized View API
import crypto from 'node:crypto';
import { sbAnon, sbTeacher, parseBody, readStudentToken, readTeacherToken } from '../lib/supabase.js';
import {
  attachmentMode, createPresignedUpload, createPresignedView,
  saveLocalAttachment, readLocalAttachment, deleteStoredObjects,
} from '../lib/attachments.js';

function extFromMime(mime) {
  const m = String(mime || '').toLowerCase();
  if (m.includes('png')) return 'png';
  if (m.includes('jpeg') || m.includes('jpg')) return 'jpg';
  if (m.includes('gif')) return 'gif';
  return 'webp';
}

export default async function handler(req, res) {
  try {
    const action = req.query?.action || '';

    // 1. Authorized View (supports Teacher Bearer OR Student Session Cookie)
    if (req.method === 'GET') {
      const attachmentId = String(req.query?.id || '');
      if (!attachmentId) return res.status(400).json({ error: 'Attachment id is required' });

      const tToken = readTeacherToken(req);
      const sToken = readStudentToken(req);
      const client = tToken ? sbTeacher(tToken) : sbAnon();

      const { data, error } = await client.rpc('attachment_authorize_view', {
        p_attachment_id: attachmentId,
        p_student_token: tToken ? null : (sToken || null),
      });
      if (error) return res.status(500).json({ error: error.message });
      if (data?.error) return res.status(data.error === 'Unauthorized' ? 401 : 404).json({ error: data.error });

      if (data.status !== 'active') {
        return res.status(200).json({
          deleted: true,
          deleteReason: data.deleteReason || 'deleted_after_grading',
          deletedAt: data.deletedAt,
        });
      }

      if (data.storageBackend === 'r2') {
        const url = await createPresignedView(data.storageKey);
        if (req.query?.redirect === '1') return res.redirect(302, url);
        return res.status(200).json({ deleted: false, url, mimeType: data.mimeType });
      }

      const bytes = readLocalAttachment(data.storageKey);
      if (!bytes) {
        return res.status(200).json({ deleted: true, deleteReason: data.deleteReason || 'missing_local' });
      }
      if (req.query?.raw === '1' || req.query?.redirect === '1') {
        res.setHeader('content-type', data.mimeType || 'image/webp');
        res.setHeader('cache-control', 'private, max-age=60');
        return res.end(bytes);
      }
      return res.status(200).json({
        deleted: false,
        url: `/api/attachments?id=${encodeURIComponent(attachmentId)}&raw=1`,
        dataUrl: `data:${data.mimeType || 'image/webp'};base64,${bytes.toString('base64')}`,
        mimeType: data.mimeType,
      });
    }

    // 2. Local Binary Upload (localhost dev mode only)
    if ((req.method === 'PUT' || req.method === 'POST') && action === 'uploadLocal') {
      if (process.env.VERCEL) return res.status(403).json({ error: 'Local file upload disabled on Vercel' });
      const sToken = readStudentToken(req);
      if (!sToken) return res.status(401).json({ error: 'Unauthorized' });
      const attachmentId = String(req.query?.attachmentId || '');
      if (!attachmentId) return res.status(400).json({ error: 'attachmentId required' });

      const { data: auth, error } = await sbAnon().rpc('attachment_authorize_view', {
        p_attachment_id: attachmentId,
        p_student_token: sToken,
      });
      if (error || auth?.error || auth?.status !== 'active' || auth?.storageBackend !== 'local') {
        return res.status(403).json({ error: auth?.error || 'Not allowed to upload to this attachment' });
      }
      const buf = Buffer.isBuffer(req.rawBody) ? req.rawBody : (Buffer.isBuffer(req.body) ? req.body : Buffer.from(''));
      if (!buf.length || buf.length > 4 * 1024 * 1024) {
        return res.status(400).json({ error: 'Image must be between 1 byte and 4 MB' });
      }
      await saveLocalAttachment(auth.storageKey, buf);
      return res.status(200).json({ ok: true, id: attachmentId });
    }

    // 3. Prepare Upload (issues presigned R2 PUT URL or localhost upload endpoint)
    if (req.method === 'POST') {
      const sToken = readStudentToken(req);
      if (!sToken) return res.status(401).json({ error: 'Student login required' });
      const b = parseBody(req);
      const mode = attachmentMode();
      if (mode === 'disabled_prod') {
        return res.status(503).json({
          error: 'Image uploads on production await Cloudflare R2 configuration. Works natively on localhost.',
        });
      }

      const mimeType = String(b.mimeType || 'image/webp').toLowerCase();
      if (!mimeType.startsWith('image/')) return res.status(400).json({ error: 'Only image files are allowed' });
      const byteSize = Math.max(1, Number(b.byteSize) || 0);
      if (byteSize > 4 * 1024 * 1024) return res.status(400).json({ error: 'Compressed image must be under 4 MB' });

      const attemptId = String(b.attemptId || '');
      const sectionIndex = Number(b.sectionIndex ?? 0);
      const questionIndex = Number(b.questionIndex ?? 0);
      const storageKey = `${attemptId}/${sectionIndex}-${questionIndex}-${crypto.randomBytes(6).toString('hex')}.${extFromMime(mimeType)}`;

      const { data, error } = await sbAnon().rpc('student_prepare_attachment', {
        p_token: sToken,
        p_attempt_id: attemptId,
        p_section_index: sectionIndex,
        p_question_index: questionIndex,
        p_storage_backend: mode,
        p_storage_key: storageKey,
        p_mime_type: mimeType,
        p_byte_size: byteSize,
      });
      if (error) return res.status(500).json({ error: error.message });
      if (data?.error) return res.status(400).json({ error: data.error });

      if (Array.isArray(data.replacedKeys) && data.replacedKeys.length) {
        await deleteStoredObjects(data.replacedKeys);
      }

      if (mode === 'r2') {
        const uploadUrl = await createPresignedUpload(storageKey, mimeType);
        return res.status(200).json({ ok: true, mode: 'r2', attachmentId: data.attachmentId, uploadUrl });
      }
      return res.status(200).json({
        ok: true,
        mode: 'local',
        attachmentId: data.attachmentId,
        uploadUrl: `/api/attachments?action=uploadLocal&attachmentId=${encodeURIComponent(data.attachmentId)}`,
      });
    }

    return res.status(405).json({ error: 'Method not allowed' });
  } catch (e) {
    return res.status(500).json({ error: String(e.message || e) });
  }
}

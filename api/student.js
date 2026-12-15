// Public Class Lookup + Private Student Auth, Dashboard & Class Leaderboard API
import {
  sbAnon, parseBody, readStudentToken, setCookieHeader, clearCookieHeader,
  STUDENT_COOKIE, clientIp,
} from '../lib/supabase.js';
import { attachmentMode } from '../lib/attachments.js';

export default async function handler(req, res) {
  res.setHeader('Cache-Control', 'no-store, no-cache, must-revalidate, private');
  try {
    const b = req.method === 'POST' ? parseBody(req) : {};
    const action = req.query?.action || b.action || 'dashboard';
    const sb = sbAnon();

    if (req.method === 'GET' && action === 'lookup') {
      const code = String(req.query?.code || '').trim().toUpperCase();
      if (!code) return res.status(400).json({ error: 'Class code is required' });
      const { data, error } = await sb.rpc('public_class_lookup', { p_class_code: code });
      if (error) return res.status(500).json({ error: error.message });
      if (!data) return res.status(404).json({ error: 'Class code not found or inactive' });
      return res.status(200).json({ class: data });
    }

    if (req.method === 'POST' && action === 'login') {
      const classCode = String(b.classCode || '').trim().toUpperCase();
      const identifier = String(b.identifier || '').trim();
      const password = String(b.password || '');
      if (!classCode || !identifier || !password) {
        return res.status(400).json({ error: 'Class code, name/roll no, and password are required.' });
      }
      const { data, error } = await sb.rpc('student_login', {
        p_class_code: classCode,
        p_identifier: identifier,
        p_password: password,
        p_ip: clientIp(req),
      });
      if (error) return res.status(500).json({ error: error.message });
      if (data?.error) return res.status(data.locked ? 429 : 401).json({ error: data.error });

      setCookieHeader(res, STUDENT_COOKIE, data.token);
      return res.status(200).json({ ok: true, student: data.student, class: data.class });
    }

    if (req.method === 'POST' && action === 'logout') {
      const token = readStudentToken(req);
      if (token) await sb.rpc('student_logout', { p_token: token });
      clearCookieHeader(res, STUDENT_COOKIE);
      return res.status(200).json({ ok: true });
    }

    const token = readStudentToken(req);
    if (!token) return res.status(401).json({ error: 'Not logged in' });

    if (req.method === 'GET' && action === 'dashboard') {
      const { data, error } = await sb.rpc('student_dashboard', { p_token: token });
      if (error) return res.status(500).json({ error: error.message });
      if (data?.error) {
        clearCookieHeader(res, STUDENT_COOKIE);
        return res.status(401).json({ error: data.error });
      }
      return res.status(200).json({ ...data, attachmentMode: attachmentMode() });
    }

    if (req.method === 'GET' && action === 'leaderboard') {
      const assignmentId = req.query?.assignmentId || null;
      const period = req.query?.period === 'week' ? 'week' : 'all';
      const { data, error } = await sb.rpc('student_class_leaderboard', {
        p_token: token,
        p_assignment_id: assignmentId || null,
        p_period: period,
      });
      if (error) return res.status(500).json({ error: error.message });
      if (data?.error) return res.status(401).json({ error: data.error });
      return res.status(200).json(data);
    }

    if (req.method === 'GET' && action === 'legacyLookup') {
      const slug = String(req.query?.slug || '').trim();
      const { data, error } = await sb.rpc('student_lookup_legacy_assignment', {
        p_token: token,
        p_legacy_slug: slug,
      });
      if (error) return res.status(500).json({ error: error.message });
      if (data?.error) return res.status(404).json({ error: data.error });
      return res.status(200).json(data);
    }

    return res.status(400).json({ error: 'Unknown student action' });
  } catch (e) {
    return res.status(500).json({ error: String(e.message || e) });
  }
}

// Authenticated Student Quiz Execution, Activity Heartbeats & Results API
import { sbAnon, parseBody, readStudentToken } from '../lib/supabase.js';
import { attachmentMode } from '../lib/attachments.js';

export default async function handler(req, res) {
  res.setHeader('Cache-Control', 'no-store, no-cache, must-revalidate, private');
  try {
    const token = readStudentToken(req);
    if (!token) return res.status(401).json({ error: 'Student login required' });

    const b = req.method === 'POST' ? parseBody(req) : {};
    const action = req.query?.action || b.action || 'bundle';
    const sb = sbAnon();

    if (req.method === 'GET' && action === 'bundle') {
      const assignmentId = String(req.query?.assignmentId || '');
      if (!assignmentId) return res.status(400).json({ error: 'assignmentId is required' });
      const { data, error } = await sb.rpc('student_get_test_bundle', {
        p_token: token,
        p_assignment_id: assignmentId,
      });
      if (error) return res.status(500).json({ error: error.message });
      if (data?.error) return res.status(data.error === 'Unauthorized' ? 401 : 404).json({ error: data.error });
      return res.status(200).json({ ...data, attachmentMode: attachmentMode() });
    }

    if (req.method === 'GET' && action === 'result') {
      const attemptId = String(req.query?.attemptId || '');
      if (!attemptId) return res.status(400).json({ error: 'attemptId is required' });
      const { data, error } = await sb.rpc('student_get_attempt_result', {
        p_token: token,
        p_attempt_id: attemptId,
      });
      if (error) return res.status(500).json({ error: error.message });
      if (data?.error) return res.status(data.error === 'Unauthorized' ? 401 : 404).json({ error: data.error });
      return res.status(200).json(data);
    }

    if (req.method !== 'POST') return res.status(405).json({ error: 'Method not allowed' });

    if (action === 'start') {
      const { data, error } = await sb.rpc('student_start_attempt', {
        p_token: token,
        p_assignment_id: b.assignmentId,
      });
      if (error) return res.status(500).json({ error: error.message });
      if (data?.error) return res.status(data.error === 'Unauthorized' ? 401 : 400).json({ error: data.error });
      return res.status(200).json({ attempt: data });
    }

    if (action === 'checkSingle') {
      const { data, error } = await sb.rpc('student_check_single', {
        p_token: token,
        p_assignment_id: b.assignmentId,
        p_section_index: Number(b.topicIndex ?? b.sectionIndex ?? 0),
        p_kind: b.kind === 'quick' ? 'quick' : 'test',
        p_question_index: Number(b.questionIndex ?? 0),
        p_raw: { choice: b.choice, text: b.text, blanks: b.blanks },
      });
      if (error) return res.status(500).json({ error: error.message });
      if (data?.error) return res.status(400).json({ error: data.error });
      return res.status(200).json(data);
    }

    if (action === 'checkBatch') {
      const { data, error } = await sb.rpc('student_check_batch', {
        p_token: token,
        p_attempt_id: b.attemptId,
        p_section_index: Number(b.topicIndex ?? b.sectionIndex ?? 0),
        p_answers: Array.isArray(b.answers) ? b.answers : [],
        p_lessons: b.lessons ?? null,
        p_duration_seconds: b.durationSeconds != null ? Math.round(Number(b.durationSeconds) || 0) : null,
      });
      if (error) return res.status(500).json({ error: error.message });
      if (data?.error) return res.status(data.error === 'Unauthorized' ? 401 : 400).json({ error: data.error });
      return res.status(200).json(data);
    }

    if (action === 'saveProgress') {
      const { data, error } = await sb.rpc('student_save_progress', {
        p_token: token,
        p_attempt_id: b.attemptId,
        p_lessons: b.lessons ?? null,
        p_drafts: b.drafts ?? null,
        p_duration_seconds: b.durationSeconds != null ? Math.round(Number(b.durationSeconds) || 0) : null,
      });
      if (error) return res.status(500).json({ error: error.message });
      if (data?.error) return res.status(data.error === 'Unauthorized' ? 401 : 400).json({ error: data.error });
      return res.status(200).json(data);
    }

    if (action === 'trackEvent' || action === 'heartbeat') {
      const events = Array.isArray(b.events) ? b.events : [];
      if (b.event || b.type) {
        if (b.type === 'return' && b.eventId) {
          events.push({ type: 'return', eventId: b.eventId, awaySeconds: b.awaySeconds });
        } else if (b.event) {
          events.push({ ...b.event, type: b.type || b.event.type, replaceEventId: b.replaceEventId || null });
        }
      }
      const { data, error } = await sb.rpc('student_log_activity', {
        p_token: token,
        p_attempt_id: b.attemptId,
        p_events: events,
        p_duration_seconds: b.durationSeconds != null ? Math.round(Number(b.durationSeconds) || 0) : null,
        p_is_heartbeat: action === 'heartbeat' || Boolean(b.isHeartbeat),
      });
      if (error) return res.status(500).json({ error: error.message });
      if (data?.error) return res.status(401).json({ error: data.error });
      return res.status(200).json(data);
    }

    if (action === 'finish') {
      const { data, error } = await sb.rpc('student_finish_attempt', {
        p_token: token,
        p_attempt_id: b.attemptId,
        p_duration_seconds: b.durationSeconds != null ? Math.round(Number(b.durationSeconds) || 0) : null,
        p_lessons: b.lessons ?? null,
        p_auto_submitted: Boolean(b.autoSubmitted),
        p_auto_reason: b.autoSubmitReason || null,
      });
      if (error) return res.status(500).json({ error: error.message });
      if (data?.error) return res.status(data.error === 'Unauthorized' ? 401 : 400).json({ error: data.error });
      return res.status(200).json(data);
    }

    return res.status(400).json({ error: 'Unknown quiz action' });
  } catch (e) {
    return res.status(500).json({ error: String(e.message || e) });
  }
}

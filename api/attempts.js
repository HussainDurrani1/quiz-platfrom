// Teacher Live Monitoring, Attempt Review, Activity Logs & Marking API
import { parseBody, requireTeacher } from '../lib/supabase.js';
import { deleteStoredObjects } from '../lib/attachments.js';

export default async function handler(req, res) {
  try {
    const { sb, user } = await requireTeacher(req);
    const b = req.method === 'POST' ? parseBody(req) : {};
    const action = req.query?.action || b.action || 'list';

    if (req.method === 'GET' && action === 'list') {
      let query = sb.from('test_attempts')
        .select('id, assignment_id, test_id, class_id, student_id, attempt_number, status, started_at, last_activity_at, last_heartbeat_at, last_checked_at, finished_at, duration_seconds, score, total_marks, total_questions, answered_count, percent, pending_review_count, pending_marks, graded_status, xp, badges_json, tab_switch_count, site_close_count, auto_submitted, exclude_from_leaderboard, students(name, roll_no), classes(name, class_code), test_assignments(id, marking_status, title_override, tests(title))')
        .eq('teacher_id', user.id)
        .order('last_activity_at', { ascending: false })
        .limit(200);

      if (req.query?.classId) query = query.eq('class_id', req.query.classId);
      if (req.query?.assignmentId) query = query.eq('assignment_id', req.query.assignmentId);
      if (req.query?.status && ['in_progress', 'completed'].includes(req.query.status)) {
        query = query.eq('status', req.query.status);
      }

      const { data, error } = await query;
      if (error) return res.status(500).json({ error: error.message });

      const rows = (data || []).map((a) => ({
        id: a.id,
        assignmentId: a.assignment_id,
        testId: a.test_id,
        classId: a.class_id,
        className: a.classes?.name || '',
        classCode: a.classes?.class_code || '',
        examTitle: a.test_assignments?.title_override || a.test_assignments?.tests?.title || 'Test',
        markingStatus: a.test_assignments?.marking_status || 'open',
        student: a.students?.name || 'Student',
        rollNo: a.students?.roll_no || '',
        attemptNumber: a.attempt_number,
        status: a.status,
        startedAt: a.started_at,
        lastActivityAt: a.last_activity_at,
        lastHeartbeatAt: a.last_heartbeat_at,
        lastCheckedAt: a.last_checked_at,
        finishedAt: a.finished_at,
        durationSeconds: a.duration_seconds,
        score: Number(a.score || 0),
        totalMarks: Number(a.total_marks || a.total_questions || 0),
        totalQuestions: a.total_questions,
        answered: a.answered_count,
        percent: a.percent,
        pendingReviewCount: a.pending_review_count,
        pendingMarks: Number(a.pending_marks || 0),
        gradedStatus: a.graded_status,
        xp: a.xp,
        tabSwitchCount: a.tab_switch_count,
        siteCloseCount: a.site_close_count,
        autoSubmitted: a.auto_submitted,
        excludeFromLeaderboard: a.exclude_from_leaderboard,
      }));

      return res.status(200).json({ attempts: rows });
    }

    if (req.method === 'GET' && action === 'detail') {
      const attemptId = String(req.query?.attemptId || '');
      if (!attemptId) return res.status(400).json({ error: 'attemptId is required' });

      const [{ data: att, error: aErr }, { data: answers }, { data: logs }, { data: attachments }] = await Promise.all([
        sb.from('test_attempts')
          .select('*, students(name, roll_no), classes(name, class_code), test_assignments(id, marking_status, marking_completed_at, title_override, tests(id, title, sections_json))')
          .eq('id', attemptId).eq('teacher_id', user.id).single(),
        sb.from('answers')
          .select('*, questions(options_json, correct_index, accepted_answers_json, blanks_json, rubric, sample_answer, explanation, allow_attachment)')
          .eq('attempt_id', attemptId).eq('teacher_id', user.id)
          .order('section_index', { ascending: true }).order('question_index', { ascending: true }),
        sb.from('activity_logs')
          .select('*').eq('attempt_id', attemptId).eq('teacher_id', user.id)
          .neq('event_type', 'heartbeat')
          .order('server_ts', { ascending: true }),
        sb.from('image_attachments')
          .select('id, section_index, question_index, status, delete_reason, deleted_at, mime_type, byte_size, created_at')
          .eq('attempt_id', attemptId).eq('teacher_id', user.id)
          .order('created_at', { ascending: false }),
      ]);

      if (aErr || !att) return res.status(404).json({ error: 'Attempt not found' });

      const sections = att.test_assignments?.tests?.sections_json || [];
      const attachMap = new Map();
      for (const ia of (attachments || [])) {
        const k = `${ia.section_index}:${ia.question_index}`;
        if (!attachMap.has(k) || (attachMap.get(k).status !== 'active' && ia.status === 'active')) {
          attachMap.set(k, ia);
        }
      }

      const rubrics = {};
      const mappedAnswers = (answers || []).map((a) => {
        const k = `${a.section_index}:${a.question_index}`;
        const q = a.questions || {};
        if (q.rubric || q.sample_answer) {
          rubrics[k] = { rubric: q.rubric || '', sampleAnswer: q.sample_answer || '' };
        }
        const ia = attachMap.get(k) || null;
        return {
          topicIndex: a.section_index,
          topicTitle: sections[a.section_index]?.title || `Section ${a.section_index + 1}`,
          questionIndex: a.question_index,
          type: a.q_type,
          prompt: a.prompt_snapshot,
          choice: a.choice,
          text: a.text_answer,
          blanks: a.blanks_json,
          blankResults: a.blank_results_json,
          options: q.options_json || null,
          correctIndex: q.correct_index,
          acceptedAnswers: q.accepted_answers_json || null,
          acceptedBlanks: q.blanks_json || null,
          correct: a.is_correct,
          needsReview: a.needs_review,
          maxMarks: Number(a.max_marks || 1),
          awardedMarks: a.awarded_marks != null ? Number(a.awarded_marks) : null,
          teacherComment: a.teacher_comment || '',
          seconds: a.seconds_spent,
          attachment: ia ? {
            id: ia.id,
            status: ia.status,
            deleteReason: ia.delete_reason,
            deletedAt: ia.deleted_at,
          } : null,
        };
      });

      return res.status(200).json({
        attempt: {
          id: att.id,
          assignmentId: att.assignment_id,
          examTitle: att.test_assignments?.title_override || att.test_assignments?.tests?.title || 'Test',
          markingStatus: att.test_assignments?.marking_status || 'open',
          markingCompletedAt: att.test_assignments?.marking_completed_at || null,
          className: att.classes?.name || '',
          classCode: att.classes?.class_code || '',
          student: att.students?.name || 'Student',
          rollNo: att.students?.roll_no || '',
          attemptNumber: att.attempt_number,
          status: att.status,
          startedAt: att.started_at,
          lastActivityAt: att.last_activity_at,
          lastHeartbeatAt: att.last_heartbeat_at,
          lastCheckedAt: att.last_checked_at,
          finishedAt: att.finished_at,
          durationSeconds: att.duration_seconds,
          score: Number(att.score || 0),
          totalMarks: Number(att.total_marks || att.total_questions || 0),
          totalQuestions: att.total_questions,
          answered: att.answered_count,
          percent: att.percent,
          pendingReviewCount: att.pending_review_count,
          pendingMarks: Number(att.pending_marks || 0),
          gradedStatus: att.graded_status,
          rewards: { xp: att.xp || 0, badges: att.badges_json || [] },
          lessons: att.lessons_json || [],
          perTopic: att.per_topic_json || [],
          tabSwitchCount: att.tab_switch_count,
          siteCloseCount: att.site_close_count,
          autoSubmitted: att.auto_submitted,
          excludeFromLeaderboard: att.exclude_from_leaderboard,
          answers: mappedAnswers,
          activityLogs: (logs || []).map((l) => ({
            id: l.id,
            type: l.event_type,
            sectionTitle: l.section_title,
            awaySeconds: l.away_seconds,
            source: l.source,
            syncedFromOffline: l.synced_from_offline,
            clientTs: l.client_ts,
            serverTs: l.server_ts,
          })),
        },
        rubrics,
      });
    }

    if (req.method !== 'POST') return res.status(405).json({ error: 'Method not allowed' });

    if (action === 'gradeAttempt') {
      const { data, error } = await sb.rpc('teacher_grade_attempt', {
        p_attempt_id: b.attemptId,
        p_grades: b.grades || [],
      });
      if (error) return res.status(400).json({ error: error.message });
      return res.status(200).json({ ok: true, attempt: data });
    }

    if (action === 'toggleLeaderboard') {
      const { error } = await sb.from('test_attempts')
        .update({ exclude_from_leaderboard: Boolean(b.exclude) })
        .eq('id', b.attemptId).eq('teacher_id', user.id);
      if (error) return res.status(400).json({ error: error.message });
      return res.status(200).json({ ok: true });
    }

    if (action === 'deleteAttempt') {
      const { data: activeFiles } = await sb.from('image_attachments')
        .select('storage_backend, storage_key')
        .eq('attempt_id', b.attemptId).eq('teacher_id', user.id).eq('status', 'active');
      if (activeFiles?.length) {
        await deleteStoredObjects(activeFiles.map((f) => ({ storageBackend: f.storage_backend, storageKey: f.storage_key })));
      }
      const { error } = await sb.from('test_attempts')
        .delete().eq('id', b.attemptId).eq('teacher_id', user.id);
      if (error) return res.status(400).json({ error: error.message });
      return res.status(200).json({ ok: true });
    }

    return res.status(400).json({ error: 'Unknown attempts action' });
  } catch (e) {
    return res.status(e.status || 500).json({ error: String(e.message || e) });
  }
}

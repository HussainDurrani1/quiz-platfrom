// Teacher Tests, Question Bank, Class Assignments & Grading Completion API
import { parseBody, requireTeacher } from '../lib/supabase.js';
import { deleteStoredObjects } from '../lib/attachments.js';

function mapDbQuestionToBuilder(q) {
  return {
    id: q.id,
    type: q.q_type || 'mcq',
    prompt: q.prompt || '',
    image: q.image_url || '',
    audio: q.audio_url || '',
    options: q.options_json || [],
    correctIndex: q.correct_index ?? 0,
    acceptedAnswers: q.accepted_answers_json || [],
    blanks: q.blanks_json || [],
    caseSensitive: Boolean(q.case_sensitive),
    maxMarks: Math.max(1, Number(q.max_marks) || 1),
    minWords: Math.max(0, Number(q.min_words) || 0),
    rubric: q.rubric || '',
    sampleAnswer: q.sample_answer || '',
    explanation: q.explanation || '',
    allowAttachment: Boolean(q.allow_attachment),
    subject: q.subject || '',
    tag: q.tag || '',
    lang: q.lang || 'en',
  };
}

export default async function handler(req, res) {
  try {
    const { sb, user } = await requireTeacher(req);
    const b = req.method === 'POST' ? parseBody(req) : {};
    const action = req.query?.action || b.action || 'list';

    if (req.method === 'GET' && action === 'list') {
      const [{ data: tests, error: tErr }, { data: questions }, { data: assignments }] = await Promise.all([
        sb.from('tests').select('*').eq('teacher_id', user.id).order('updated_at', { ascending: false }),
        sb.from('questions').select('test_id, max_marks, in_bank').eq('teacher_id', user.id),
        sb.from('test_assignments').select('id, test_id, class_id, marking_status, active, classes(name, class_code)').eq('teacher_id', user.id),
      ]);
      if (tErr) return res.status(500).json({ error: tErr.message });

      const qCounts = new Map();
      const qMarks = new Map();
      let bankCount = 0;
      for (const q of (questions || [])) {
        if (q.in_bank) { bankCount++; continue; }
        if (!q.test_id) continue;
        qCounts.set(q.test_id, (qCounts.get(q.test_id) || 0) + 1);
        qMarks.set(q.test_id, (qMarks.get(q.test_id) || 0) + Math.max(1, Number(q.max_marks) || 1));
      }

      const assignMap = new Map();
      for (const a of (assignments || [])) {
        if (!assignMap.has(a.test_id)) assignMap.set(a.test_id, []);
        assignMap.get(a.test_id).push({
          assignmentId: a.id,
          classId: a.class_id,
          className: a.classes?.name || '',
          classCode: a.classes?.class_code || '',
          markingStatus: a.marking_status,
          active: a.active,
        });
      }

      return res.status(200).json({
        tests: (tests || []).map((t) => ({
          id: t.id,
          legacySlug: t.legacy_slug,
          title: t.title,
          subject: t.subject,
          grade: t.grade,
          description: t.description,
          settings: t.settings_json || {},
          topicCount: Array.isArray(t.sections_json) ? t.sections_json.length : 0,
          questionCount: qCounts.get(t.id) || 0,
          totalMarks: qMarks.get(t.id) || 0,
          assignments: assignMap.get(t.id) || [],
          updatedAt: t.updated_at,
        })),
        bankCount,
      });
    }

    if (req.method === 'GET' && action === 'detail') {
      const testId = String(req.query?.testId || '');
      if (!testId) return res.status(400).json({ error: 'testId is required' });

      const [{ data: t, error: tErr }, { data: qs }] = await Promise.all([
        sb.from('tests').select('*').eq('id', testId).eq('teacher_id', user.id).single(),
        sb.from('questions').select('*').eq('test_id', testId).eq('in_bank', false).eq('teacher_id', user.id)
          .order('section_index', { ascending: true }).order('order_index', { ascending: true }),
      ]);
      if (tErr || !t) return res.status(404).json({ error: 'Test not found' });

      const bySection = new Map();
      for (const q of (qs || [])) {
        if (!bySection.has(q.section_index)) bySection.set(q.section_index, []);
        bySection.get(q.section_index).push(mapDbQuestionToBuilder(q));
      }

      const sections = Array.isArray(t.sections_json) ? t.sections_json : [];
      const topics = sections.map((sec, si) => ({
        id: sec.id || `section-${si + 1}`,
        title: sec.title || `Section ${si + 1}`,
        lang: sec.lang === 'ur' ? 'ur' : 'en',
        lesson: sec.lesson || '',
        quickCheck: sec.quickCheck || [],
        questions: bySection.get(si) || [],
      }));

      return res.status(200).json({
        test: {
          id: t.id,
          legacySlug: t.legacy_slug,
          title: t.title,
          subject: t.subject,
          grade: t.grade,
          description: t.description,
          settings: t.settings_json || {},
          topics,
        },
      });
    }

    if (req.method === 'GET' && action === 'bank') {
      const { data: qs, error } = await sb.from('questions')
        .select('*').eq('teacher_id', user.id).eq('in_bank', true)
        .order('created_at', { ascending: false });
      if (error) return res.status(500).json({ error: error.message });
      return res.status(200).json({ questions: (qs || []).map(mapDbQuestionToBuilder) });
    }

    if (req.method !== 'POST') return res.status(405).json({ error: 'Method not allowed' });

    if (action === 'saveTest') {
      const t = b.test || {};
      const topics = Array.isArray(t.topics) ? t.topics : [];
      if (!String(t.title || '').trim()) return res.status(400).json({ error: 'Test title is required' });
      if (!topics.length) return res.status(400).json({ error: 'At least 1 section is required' });
      for (let i = 0; i < topics.length; i++) {
        if (!String(topics[i].title || '').trim()) return res.status(400).json({ error: `Section ${i + 1} title is required` });
        if (!Array.isArray(topics[i].questions) || !topics[i].questions.length) {
          return res.status(400).json({ error: `Section ${i + 1} needs at least 1 question` });
        }
      }

      const { data, error } = await sb.rpc('teacher_upsert_test', {
        p_test_id: t.id || null,
        p_title: String(t.title).trim(),
        p_subject: String(t.subject || '').trim(),
        p_grade: String(t.grade ?? '').trim(),
        p_description: String(t.description || '').trim(),
        p_settings: t.settings || {},
        p_topics: topics,
      });
      if (error) return res.status(400).json({ error: error.message });

      // Optionally assign to selected classes when saving
      if (Array.isArray(b.assignClassIds) && b.assignClassIds.length && data?.id) {
        for (const cid of b.assignClassIds) {
          await sb.from('test_assignments').upsert({
            teacher_id: user.id,
            test_id: data.id,
            class_id: cid,
            show_leaderboard: t.settings?.showLeaderboard !== false,
            active: true,
          }, { onConflict: 'test_id,class_id' });
        }
      }
      return res.status(200).json({ ok: true, id: data.id });
    }

    if (action === 'deleteTest') {
      const testId = String(b.testId || '');
      if (!testId) return res.status(400).json({ error: 'testId is required' });

      // Clean up active R2 / local attachment files for any attempts under this test first
      const { data: attempts } = await sb.from('test_attempts')
        .select('id').eq('test_id', testId).eq('teacher_id', user.id);
      const attemptIds = (attempts || []).map((a) => a.id);
      if (attemptIds.length) {
        const { data: activeImgs } = await sb.from('image_attachments')
          .select('storage_backend, storage_key')
          .in('attempt_id', attemptIds).eq('teacher_id', user.id).eq('status', 'active');
        if (activeImgs?.length) {
          await deleteStoredObjects(activeImgs.map((x) => ({ storageBackend: x.storage_backend, storageKey: x.storage_key })));
        }
        await sb.from('image_attachments').delete().in('attempt_id', attemptIds).eq('teacher_id', user.id);
        await sb.from('activity_logs').delete().in('attempt_id', attemptIds).eq('teacher_id', user.id);
        await sb.from('answers').delete().in('attempt_id', attemptIds).eq('teacher_id', user.id);
        await sb.from('test_attempts').delete().in('id', attemptIds).eq('teacher_id', user.id);
      }

      await sb.from('test_assignments').delete().eq('test_id', testId).eq('teacher_id', user.id);
      await sb.from('questions').delete().eq('test_id', testId).eq('teacher_id', user.id).eq('in_bank', false);
      const { error } = await sb.from('tests').delete().eq('id', testId).eq('teacher_id', user.id);
      if (error) return res.status(400).json({ error: error.message });
      return res.status(200).json({ ok: true });
    }

    if (action === 'assign') {
      const testId = String(b.testId || '');
      const classId = String(b.classId || '');
      if (!testId || !classId) return res.status(400).json({ error: 'testId and classId are required' });

      if (b.remove) {
        const { error } = await sb.from('test_assignments').delete()
          .eq('test_id', testId).eq('class_id', classId).eq('teacher_id', user.id);
        if (error) return res.status(400).json({ error: error.message });
        return res.status(200).json({ ok: true });
      }

      const payload = {
        teacher_id: user.id,
        test_id: testId,
        class_id: classId,
        title_override: b.titleOverride ? String(b.titleOverride).trim() : null,
        due_at: b.dueAt || null,
        feedback_mode: b.feedbackMode || null,
        show_leaderboard: b.showLeaderboard !== false,
        active: b.active !== false,
      };
      const { data, error } = await sb.from('test_assignments')
        .upsert(payload, { onConflict: 'test_id,class_id' })
        .select('*').single();
      if (error) return res.status(400).json({ error: error.message });
      return res.status(200).json({ ok: true, assignment: data });
    }

    if (action === 'finalizeGrading') {
      const assignmentId = String(b.assignmentId || '');
      if (!assignmentId) return res.status(400).json({ error: 'assignmentId is required' });
      const { data, error } = await sb.rpc('teacher_finalize_grading', { p_assignment_id: assignmentId });
      if (error) return res.status(400).json({ error: error.message });
      const deletedObjects = Array.isArray(data?.deletedObjects) ? data.deletedObjects : [];
      if (deletedObjects.length) {
        await deleteStoredObjects(deletedObjects);
      }
      return res.status(200).json({ ok: true, deletedCount: deletedObjects.length });
    }

    if (action === 'reopenGrading') {
      const assignmentId = String(b.assignmentId || '');
      const { error } = await sb.from('test_assignments')
        .update({ marking_status: 'grading_in_progress' })
        .eq('id', assignmentId).eq('teacher_id', user.id);
      if (error) return res.status(400).json({ error: error.message });
      return res.status(200).json({ ok: true });
    }

    if (action === 'addBank') {
      const q = b.question || {};
      const type = ['short', 'blanks', 'writing'].includes(q.type) ? q.type : 'mcq';
      if (!String(q.prompt || '').trim()) return res.status(400).json({ error: 'Prompt is required' });
      const { error } = await sb.from('questions').insert({
        teacher_id: user.id,
        test_id: null,
        in_bank: true,
        subject: String(q.subject || 'General').trim(),
        tag: String(q.tag || '').trim(),
        lang: q.lang === 'ur' ? 'ur' : 'en',
        q_type: type,
        prompt: String(q.prompt).trim(),
        image_url: String(q.image || '').trim(),
        audio_url: String(q.audio || '').trim(),
        options_json: type === 'mcq' ? (q.options || []) : [],
        correct_index: type === 'mcq' ? Number(q.correctIndex || 0) : null,
        accepted_answers_json: type === 'short' ? (q.acceptedAnswers || []) : [],
        blanks_json: type === 'blanks' ? (q.blanks || []) : [],
        case_sensitive: Boolean(q.caseSensitive),
        max_marks: Math.max(1, Number(q.maxMarks) || (type === 'writing' ? 5 : 1)),
        min_words: Math.max(0, Number(q.minWords) || 0),
        rubric: String(q.rubric || '').trim(),
        sample_answer: String(q.sampleAnswer || '').trim(),
        explanation: String(q.explanation || '').trim(),
        allow_attachment: Boolean(q.allowAttachment),
      });
      if (error) return res.status(400).json({ error: error.message });
      const { data: list } = await sb.from('questions').select('*').eq('teacher_id', user.id).eq('in_bank', true).order('created_at', { ascending: false });
      return res.status(200).json({ ok: true, questions: (list || []).map(mapDbQuestionToBuilder) });
    }

    if (action === 'deleteBank') {
      const { error } = await sb.from('questions').delete().eq('id', b.id).eq('teacher_id', user.id).eq('in_bank', true);
      if (error) return res.status(400).json({ error: error.message });
      const { data: list } = await sb.from('questions').select('*').eq('teacher_id', user.id).eq('in_bank', true).order('created_at', { ascending: false });
      return res.status(200).json({ ok: true, questions: (list || []).map(mapDbQuestionToBuilder) });
    }

    return res.status(400).json({ error: 'Unknown tests action' });
  } catch (e) {
    return res.status(e.status || 500).json({ error: String(e.message || e) });
  }
}

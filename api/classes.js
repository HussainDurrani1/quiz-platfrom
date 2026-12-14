// Teacher Classes & Private Student Roster API (strict tenant RLS + RPCs)
import { parseBody, requireTeacher } from '../lib/supabase.js';

export default async function handler(req, res) {
  try {
    const { sb, user } = await requireTeacher(req);
    const b = req.method === 'POST' ? parseBody(req) : {};
    const action = req.query?.action || b.action || 'list';

    if (req.method === 'GET' && action === 'list') {
      const [{ data: classes, error: cErr }, { data: memberships }, { data: assignments }] = await Promise.all([
        sb.from('classes').select('*').eq('teacher_id', user.id).order('created_at', { ascending: false }),
        sb.from('class_memberships').select('id, class_id, active').eq('teacher_id', user.id),
        sb.from('test_assignments').select('id, class_id, test_id, marking_status, active').eq('teacher_id', user.id),
      ]);
      if (cErr) return res.status(500).json({ error: cErr.message });

      const stuCounts = new Map();
      for (const m of (memberships || [])) {
        if (m.active) stuCounts.set(m.class_id, (stuCounts.get(m.class_id) || 0) + 1);
      }
      const assignCounts = new Map();
      for (const a of (assignments || [])) {
        if (a.active) assignCounts.set(a.class_id, (assignCounts.get(a.class_id) || 0) + 1);
      }

      return res.status(200).json({
        classes: (classes || []).map((c) => ({
          ...c,
          studentCount: stuCounts.get(c.id) || 0,
          assignmentCount: assignCounts.get(c.id) || 0,
        })),
      });
    }

    if (req.method === 'GET' && action === 'detail') {
      const classId = String(req.query?.classId || '');
      if (!classId) return res.status(400).json({ error: 'classId is required' });

      const [{ data: cls, error: cErr }, { data: members }, { data: assigns }, { data: attempts }] = await Promise.all([
        sb.from('classes').select('*').eq('id', classId).eq('teacher_id', user.id).single(),
        sb.from('class_memberships')
          .select('id, student_id, active, created_at, students(id, name, roll_no)')
          .eq('class_id', classId).eq('teacher_id', user.id)
          .order('created_at', { ascending: true }),
        sb.from('test_assignments')
          .select('id, test_id, title_override, due_at, feedback_mode, show_leaderboard, marking_status, marking_completed_at, active, created_at, tests(id, title, subject, grade)')
          .eq('class_id', classId).eq('teacher_id', user.id)
          .order('created_at', { ascending: false }),
        sb.from('test_attempts')
          .select('id, assignment_id, student_id, score, total_marks, percent, xp, duration_seconds, answered_count, exclude_from_leaderboard, status, finished_at, last_checked_at, students(name, roll_no)')
          .eq('class_id', classId).eq('teacher_id', user.id).eq('exclude_from_leaderboard', false),
      ]);
      if (cErr || !cls) return res.status(404).json({ error: 'Class not found' });

      // Compute class leaderboard from attempts
      const bestPerStuAssign = new Map();
      for (const a of (attempts || [])) {
        if ((a.answered_count || 0) <= 0) continue;
        const k = `${a.student_id}:${a.assignment_id}`;
        const prev = bestPerStuAssign.get(k);
        if (!prev || (a.percent || 0) > (prev.percent || 0) || ((a.percent || 0) === (prev.percent || 0) && (a.xp || 0) > (prev.xp || 0))) {
          bestPerStuAssign.set(k, a);
        }
      }
      const lbMap = new Map();
      for (const a of bestPerStuAssign.values()) {
        let r = lbMap.get(a.student_id);
        if (!r) {
          r = {
            studentId: a.student_id,
            student: a.students?.name || 'Student',
            rollNo: a.students?.roll_no || '',
            testsCount: 0,
            score: 0,
            totalMarks: 0,
            xp: 0,
            durationSeconds: 0,
          };
          lbMap.set(a.student_id, r);
        }
        r.testsCount += 1;
        r.score += Number(a.score || 0);
        r.totalMarks += Number(a.total_marks || 0);
        r.xp += Number(a.xp || 0);
        r.durationSeconds += Number(a.duration_seconds || 0);
      }
      const leaderboard = [...lbMap.values()]
        .map((r) => ({ ...r, percent: r.totalMarks > 0 ? Math.round((r.score / r.totalMarks) * 100) : 0 }))
        .sort((x, y) => y.xp - x.xp || y.percent - x.percent || x.durationSeconds - y.durationSeconds)
        .map((r, i) => ({ ...r, rank: i + 1 }));

      return res.status(200).json({
        class: cls,
        students: (members || []).map((m) => ({
          membershipId: m.id,
          studentId: m.student_id,
          name: m.students?.name || '',
          rollNo: m.students?.roll_no || '',
          active: m.active,
          createdAt: m.created_at,
        })),
        assignments: (assigns || []).map((a) => ({
          id: a.id,
          testId: a.test_id,
          title: a.title_override || a.tests?.title || 'Test',
          subject: a.tests?.subject || '',
          grade: a.tests?.grade || '',
          dueAt: a.due_at,
          feedbackMode: a.feedback_mode,
          showLeaderboard: a.show_leaderboard,
          markingStatus: a.marking_status,
          markingCompletedAt: a.marking_completed_at,
          active: a.active,
        })),
        leaderboard,
      });
    }

    if (req.method !== 'POST') return res.status(405).json({ error: 'Method not allowed' });

    if (action === 'createClass') {
      const { data, error } = await sb.rpc('teacher_create_class', {
        p_name: String(b.name || '').trim(),
        p_subject: String(b.subject || '').trim(),
        p_grade: String(b.grade || '').trim(),
        p_show_leaderboard: b.showLeaderboard !== false,
      });
      if (error) return res.status(400).json({ error: error.message });
      return res.status(200).json({ ok: true, class: data });
    }

    if (action === 'updateClass') {
      const classId = String(b.classId || '');
      const patch = {};
      if (b.name !== undefined) patch.name = String(b.name).trim();
      if (b.subject !== undefined) patch.subject = String(b.subject).trim();
      if (b.grade !== undefined) patch.grade = String(b.grade).trim();
      if (b.showLeaderboard !== undefined) patch.show_leaderboard = Boolean(b.showLeaderboard);
      if (b.codeActive !== undefined) patch.code_active = Boolean(b.codeActive);
      if (b.archived !== undefined) patch.archived = Boolean(b.archived);
      const { data, error } = await sb.from('classes').update(patch).eq('id', classId).eq('teacher_id', user.id).select('*').single();
      if (error) return res.status(400).json({ error: error.message });
      return res.status(200).json({ ok: true, class: data });
    }

    if (action === 'rotateCode') {
      const { data, error } = await sb.rpc('teacher_rotate_class_code', { p_class_id: b.classId });
      if (error) return res.status(400).json({ error: error.message });
      return res.status(200).json({ ok: true, class: data });
    }

    if (action === 'deleteClass') {
      const { error } = await sb.from('classes').delete().eq('id', b.classId).eq('teacher_id', user.id);
      if (error) return res.status(400).json({ error: error.message });
      return res.status(200).json({ ok: true });
    }

    if (action === 'addStudent') {
      const { data, error } = await sb.rpc('teacher_create_student', {
        p_class_id: b.classId,
        p_name: String(b.name || '').trim(),
        p_roll_no: String(b.rollNo || '').trim(),
        p_password: String(b.password || ''),
      });
      if (error) return res.status(400).json({ error: error.message });
      return res.status(200).json({ ok: true, student: data });
    }

    if (action === 'bulkAddStudents') {
      const list = Array.isArray(b.students) ? b.students : [];
      const created = [];
      const errors = [];
      for (const row of list) {
        const { data, error } = await sb.rpc('teacher_create_student', {
          p_class_id: b.classId,
          p_name: String(row.name || '').trim(),
          p_roll_no: String(row.rollNo || '').trim(),
          p_password: String(row.password || ''),
        });
        if (error) errors.push(`${row.name || '?'}: ${error.message}`);
        else created.push(data);
      }
      return res.status(200).json({ ok: true, created, errors });
    }

    if (action === 'updateStudent') {
      const { data, error } = await sb.rpc('teacher_update_student', {
        p_membership_id: b.membershipId,
        p_name: b.name !== undefined ? String(b.name).trim() : null,
        p_roll_no: b.rollNo !== undefined ? String(b.rollNo).trim() : null,
        p_new_password: b.newPassword ? String(b.newPassword) : null,
        p_active: b.active !== undefined ? Boolean(b.active) : null,
      });
      if (error) return res.status(400).json({ error: error.message });
      return res.status(200).json({ ok: true, student: data });
    }

    if (action === 'removeStudent') {
      const { data: mem } = await sb.from('class_memberships')
        .select('student_id')
        .eq('id', b.membershipId).eq('teacher_id', user.id).single();
      const { error } = await sb.from('class_memberships')
        .delete().eq('id', b.membershipId).eq('teacher_id', user.id);
      if (error) return res.status(400).json({ error: error.message });
      if (mem?.student_id) {
        const { count } = await sb.from('class_memberships')
          .select('id', { count: 'exact', head: true })
          .eq('student_id', mem.student_id);
        if ((count || 0) === 0) {
          await sb.from('students').delete().eq('id', mem.student_id).eq('teacher_id', user.id);
        }
      }
      return res.status(200).json({ ok: true });
    }

    return res.status(400).json({ error: 'Unknown classes action' });
  } catch (e) {
    return res.status(e.status || 500).json({ error: String(e.message || e) });
  }
}

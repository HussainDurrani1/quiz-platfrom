// Multi-teacher Authentication & Founding Workspace Seed/Migration API
import fs from 'node:fs';
import path from 'node:path';
import { sbAnon, sbTeacher, parseBody, requireTeacher } from '../lib/supabase.js';
import { attachmentMode } from '../lib/attachments.js';
import { getJSON, listKeys } from '../lib/store.js';

function loadLocalSeeds() {
  const dir = path.join(process.cwd(), 'seed');
  if (!fs.existsSync(dir)) return [];
  return fs.readdirSync(dir)
    .filter((f) => f.endsWith('.json'))
    .sort()
    .map((f) => {
      try { return JSON.parse(fs.readFileSync(path.join(dir, f), 'utf8')); }
      catch { return null; }
    })
    .filter(Boolean);
}

async function seedFoundingTeacherIfNeeded(sb, teacher) {
  if (!teacher?.is_founding) return 0;

  const [{ count: testCount }, { count: classCount }] = await Promise.all([
    sb.from('tests').select('id', { count: 'exact', head: true }).eq('teacher_id', teacher.id),
    sb.from('classes').select('id', { count: 'exact', head: true }).eq('teacher_id', teacher.id),
  ]);

  if ((testCount || 0) > 0 || (classCount || 0) > 0) return 0;

  // Ensure a default class exists
  let { data: classes } = await sb
    .from('classes')
    .select('id, class_code')
    .eq('teacher_id', teacher.id)
    .order('created_at', { ascending: true })
    .limit(1);

  let classId = classes?.[0]?.id;
  if (!classId) {
    const { data: createdClass, error: cErr } = await sb.rpc('teacher_create_class', {
      p_name: 'Home Tutoring — Main Class',
      p_subject: 'English, Maths & Science',
      p_grade: 'Grades 4–7',
      p_show_leaderboard: true,
    });
    if (cErr) throw new Error(cErr.message);
    classId = createdClass.id;
  }

  const seeds = loadLocalSeeds();
  let seededCount = 0;
  for (const s of seeds) {
    const { data: testRes, error: tErr } = await sb.rpc('teacher_upsert_test', {
      p_test_id: null,
      p_title: s.title || s.id,
      p_subject: s.subject || '',
      p_grade: String(s.grade ?? ''),
      p_description: s.description || '',
      p_settings: s.settings || {},
      p_topics: s.topics || [],
    });
    if (tErr || !testRes?.id) continue;
    await sb.rpc('teacher_set_test_legacy_slug', { p_test_id: testRes.id, p_legacy_slug: s.id });
    await sb.from('test_assignments').insert({
      teacher_id: teacher.id,
      test_id: testRes.id,
      class_id: classId,
      show_leaderboard: s.settings?.showLeaderboard !== false,
    });
    seededCount++;
  }
  return seededCount;
}

async function ensureTeacher(sb, displayName = null, schoolName = null) {
  const { data: teacher, error } = await sb.rpc('teacher_ensure_profile', {
    p_display_name: displayName,
    p_school_name: schoolName,
  });
  if (error) throw new Error(error.message);
  const seededCount = await seedFoundingTeacherIfNeeded(sb, teacher);
  return { teacher, seededCount };
}

export default async function handler(req, res) {
  try {
    const b = req.method === 'POST' ? parseBody(req) : {};
    const action = req.query?.action || b.action || 'me';

    if (action === 'signup' && req.method === 'POST') {
      const email = String(b.email || '').trim().toLowerCase();
      const password = String(b.password || '');
      const displayName = String(b.displayName || '').trim() || email.split('@')[0] || 'Teacher';
      const schoolName = String(b.schoolName || '').trim();
      if (!email || password.length < 6) {
        return res.status(400).json({ error: 'Valid email and password (min 6 characters) are required.' });
      }
      const { data, error } = await sbAnon().auth.signUp({
        email,
        password,
        options: { data: { display_name: displayName, school_name: schoolName } },
      });
      if (error) return res.status(400).json({ error: error.message });
      if (!data.session) {
        return res.status(200).json({
          ok: true,
          needsEmailConfirm: true,
          message: 'Account created! Please check your email to confirm, then log in.',
        });
      }
      const { teacher, seededCount } = await ensureTeacher(sbTeacher(data.session.access_token), displayName, schoolName);
      return res.status(200).json({
        ok: true,
        session: {
          accessToken: data.session.access_token,
          refreshToken: data.session.refresh_token,
          expiresAt: data.session.expires_at,
        },
        teacher,
        seededCount,
        attachmentMode: attachmentMode(),
      });
    }

    if (action === 'login' && req.method === 'POST') {
      const email = String(b.email || '').trim().toLowerCase();
      const password = String(b.password || '');
      if (!email || !password) return res.status(400).json({ error: 'Email and password are required.' });
      const { data, error } = await sbAnon().auth.signInWithPassword({ email, password });
      if (error || !data.session) return res.status(401).json({ error: error?.message || 'Invalid email or password.' });
      const { teacher, seededCount } = await ensureTeacher(sbTeacher(data.session.access_token));
      return res.status(200).json({
        ok: true,
        session: {
          accessToken: data.session.access_token,
          refreshToken: data.session.refresh_token,
          expiresAt: data.session.expires_at,
        },
        teacher,
        seededCount,
        attachmentMode: attachmentMode(),
      });
    }

    if (action === 'refresh' && req.method === 'POST') {
      const refreshToken = String(b.refreshToken || '');
      if (!refreshToken) return res.status(401).json({ error: 'Missing refresh token' });
      const { data, error } = await sbAnon().auth.refreshSession({ refresh_token: refreshToken });
      if (error || !data.session) return res.status(401).json({ error: 'Session expired. Please log in again.' });
      return res.status(200).json({
        ok: true,
        session: {
          accessToken: data.session.access_token,
          refreshToken: data.session.refresh_token,
          expiresAt: data.session.expires_at,
        },
      });
    }

    if (action === 'resetPassword' && req.method === 'POST') {
      const email = String(b.email || '').trim().toLowerCase();
      if (!email) return res.status(400).json({ error: 'Email is required.' });
      const { error } = await sbAnon().auth.resetPasswordForEmail(email);
      if (error) return res.status(400).json({ error: error.message });
      return res.status(200).json({ ok: true });
    }

    if (action === 'me') {
      const { sb } = await requireTeacher(req);
      const { teacher, seededCount } = await ensureTeacher(sb);
      return res.status(200).json({ teacher, seededCount, attachmentMode: attachmentMode() });
    }

    if (action === 'updateProfile' && req.method === 'POST') {
      const { sb } = await requireTeacher(req);
      const { data: teacher, error } = await sb.rpc('teacher_ensure_profile', {
        p_display_name: String(b.displayName || '').trim() || null,
        p_school_name: b.schoolName != null ? String(b.schoolName).trim() : null,
      });
      if (error) return res.status(400).json({ error: error.message });
      return res.status(200).json({ ok: true, teacher });
    }

    // One-click import of legacy Vercel Blob exams, bank & attempts for the founding teacher
    if (action === 'importLegacyBlob' && req.method === 'POST') {
      const { sb, user } = await requireTeacher(req);
      const { teacher } = await ensureTeacher(sb);
      if (!teacher.is_founding) {
        return res.status(403).json({ error: 'Legacy migration is only available for the founding account.' });
      }

      let { data: classes } = await sb
        .from('classes')
        .select('id')
        .eq('teacher_id', user.id)
        .order('created_at', { ascending: true })
        .limit(1);
      const classId = classes?.[0]?.id;
      if (!classId) return res.status(400).json({ error: 'Create a class first.' });

      const { data: existingTests } = await sb.from('tests').select('id, legacy_slug').eq('teacher_id', user.id);
      const slugToTestId = new Map((existingTests || []).filter((t) => t.legacy_slug).map((t) => [t.legacy_slug, t.id]));

      // 1. Custom exams from Blob
      let examsImported = 0;
      const examKeys = (await listKeys('exams/')).filter((k) => k.endsWith('.json') && !k.endsWith('.deleted.json'));
      for (const k of examKeys) {
        const ex = await getJSON(k);
        if (!ex?.id || slugToTestId.has(ex.id)) continue;
        const { data: resTest } = await sb.rpc('teacher_upsert_test', {
          p_test_id: null,
          p_title: ex.title || ex.id,
          p_subject: ex.subject || '',
          p_grade: String(ex.grade ?? ''),
          p_description: ex.description || '',
          p_settings: ex.settings || {},
          p_topics: ex.topics || [],
        });
        if (resTest?.id) {
          await sb.rpc('teacher_set_test_legacy_slug', { p_test_id: resTest.id, p_legacy_slug: ex.id });
          slugToTestId.set(ex.id, resTest.id);
          await sb.from('test_assignments').upsert({
            teacher_id: user.id,
            test_id: resTest.id,
            class_id: classId,
            show_leaderboard: ex.settings?.showLeaderboard !== false,
          }, { onConflict: 'test_id,class_id' });
          examsImported++;
        }
      }

      // Ensure assignments map
      const { data: assigns } = await sb.from('test_assignments').select('id, test_id').eq('class_id', classId);
      const testToAssignId = new Map((assigns || []).map((a) => [a.test_id, a.id]));

      // 2. Question Bank from Blob
      let bankImported = 0;
      const bankDoc = await getJSON('bank/questions.json');
      const bankList = Array.isArray(bankDoc?.questions) ? bankDoc.questions : [];
      for (const q of bankList) {
        if (!q?.prompt) continue;
        const { error: bErr } = await sb.from('questions').insert({
          teacher_id: user.id,
          test_id: null,
          in_bank: true,
          subject: q.subject || 'General',
          tag: q.tag || '',
          lang: q.lang === 'ur' ? 'ur' : 'en',
          q_type: ['short', 'blanks', 'writing'].includes(q.type) ? q.type : 'mcq',
          prompt: q.prompt,
          image_url: q.image || '',
          audio_url: q.audio || '',
          options_json: q.options || [],
          correct_index: Number.isInteger(q.correctIndex) ? q.correctIndex : null,
          accepted_answers_json: q.acceptedAnswers || [],
          blanks_json: q.blanks || [],
          case_sensitive: Boolean(q.caseSensitive),
          max_marks: Math.max(1, Number(q.maxMarks) || 1),
          min_words: Math.max(0, Number(q.minWords) || 0),
          rubric: q.rubric || '',
          explanation: q.explanation || '',
        });
        if (!bErr) bankImported++;
      }

      // 3. Attempts from Blob
      let attemptsImported = 0;
      const attemptKeys = (await listKeys('attempts/')).filter((k) => k.endsWith('.json'));
      for (const ak of attemptKeys) {
        const a = await getJSON(ak);
        if (!a?.examId) continue;
        const tid = slugToTestId.get(a.examId);
        const aid = tid ? testToAssignId.get(tid) : null;
        if (!tid || !aid) continue;
        const { data: imp } = await sb.rpc('teacher_import_legacy_attempt', {
          p_class_id: classId,
          p_assignment_id: aid,
          p_test_id: tid,
          p_student_name: a.student || 'Student',
          p_legacy_key: ak,
          p_attempt: a,
        });
        if (imp?.imported) attemptsImported++;
      }

      return res.status(200).json({ ok: true, examsImported, bankImported, attemptsImported });
    }

    return res.status(400).json({ error: 'Unknown auth action' });
  } catch (e) {
    return res.status(e.status || 500).json({ error: String(e.message || e) });
  }
}

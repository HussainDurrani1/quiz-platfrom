// Teacher/admin API. Every call needs header x-admin-password matching
// env ADMIN_PASSWORD. Actions via ?action= or body.action.
import { allExams, examSummary, getExam, validateExam, computeRewards, invalidateExamCache, recomputeAttempt } from '../lib/exams.js';
import { putJSON, getJSON, listKeys, deleteKey, usingBlob, isVercel } from '../lib/store.js';

function storageWarning() {
  if (isVercel && !usingBlob) {
    return 'Vercel Blob storage is not connected (missing BLOB_STORE_ID / BLOB_READ_WRITE_TOKEN). Go to Vercel Project -> Storage -> Connect a Blob Store, then redeploy so student progress can be saved.';
  }
  return null;
}

function authed(req) {
  const pw = process.env.ADMIN_PASSWORD;
  return pw && req.headers['x-admin-password'] === pw;
}

export default async function handler(req, res) {
  try {
    const action = req.query.action || req.body?.action;
    if (action === 'login') {
      return authed(req) ? res.status(200).json({ ok: true })
        : res.status(401).json({ error: 'Wrong password' });
    }
    if (!authed(req)) return res.status(401).json({ error: 'Unauthorized' });

    if (action === 'attempts') {
      const keys = (await listKeys('attempts/')).filter((k) => k.endsWith('.json'));
      const settled = await Promise.allSettled(keys.map((k) => getJSON(k)));
      const docs = settled.map((r) => (r.status === 'fulfilled' ? r.value : null));
      const attempts = [];
      for (let i = 0; i < keys.length; i++) {
        const a = docs[i];
        const key = keys[i];
        if (!a) continue;
        const status = a.status || (a.finishedAt ? 'completed' : 'in_progress');
        if (req.query.exam && a.examId !== req.query.exam) continue;
        if (req.query.status && status !== req.query.status) continue;
        if (req.query.student && !a.student.toLowerCase().includes(req.query.student.toLowerCase())) continue;
        const { answers, ...summary } = a;
        attempts.push({
          ...summary,
          status,
          lastCheckedAt: a.lastCheckedAt || a.finishedAt || null,
          siteCloses: Array.isArray(a.siteCloses) ? a.siteCloses : [],
          tabSwitches: Array.isArray(a.tabSwitches) ? a.tabSwitches : [],
          rewards: a.rewards || computeRewards(a),
          excludeFromLeaderboard: Boolean(a.excludeFromLeaderboard),
          totalMarks: a.totalMarks || a.totalQuestions || 0,
          pendingReviewCount: a.pendingReviewCount || 0,
          pendingMarks: a.pendingMarks || 0,
          gradedStatus: a.gradedStatus || ((a.pendingReviewCount || 0) > 0 ? 'pending_review' : 'graded'),
          key,
        });
      }
      attempts.sort((x, y) => {
        const tx = x.lastCheckedAt || x.finishedAt || x.lastActivityAt || x.startedAt || '';
        const ty = y.lastCheckedAt || y.finishedAt || y.lastActivityAt || y.startedAt || '';
        return ty.localeCompare(tx);
      });
      return res.status(200).json({ attempts, storageWarning: storageWarning() });
    }

    if (action === 'attempt') {
      const a = await getJSON(req.query.key || '');
      if (!a) return res.status(404).json({ error: 'Attempt not found' });
      const exam = a.examId ? await getExam(a.examId) : null;
      const rubrics = {};
      (exam?.topics || []).forEach((t, ti) => {
        (t.questions || []).forEach((q, qi) => {
          if (q.rubric || q.sampleAnswer) {
            rubrics[`${ti}:${qi}`] = { rubric: q.rubric || '', sampleAnswer: q.sampleAnswer || '' };
          }
        });
      });
      return res.status(200).json({
        attempt: {
          ...a,
          status: a.status || (a.finishedAt ? 'completed' : 'in_progress'),
          lastCheckedAt: a.lastCheckedAt || a.finishedAt || null,
          siteCloses: Array.isArray(a.siteCloses) ? a.siteCloses : [],
          tabSwitches: Array.isArray(a.tabSwitches) ? a.tabSwitches : [],
          rewards: a.rewards || computeRewards(a),
          excludeFromLeaderboard: Boolean(a.excludeFromLeaderboard),
          totalMarks: a.totalMarks || a.totalQuestions || 0,
          pendingReviewCount: a.pendingReviewCount || 0,
          pendingMarks: a.pendingMarks || 0,
          gradedStatus: a.gradedStatus || ((a.pendingReviewCount || 0) > 0 ? 'pending_review' : 'graded'),
        },
        rubrics,
      });
    }

    if (action === 'gradeAttempt' && req.method === 'POST') {
      const key = String(req.body?.key || '');
      if (!key.startsWith('attempts/') || !key.endsWith('.json')) {
        return res.status(400).json({ error: 'Invalid attempt key' });
      }
      const attempt = await getJSON(key);
      if (!attempt) return res.status(404).json({ error: 'Attempt not found' });
      const exam = await getExam(attempt.examId);
      const grades = Array.isArray(req.body?.grades) ? req.body.grades : [];
      const gradeMap = new Map(grades.map((g) => [`${g.topicIndex}:${g.questionIndex}`, g]));

      attempt.answers = (attempt.answers || []).map((a) => {
        const g = gradeMap.get(`${a.topicIndex}:${a.questionIndex}`);
        if (!g) return a;
        const maxM = Math.max(1, Number(a.maxMarks) || 1);
        const awarded = g.awardedMarks === '' || g.awardedMarks == null
          ? a.awardedMarks
          : Math.max(0, Math.min(maxM, Number(g.awardedMarks)));
        const next = {
          ...a,
          maxMarks: maxM,
          awardedMarks: awarded,
          teacherComment: String(g.teacherComment ?? a.teacherComment ?? '').trim(),
          needsReview: awarded == null ? Boolean(a.needsReview) : false,
        };
        if (awarded != null) {
          next.correct = g.correct != null ? Boolean(g.correct) : (awarded >= maxM * 0.5);
        }
        return next;
      });

      attempt.gradedAt = new Date().toISOString();
      if (exam) recomputeAttempt(exam, attempt);
      await putJSON(key, attempt);
      return res.status(200).json({ ok: true, attempt });
    }

    if (action === 'toggleLeaderboardExclude' && req.method === 'POST') {
      const key = String(req.body?.key || '');
      if (!key.startsWith('attempts/') || !key.endsWith('.json')) {
        return res.status(400).json({ error: 'Invalid attempt key' });
      }
      const a = await getJSON(key);
      if (!a) return res.status(404).json({ error: 'Attempt not found' });
      a.excludeFromLeaderboard = Boolean(req.body?.exclude);
      await putJSON(key, a);
      return res.status(200).json({ ok: true, excludeFromLeaderboard: a.excludeFromLeaderboard });
    }

    if (action === 'deleteAttempt' && req.method === 'POST') {
      const key = String(req.body?.key || '');
      if (!key.startsWith('attempts/') || !key.endsWith('.json')) {
        return res.status(400).json({ error: 'Invalid attempt key' });
      }
      await deleteKey(key);
      return res.status(200).json({ ok: true });
    }

    if (action === 'exams') {
      const exams = await allExams();
      return res.status(200).json({ exams: exams.map(examSummary), storageWarning: storageWarning() });
    }

    if (action === 'exam') { // full exam incl. answers, for editing
      const exam = await getExam(req.query.id);
      if (!exam) return res.status(404).json({ error: 'Exam not found' });
      return res.status(200).json({ exam });
    }

    if (action === 'saveExam' && req.method === 'POST') {
      const exam = req.body.exam;
      const errs = validateExam(exam);
      if (errs.length) return res.status(400).json({ error: errs.join('; ') });
      await deleteKey(`exams/${exam.id}.deleted.json`);
      await putJSON(`exams/${exam.id}.json`, exam);
      invalidateExamCache(exam.id);
      return res.status(200).json({ ok: true, id: exam.id });
    }

    if (action === 'deleteExam' && req.method === 'POST') {
      const id = req.body.id;
      if (!id) return res.status(400).json({ error: 'id required' });
      await deleteKey(`exams/${id}.json`);
      await putJSON(`exams/${id}.deleted.json`, { deletedAt: new Date().toISOString() });
      invalidateExamCache(id);
      return res.status(200).json({ ok: true });
    }

    return res.status(400).json({ error: 'Unknown action' });
  } catch (e) {
    res.status(500).json({ error: String(e.message || e) });
  }
}

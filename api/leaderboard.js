// Public student leaderboard API.
// GET /api/leaderboard?examId=<optional>&period=all|week
import { allExams, computeRewards } from '../lib/exams.js';
import { getJSON, listKeys, slugify } from '../lib/store.js';

export default async function handler(req, res) {
  try {
    const examId = String(req.query?.examId || '').trim();
    const period = req.query?.period === 'week' ? 'week' : 'all';
    const weekCutoff = Date.now() - 7 * 24 * 60 * 60 * 1000;

    const [exams, keys] = await Promise.all([
      allExams(),
      listKeys('attempts/').then((ks) => ks.filter((k) => k.endsWith('.json'))),
    ]);
    const examMap = new Map(exams.map((e) => [e.id, e]));
    const visibleExams = exams
      .filter((e) => e.settings?.showLeaderboard !== false)
      .map((e) => ({ id: e.id, title: e.title, subject: e.subject || '', grade: e.grade ?? '' }));

    if (examId) {
      const target = examMap.get(examId);
      if (!target) return res.status(404).json({ error: 'Exam not found' });
      if (target.settings?.showLeaderboard === false) {
        return res.status(200).json({ enabled: false, exams: visibleExams, entries: [] });
      }
    }

    const docs = await Promise.all(keys.map((k) => getJSON(k)));
    const validAttempts = [];
    for (const a of docs) {
      if (!a || a.excludeFromLeaderboard) continue;
      const ex = examMap.get(a.examId);
      if (ex && ex.settings?.showLeaderboard === false) continue;
      if (examId && a.examId !== examId) continue;
      const answered = a.answered ?? (a.answers?.length || 0);
      if (answered <= 0) continue;

      const ts = new Date(a.finishedAt || a.lastCheckedAt || a.startedAt || 0).getTime();
      if (period === 'week' && (!ts || ts < weekCutoff)) continue;

      const rewards = a.rewards || computeRewards(a);
      validAttempts.push({ ...a, answered, rewards });
    }

    if (examId) {
      // Best attempt per student for this test
      const bestByStudent = new Map();
      for (const a of validAttempts) {
        const sKey = a.studentSlug || slugify(a.student);
        const prev = bestByStudent.get(sKey);
        const better = !prev
          || (a.percent || 0) > (prev.percent || 0)
          || ((a.percent || 0) === (prev.percent || 0) && (a.rewards.xp || 0) > (prev.rewards.xp || 0))
          || ((a.percent || 0) === (prev.percent || 0) && (a.rewards.xp || 0) === (prev.rewards.xp || 0) && (a.durationSeconds ?? 1e9) < (prev.durationSeconds ?? 1e9));
        if (better) bestByStudent.set(sKey, a);
      }

      const entries = [...bestByStudent.values()]
        .sort((a, b) =>
          (b.percent || 0) - (a.percent || 0)
          || (b.rewards.xp || 0) - (a.rewards.xp || 0)
          || (a.durationSeconds ?? 1e9) - (b.durationSeconds ?? 1e9)
        )
        .map((a, idx) => ({
          rank: idx + 1,
          student: a.student,
          examId: a.examId,
          examTitle: a.examTitle,
          score: a.score || 0,
          totalQuestions: a.totalQuestions || 0,
          percent: a.percent || 0,
          xp: a.rewards.xp || 0,
          badges: a.rewards.badges || [],
          durationSeconds: a.durationSeconds ?? null,
          status: a.status || (a.finishedAt ? 'completed' : 'in_progress'),
          updatedAt: a.finishedAt || a.lastCheckedAt || a.startedAt,
        }));

      return res.status(200).json({ enabled: true, exams: visibleExams, entries });
    }

    // Overall across all visible tests: best attempt per (student, examId), then summed
    const bestPerExam = new Map();
    for (const a of validAttempts) {
      const sKey = a.studentSlug || slugify(a.student);
      const k = `${sKey}::${a.examId}`;
      const prev = bestPerExam.get(k);
      const better = !prev
        || (a.percent || 0) > (prev.percent || 0)
        || ((a.percent || 0) === (prev.percent || 0) && (a.rewards.xp || 0) > (prev.rewards.xp || 0));
      if (better) bestPerExam.set(k, a);
    }

    const byStudent = new Map();
    for (const a of bestPerExam.values()) {
      const sKey = a.studentSlug || slugify(a.student);
      let row = byStudent.get(sKey);
      if (!row) {
        row = {
          student: a.student,
          testsCount: 0,
          score: 0,
          totalQuestions: 0,
          xp: 0,
          badgeMap: new Map(),
          durationSeconds: 0,
          updatedAt: '',
        };
        byStudent.set(sKey, row);
      }
      row.testsCount += 1;
      row.score += a.score || 0;
      row.totalQuestions += a.totalQuestions || 0;
      row.xp += a.rewards.xp || 0;
      row.durationSeconds += a.durationSeconds || 0;
      for (const b of (a.rewards.badges || [])) row.badgeMap.set(b.id, b);
      const ts = a.finishedAt || a.lastCheckedAt || a.startedAt || '';
      if (ts > row.updatedAt) row.updatedAt = ts;
    }

    const entries = [...byStudent.values()]
      .map((r) => ({
        student: r.student,
        testsCount: r.testsCount,
        score: r.score,
        totalQuestions: r.totalQuestions,
        percent: r.totalQuestions ? Math.round((r.score / r.totalQuestions) * 100) : 0,
        xp: r.xp,
        badges: [...r.badgeMap.values()],
        durationSeconds: r.durationSeconds,
        updatedAt: r.updatedAt,
      }))
      .sort((a, b) => b.xp - a.xp || b.percent - a.percent || a.durationSeconds - b.durationSeconds)
      .map((r, idx) => ({ ...r, rank: idx + 1 }));

    return res.status(200).json({ enabled: true, exams: visibleExams, entries });
  } catch (e) {
    res.status(500).json({ error: String(e.message || e) });
  }
}

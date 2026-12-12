// Incremental progress saving & live tracking for students.
// Supports starting an attempt, saving every 2-question "Check questions" batch,
// recording lesson completion, logging tab/app switches and site closes (incl. mobile beacons),
// resuming from server/device, and finishing an attempt.
import { getExam, gradeQuestion, computeRewards } from '../lib/exams.js';
import { getJSON, putJSON, listKeys, slugify } from '../lib/store.js';

function parseBody(req) {
  if (!req.body) return {};
  if (typeof req.body === 'string') {
    try { return JSON.parse(req.body); } catch { return {}; }
  }
  return req.body;
}

function makeAttemptId() {
  return `${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
}

function mergeEvents(existing = [], incoming = []) {
  const map = new Map();
  for (const e of [...existing, ...incoming]) {
    if (!e || !e.at) continue;
    const k = e.id || `${e.at}|${e.kind || ''}|${e.source || ''}`;
    const prev = map.get(k);
    map.set(k, prev ? { ...prev, ...e, awaySeconds: e.awaySeconds ?? prev.awaySeconds } : e);
  }
  return [...map.values()].sort((a, b) => String(a.at).localeCompare(String(b.at)));
}

function mergeLessons(existing = [], incoming = []) {
  const map = new Map();
  for (const l of [...existing, ...incoming]) {
    if (!l) continue;
    const k = l.topicId || l.title;
    if (!k) continue;
    const prev = map.get(k);
    if (!prev) {
      map.set(k, l);
    } else {
      map.set(k, {
        ...prev,
        ...l,
        seconds: Math.max(prev.seconds || 0, l.seconds || 0),
        scrolledToEnd: Boolean(prev.scrolledToEnd || l.scrolledToEnd),
        quickCheckAttempts: Math.max(prev.quickCheckAttempts || 0, l.quickCheckAttempts || 0),
        quickCheckPassed: Boolean(prev.quickCheckPassed || l.quickCheckPassed),
      });
    }
  }
  return [...map.values()];
}

function recomputeAttempt(exam, attempt) {
  const byKey = new Map();
  for (const a of (attempt.answers || [])) {
    if (a == null) continue;
    byKey.set(`${a.topicIndex}:${a.questionIndex}`, a);
  }
  const answers = [...byKey.values()].sort((x, y) =>
    x.topicIndex !== y.topicIndex ? x.topicIndex - y.topicIndex : x.questionIndex - y.questionIndex
  );

  const perTopic = (exam.topics || []).map((t, ti) => {
    const total = (t.questions || []).length;
    const topicAnswers = answers.filter((a) => a.topicIndex === ti);
    const correct = topicAnswers.filter((a) => a.correct).length;
    return {
      topicIndex: ti,
      topicId: t.id || `section-${ti + 1}`,
      title: t.title,
      correct,
      answered: topicAnswers.length,
      total,
      completed: total > 0 && topicAnswers.length >= total,
    };
  });

  const totalQuestions = perTopic.reduce((n, p) => n + p.total, 0);
  const score = answers.filter((a) => a.correct).length;
  const answered = answers.length;

  attempt.answers = answers;
  attempt.perTopic = perTopic;
  attempt.totalQuestions = totalQuestions;
  attempt.score = score;
  attempt.answered = answered;
  attempt.percent = totalQuestions ? Math.round((score / totalQuestions) * 100) : 0;
  attempt.rewards = computeRewards(attempt);
  return attempt;
}

function sanitizeForStudent(exam, attempt) {
  const hideAnswers = exam.settings?.feedback !== 'instant' && attempt.status !== 'completed';
  if (!hideAnswers) return attempt;
  return {
    ...attempt,
    score: undefined,
    percent: undefined,
    rewards: undefined,
    perTopic: (attempt.perTopic || []).map((p) => ({
      topicIndex: p.topicIndex,
      topicId: p.topicId,
      title: p.title,
      answered: p.answered,
      total: p.total,
      completed: p.completed,
    })),
    answers: (attempt.answers || []).map((a) => ({
      topicIndex: a.topicIndex,
      topicTitle: a.topicTitle,
      questionIndex: a.questionIndex,
      type: a.type || 'mcq',
      choice: a.choice,
      text: a.text ?? null,
      seconds: a.seconds ?? null,
      checkedAt: a.checkedAt || null,
    })),
  };
}

function gradeList(exam, topicIndex, rawAnswers, now) {
  const topic = exam.topics?.[topicIndex];
  if (!topic) return [];
  const graded = [];
  for (const a of (rawAnswers || [])) {
    const qi = Number(a.questionIndex);
    const q = topic.questions?.[qi];
    if (!q) continue;
    const res = gradeQuestion(q, a);
    graded.push({
      topicIndex,
      topicTitle: topic.title,
      questionIndex: qi,
      type: res.type,
      prompt: q.prompt,
      options: q.options || null,
      choice: res.choice,
      text: res.text,
      correctIndex: res.correctIndex,
      acceptedAnswers: res.acceptedAnswers || null,
      correct: res.correct,
      explanation: res.explanation,
      seconds: a.seconds ?? null,
      checkedAt: now,
    });
  }
  return graded;
}

async function loadOrCreateAttempt(exam, student, attemptId, startedAt, preloaded = undefined) {
  const studentSlug = slugify(student);
  const id = attemptId || makeAttemptId();
  const key = `attempts/${exam.id}/${studentSlug}/${id}.json`;
  const existing = preloaded !== undefined ? preloaded : await getJSON(key);
  if (existing) return { key, attempt: existing, created: false };

  const prior = await listKeys(`attempts/${exam.id}/${studentSlug}/`);
  const attemptNumber = prior.filter((k) => k.endsWith('.json')).length + 1;
  const now = new Date().toISOString();
  const attempt = recomputeAttempt(exam, {
    id,
    examId: exam.id,
    examTitle: exam.title,
    student,
    studentSlug,
    attemptNumber,
    status: 'in_progress',
    startedAt: startedAt || now,
    lastCheckedAt: null,
    lastActivityAt: now,
    finishedAt: null,
    durationSeconds: 0,
    answers: [],
    lessons: [],
    tabSwitches: [],
    siteCloses: [],
    autoSubmitted: false,
    feedbackMode: exam.settings?.feedback || 'end',
  });
  return { key, attempt, created: true };
}

export default async function handler(req, res) {
  try {
    if (req.method === 'GET') {
      const { examId, student, attemptId } = req.query || {};
      const studentSlug = slugify(student);
      if (attemptId) {
        const [exam, a] = await Promise.all([
          examId ? getExam(examId) : Promise.resolve(null),
          examId ? getJSON(`attempts/${examId}/${studentSlug}/${attemptId}.json`) : Promise.resolve(null),
        ]);
        if (!exam) return res.status(404).json({ error: 'Exam not found' });
        if (!a) return res.status(404).json({ error: 'Attempt not found' });
        return res.status(200).json({ attempt: sanitizeForStudent(exam, a) });
      }
      const [exam, rawKeys] = await Promise.all([
        examId ? getExam(examId) : Promise.resolve(null),
        examId ? listKeys(`attempts/${examId}/${studentSlug}/`) : Promise.resolve([]),
      ]);
      if (!exam) return res.status(404).json({ error: 'Exam not found' });
      const keys = rawKeys.filter((k) => k.endsWith('.json'));
      const docs = await Promise.all(keys.map((k) => getJSON(k)));
      const candidates = docs.filter((a) => a && a.status === 'in_progress');
      candidates.sort((x, y) => (y.lastActivityAt || y.startedAt || '').localeCompare(x.lastActivityAt || x.startedAt || ''));
      const latest = candidates[0] || null;
      return res.status(200).json({ attempt: latest ? sanitizeForStudent(exam, latest) : null });
    }

    if (req.method !== 'POST') return res.status(405).json({ error: 'Method not allowed' });

    const b = parseBody(req);
    const action = b.action || 'checkBatch';
    const student = String(b.student || '').trim().slice(0, 60);
    if (!student) return res.status(400).json({ error: 'Student name is required' });
    const studentSlug = slugify(student);
    const attemptKey = b.attemptId ? `attempts/${b.examId}/${studentSlug}/${b.attemptId}.json` : null;

    // Fetch exam and existing attempt in parallel to minimize latency
    const [exam, preloadedAttempt] = await Promise.all([
      b.examId ? getExam(b.examId) : Promise.resolve(null),
      attemptKey ? getJSON(attemptKey) : Promise.resolve(null),
    ]);
    if (!exam) return res.status(404).json({ error: 'Exam not found' });

    const now = new Date().toISOString();

    if (action === 'trackEvent') {
      if (!attemptKey || !preloadedAttempt) return res.status(200).json({ ok: false, ignored: true });
      const attempt = preloadedAttempt;

      if (b.replaceEventId) {
        attempt.tabSwitches = (attempt.tabSwitches || []).filter((e) => e.id !== b.replaceEventId);
      }
      if (b.type === 'tab_switch' && b.event) {
        attempt.tabSwitches = mergeEvents(attempt.tabSwitches, [b.event]);
      } else if (b.type === 'site_close' && b.event) {
        attempt.siteCloses = mergeEvents(attempt.siteCloses, [b.event]);
      } else if (b.type === 'return' && b.eventId) {
        attempt.tabSwitches = (attempt.tabSwitches || []).map((e) =>
          e.id === b.eventId ? { ...e, awaySeconds: b.awaySeconds ?? e.awaySeconds } : e
        );
      }
      attempt.lastActivityAt = now;
      if (b.durationSeconds != null) attempt.durationSeconds = Math.max(attempt.durationSeconds || 0, Number(b.durationSeconds) || 0);
      await putJSON(attemptKey, attempt);
      return res.status(200).json({ ok: true });
    }

    if (action === 'checkQuick') {
      const topicIndex = Number(b.topicIndex);
      const topic = exam.topics?.[topicIndex];
      if (!topic) return res.status(400).json({ error: 'Invalid section/topicIndex' });
      const quickQs = topic.quickCheck || [];
      const picks = Array.isArray(b.answers) ? b.answers : [];
      const results = quickQs.map((q, qi) => gradeQuestion(q, picks[qi] || {}));
      const passed = results.length > 0 && results.every((r) => r.correct);
      if (!passed) {
        return res.status(200).json({ ok: true, passed: false, results });
      }
      const { key, attempt } = await loadOrCreateAttempt(exam, student, b.attemptId, b.startedAt, preloadedAttempt);
      if (Array.isArray(b.lessons)) attempt.lessons = mergeLessons(attempt.lessons, b.lessons);
      if (Array.isArray(b.tabSwitches)) attempt.tabSwitches = mergeEvents(attempt.tabSwitches, b.tabSwitches);
      if (Array.isArray(b.siteCloses)) attempt.siteCloses = mergeEvents(attempt.siteCloses, b.siteCloses);
      if (b.durationSeconds != null) attempt.durationSeconds = Math.max(attempt.durationSeconds || 0, Number(b.durationSeconds) || 0);
      attempt.lastCheckedAt = now;
      attempt.lastActivityAt = now;
      await putJSON(key, attempt);
      return res.status(200).json({ ok: true, passed: true, results, lastCheckedAt: now });
    }

    const { key, attempt } = await loadOrCreateAttempt(exam, student, b.attemptId, b.startedAt, preloadedAttempt);

    if (Array.isArray(b.lessons)) attempt.lessons = mergeLessons(attempt.lessons, b.lessons);
    if (Array.isArray(b.tabSwitches)) attempt.tabSwitches = mergeEvents(attempt.tabSwitches, b.tabSwitches);
    if (Array.isArray(b.siteCloses)) attempt.siteCloses = mergeEvents(attempt.siteCloses, b.siteCloses);
    if (b.durationSeconds != null) attempt.durationSeconds = Math.max(attempt.durationSeconds || 0, Number(b.durationSeconds) || 0);
    attempt.lastActivityAt = now;

    if (action === 'start') {
      if (b.shuffleState && !attempt.shuffleState) attempt.shuffleState = b.shuffleState;
      await putJSON(key, attempt);
      return res.status(200).json({ ok: true, attempt: sanitizeForStudent(exam, attempt) });
    }

    if (action === 'lessonPass') {
      attempt.lastCheckedAt = now;
      await putJSON(key, attempt);
      return res.status(200).json({ ok: true, lastCheckedAt: now, attempt: sanitizeForStudent(exam, attempt) });
    }

    if (action === 'checkBatch') {
      const topicIndex = Number(b.topicIndex);
      if (!Number.isInteger(topicIndex) || !exam.topics?.[topicIndex]) {
        return res.status(400).json({ error: 'Invalid section/topicIndex' });
      }
      const graded = gradeList(exam, topicIndex, b.answers, now);
      if (!graded.length) return res.status(400).json({ error: 'No valid questions in batch' });

      attempt.answers = [...(attempt.answers || []), ...graded];
      attempt.lastCheckedAt = now;
      recomputeAttempt(exam, attempt);
      await putJSON(key, attempt);

      const instant = exam.settings?.feedback === 'instant';
      const results = graded.map((g) => (
        instant
          ? {
              questionIndex: g.questionIndex,
              type: g.type,
              choice: g.choice,
              text: g.text,
              correct: g.correct,
              correctIndex: g.correctIndex,
              acceptedAnswers: g.acceptedAnswers,
              explanation: g.explanation,
            }
          : { questionIndex: g.questionIndex, type: g.type, choice: g.choice, text: g.text, saved: true }
      ));
      const safe = sanitizeForStudent(exam, attempt);
      return res.status(200).json({
        ok: true,
        lastCheckedAt: now,
        results,
        perTopic: safe.perTopic,
        answered: safe.answered,
        totalQuestions: safe.totalQuestions,
        score: instant ? attempt.score : undefined,
        rewards: instant ? attempt.rewards : undefined,
      });
    }

    if (action === 'finish') {
      if (Array.isArray(b.extraAnswers)) {
        for (const ea of b.extraAnswers) {
          const graded = gradeList(exam, Number(ea.topicIndex), [ea], now);
          attempt.answers = [...(attempt.answers || []), ...graded];
        }
      }
      attempt.status = 'completed';
      attempt.finishedAt = attempt.finishedAt || now;
      attempt.lastCheckedAt = now;
      attempt.autoSubmitted = Boolean(b.autoSubmitted || attempt.autoSubmitted);
      if (b.autoSubmitReason) attempt.autoSubmitReason = String(b.autoSubmitReason);
      recomputeAttempt(exam, attempt);
      await putJSON(key, attempt);
      return res.status(200).json({ ok: true, attempt });
    }

    return res.status(400).json({ error: 'Unknown action' });
  } catch (e) {
    res.status(500).json({ error: String(e.message || e) });
  }
}

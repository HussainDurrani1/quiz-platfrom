// Exams are DATA: seed exams ship as JSON in seed/, admin-created/edited
// exams live in storage under exams/<id>.json and override seeds by id.
// A tombstone exams/<id>.deleted.json hides a seed exam.
import fs from 'node:fs';
import path from 'node:path';
import { getJSON, listKeys } from './store.js';

let _seedCache = null;
function seedExams() {
  if (_seedCache) return _seedCache;
  const dir = path.join(process.cwd(), 'seed');
  if (!fs.existsSync(dir)) return [];
  _seedCache = fs.readdirSync(dir).filter((f) => f.endsWith('.json')).map((f) => {
    try { return JSON.parse(fs.readFileSync(path.join(dir, f), 'utf8')); }
    catch { return null; }
  }).filter(Boolean);
  return _seedCache;
}

const _examCache = new Map(); // id -> { exp, val }
const EXAM_TTL_MS = 10000;

export function invalidateExamCache(id) {
  if (id) _examCache.delete(id);
  else _examCache.clear();
}

export async function allExams() {
  const byId = new Map();
  for (const e of seedExams()) byId.set(e.id, { ...e, source: 'seed' });
  const keys = await listKeys('exams/');
  for (const key of keys) {
    if (key.endsWith('.deleted.json')) {
      byId.delete(key.slice('exams/'.length, -'.deleted.json'.length));
    }
  }
  const examKeys = keys.filter((k) => k.endsWith('.json') && !k.endsWith('.deleted.json'));
  const loaded = await Promise.all(examKeys.map((k) => getJSON(k)));
  for (const exam of loaded) {
    if (exam && exam.id) byId.set(exam.id, { ...exam, source: 'admin' });
  }
  return [...byId.values()];
}

export async function getExam(id) {
  if (!id) return null;
  const cached = _examCache.get(id);
  if (cached && cached.exp > Date.now()) return cached.val;

  const [tomb, stored] = await Promise.all([
    getJSON(`exams/${id}.deleted.json`),
    getJSON(`exams/${id}.json`),
  ]);
  const val = tomb ? null : (stored || seedExams().find((e) => e.id === id) || null);
  _examCache.set(id, { exp: Date.now() + EXAM_TTL_MS, val });
  return val;
}

export function examSummary(e) {
  const topics = e.topics || [];
  return {
    id: e.id, title: e.title, subject: e.subject || '', grade: e.grade ?? '',
    description: e.description || '', source: e.source || 'seed',
    topicCount: topics.length,
    questionCount: topics.reduce((n, t) => n + (t.questions?.length || 0), 0),
    totalMarks: topics.reduce((n, t) => n + (t.questions || []).reduce((m, q) => m + Math.max(1, Number(q.maxMarks) || 1), 0), 0),
    settings: e.settings || {},
  };
}

// Strip answers before sending an exam to a student.
export function publicExam(e) {
  const strip = (q) => {
    const type = q.type || 'mcq';
    const base = {
      type,
      prompt: q.prompt,
      image: q.image || '',
      audio: q.audio || '',
      maxMarks: Math.max(1, Number(q.maxMarks) || 1),
    };
    if (type === 'short') return base;
    if (type === 'blanks') {
      const count = Array.isArray(q.blanks) && q.blanks.length
        ? q.blanks.length
        : ((String(q.prompt || '').match(/___+/g) || []).length || 1);
      return { ...base, blankCount: count };
    }
    if (type === 'writing') {
      return { ...base, minWords: Math.max(0, Number(q.minWords) || 0) };
    }
    return { ...base, options: q.options || [] };
  };
  const s = e.settings || {};
  return {
    id: e.id, title: e.title, subject: e.subject || '', grade: e.grade ?? '',
    description: e.description || '',
    settings: {
      feedback: s.feedback || 'end',
      tabSwitchLimit: s.tabSwitchLimit ?? 3,
      autoSubmitOnSwitch: Boolean(s.autoSubmitOnSwitch),
      requireLessons: s.requireLessons !== false,
      conceptFlow: s.conceptFlow === 'all-first' ? 'all-first' : 'per-section',
      allowConceptPeek: Boolean(s.allowConceptPeek),
      questionsPerBatch: Math.max(1, Number(s.questionsPerBatch) || 5),
      batchTimerSeconds: Math.max(0, Number(s.batchTimerSeconds) || 0),
      batchAlarmMode: ['10', '30'].includes(String(s.batchAlarmMode || '')) ? String(s.batchAlarmMode) : 'auto',
      showLeaderboard: s.showLeaderboard !== false,
      timeLimitMinutes: Math.max(0, Number(s.timeLimitMinutes) || 0),
      dueDate: s.dueDate ? String(s.dueDate).slice(0, 10) : '',
      shuffleQuestions: Boolean(s.shuffleQuestions),
      shuffleOptions: Boolean(s.shuffleOptions),
    },
    topics: (e.topics || []).map((t, i) => ({
      id: t.id || `section-${i + 1}`,
      title: t.title, lang: t.lang || 'en', lesson: t.lesson || '',
      quickCheck: (t.quickCheck || []).map(strip),
      questions: (t.questions || []).map(strip),
    })),
  };
}

export function validateExam(e) {
  const errs = [];
  if (!e || typeof e !== 'object') return ['Exam must be a JSON object'];
  if (!/^[a-z0-9][a-z0-9-]*$/.test(e.id || '')) errs.push('id must be kebab-case (a-z, 0-9, -)');
  if (!e.title) errs.push('title is required');
  if (!Array.isArray(e.topics) || !e.topics.length) errs.push('topics must be a non-empty array');
  (e.topics || []).forEach((t, i) => {
    if (!t.title) errs.push(`topics[${i}].title is required`);
    if (!Array.isArray(t.questions) || !t.questions.length) errs.push(`topics[${i}].questions must be a non-empty array`);
    const checkQs = (qs, label) => (qs || []).forEach((q, j) => {
      if (!q.prompt) errs.push(`${label}[${j}].prompt is required`);
      if (q.type === 'short') {
        const acc = (q.acceptedAnswers || []).map((a) => String(a || '').trim()).filter(Boolean);
        if (!acc.length) errs.push(`${label}[${j}].acceptedAnswers needs at least 1 accepted answer`);
      } else if (q.type === 'blanks') {
        const blanks = Array.isArray(q.blanks) ? q.blanks : [];
        if (!blanks.length || blanks.some((b) => !(b || []).some((a) => String(a || '').trim()))) {
          errs.push(`${label}[${j}].blanks needs at least 1 accepted answer per blank`);
        }
      } else if (q.type === 'writing') {
        // Writing / manual Q&A needs only prompt and maxMarks >= 1
        if (q.maxMarks != null && Number(q.maxMarks) < 1) errs.push(`${label}[${j}].maxMarks must be >= 1`);
      } else {
        if (!Array.isArray(q.options) || q.options.length < 2) errs.push(`${label}[${j}].options needs at least 2 options`);
        if (!Number.isInteger(q.correctIndex) || q.correctIndex < 0 || q.correctIndex >= (q.options || []).length)
          errs.push(`${label}[${j}].correctIndex out of range`);
      }
    });
    checkQs(t.questions, `topics[${i}].questions`);
    checkQs(t.quickCheck, `topics[${i}].quickCheck`);
  });
  return errs;
}

export function gradeQuestion(q, rawAnswer) {
  const type = q.type || 'mcq';
  const maxMarks = Math.max(1, Number(q.maxMarks) || 1);
  const norm = (s) => String(s ?? '').trim().replace(/\s+/g, ' ');

  if (type === 'writing') {
    const userText = String(rawAnswer?.text ?? '').trim();
    return {
      type: 'writing',
      text: userText,
      choice: null,
      correct: null,
      needsReview: true,
      maxMarks,
      awardedMarks: null,
      teacherComment: '',
      correctIndex: null,
      explanation: q.explanation || '',
    };
  }

  if (type === 'blanks') {
    const blanksDef = Array.isArray(q.blanks) ? q.blanks : [];
    const userBlanks = Array.isArray(rawAnswer?.blanks) ? rawAnswer.blanks.map(norm) : [];
    const blankResults = blanksDef.map((acceptedArr, idx) => {
      const u = userBlanks[idx] || '';
      const acc = (acceptedArr || []).map(norm).filter(Boolean);
      return Boolean(u) && acc.some((a) => (q.caseSensitive ? u === a : u.toLowerCase() === a.toLowerCase()));
    });
    const rightCount = blankResults.filter(Boolean).length;
    const allRight = blanksDef.length > 0 && rightCount === blanksDef.length;
    const awardedMarks = maxMarks === 1
      ? (allRight ? 1 : 0)
      : Math.round((rightCount / Math.max(1, blanksDef.length)) * maxMarks);
    return {
      type: 'blanks',
      blanks: userBlanks,
      blankResults,
      acceptedBlanks: blanksDef.map((arr) => (arr || []).map(norm).filter(Boolean)),
      choice: null,
      text: userBlanks.join(' | '),
      correct: allRight,
      needsReview: false,
      maxMarks,
      awardedMarks,
      correctIndex: null,
      explanation: q.explanation || '',
    };
  }

  if (type === 'short') {
    const userText = norm(rawAnswer?.text ?? rawAnswer?.choice ?? '');
    const accepted = (q.acceptedAnswers || []).map(norm).filter(Boolean);
    const correct = Boolean(userText) && accepted.some((ans) => (
      q.caseSensitive ? userText === ans : userText.toLowerCase() === ans.toLowerCase()
    ));
    return {
      type: 'short',
      text: userText,
      choice: null,
      correct,
      needsReview: false,
      maxMarks,
      awardedMarks: correct ? maxMarks : 0,
      correctIndex: null,
      acceptedAnswers: accepted,
      explanation: q.explanation || '',
    };
  }

  const choice = Number(rawAnswer?.choice);
  const correct = choice === q.correctIndex;
  return {
    type: 'mcq',
    choice,
    text: null,
    correct,
    needsReview: false,
    maxMarks,
    awardedMarks: correct ? maxMarks : 0,
    correctIndex: q.correctIndex,
    explanation: q.explanation || '',
  };
}

export function computeRewards(attempt) {
  const score = attempt.score || 0;
  const answered = attempt.answered || 0;
  const totalMarks = attempt.totalMarks || attempt.totalQuestions || 0;
  const percent = attempt.percent || 0;
  const pendingReview = (attempt.pendingReviewCount || 0) > 0;
  const perTopic = attempt.perTopic || [];
  const completedSections = perTopic.filter((p) => p.total > 0 && (p.answered ?? p.total) >= p.total).length;
  const perfectSections = perTopic.filter((p) => p.total > 0 && (p.marksTotal ? p.marksEarned >= p.marksTotal : p.correct >= p.total) && !(p.pendingCount > 0)).length;
  const isDone = attempt.status === 'completed';
  const zeroDistractions = (attempt.tabSwitches || []).length === 0 && (attempt.siteCloses || []).length === 0;

  let xp = score * 10 + completedSections * 20;
  if (isDone && !pendingReview && percent >= 80) xp += 50;
  if (isDone && zeroDistractions && answered > 0) xp += 30;
  if (isDone && !pendingReview && totalMarks > 0 && score === totalMarks) xp += 50;

  const badges = [];
  if (completedSections >= 1) badges.push({ id: 'first-section', icon: '🎯', label: 'Section Finisher' });
  if (perfectSections >= 1) badges.push({ id: 'section-master', icon: '💯', label: 'Section Master' });
  if (isDone && zeroDistractions && answered > 0) badges.push({ id: 'laser-focus', icon: '🦉', label: 'Laser Focus' });
  if (isDone && answered > 0 && percent >= 70 && attempt.durationSeconds != null && (attempt.durationSeconds / answered) < 15) {
    badges.push({ id: 'speedy', icon: '⚡', label: 'Speedy Solver' });
  }
  if (isDone && !pendingReview && percent >= 85 && percent < 100) badges.push({ id: 'high-flyer', icon: '🔥', label: 'High Flyer' });
  if (isDone && !pendingReview && totalMarks > 0 && score === totalMarks) badges.push({ id: 'perfect', icon: '🏆', label: 'Perfect Score' });

  return { xp, badges };
}

export function recomputeAttempt(exam, attempt) {
  const byKey = new Map();
  for (const a of (attempt.answers || [])) {
    if (a == null) continue;
    byKey.set(`${a.topicIndex}:${a.questionIndex}`, a);
  }
  const answers = [...byKey.values()].sort((x, y) =>
    x.topicIndex !== y.topicIndex ? x.topicIndex - y.topicIndex : x.questionIndex - y.questionIndex
  );

  const perTopic = (exam?.topics || []).map((t, ti) => {
    const qs = t.questions || [];
    const total = qs.length;
    const marksTotal = qs.reduce((m, q) => m + Math.max(1, Number(q.maxMarks) || 1), 0);
    const topicAnswers = answers.filter((a) => a.topicIndex === ti);
    const correct = topicAnswers.filter((a) => a.correct === true).length;
    const pendingCount = topicAnswers.filter((a) => a.needsReview && a.awardedMarks == null).length;
    const marksEarned = topicAnswers.reduce((m, a) => {
      if (a.awardedMarks != null) return m + Number(a.awardedMarks);
      return m + (a.correct ? Math.max(1, Number(a.maxMarks) || 1) : 0);
    }, 0);
    return {
      topicIndex: ti,
      topicId: t.id || `section-${ti + 1}`,
      title: t.title,
      correct,
      answered: topicAnswers.length,
      total,
      marksEarned,
      marksTotal,
      pendingCount,
      completed: total > 0 && topicAnswers.length >= total,
    };
  });

  const totalQuestions = perTopic.reduce((n, p) => n + p.total, 0);
  const totalMarks = perTopic.reduce((n, p) => n + p.marksTotal, 0) || totalQuestions;
  const score = perTopic.reduce((n, p) => n + p.marksEarned, 0);
  const answered = answers.length;
  const pendingReviewCount = perTopic.reduce((n, p) => n + p.pendingCount, 0);
  const pendingMarks = answers
    .filter((a) => a.needsReview && a.awardedMarks == null)
    .reduce((n, a) => n + Math.max(1, Number(a.maxMarks) || 1), 0);

  attempt.answers = answers;
  attempt.perTopic = perTopic;
  attempt.totalQuestions = totalQuestions;
  attempt.totalMarks = totalMarks;
  attempt.score = score;
  attempt.answered = answered;
  attempt.pendingReviewCount = pendingReviewCount;
  attempt.pendingMarks = pendingMarks;
  attempt.gradedStatus = pendingReviewCount > 0 ? 'pending_review' : 'graded';
  attempt.percent = totalMarks ? Math.round((score / totalMarks) * 100) : 0;
  attempt.rewards = computeRewards(attempt);
  return attempt;
}

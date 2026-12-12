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
    settings: e.settings || {},
  };
}

// Strip answers before sending an exam to a student.
export function publicExam(e) {
  const strip = (q) => ({
    type: q.type || 'mcq',
    prompt: q.prompt,
    image: q.image || '',
    audio: q.audio || '',
    ...(q.type === 'short' ? {} : { options: q.options || [] }),
  });
  const s = e.settings || {};
  return {
    id: e.id, title: e.title, subject: e.subject || '', grade: e.grade ?? '',
    description: e.description || '',
    settings: {
      feedback: s.feedback || 'end',
      tabSwitchLimit: s.tabSwitchLimit ?? 3,
      autoSubmitOnSwitch: Boolean(s.autoSubmitOnSwitch),
      requireLessons: s.requireLessons !== false,
      questionsPerBatch: Math.max(1, Number(s.questionsPerBatch) || 2),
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
  if (type === 'short') {
    const normalize = (s) => String(s ?? '').trim().replace(/\s+/g, ' ');
    const userText = normalize(rawAnswer?.text ?? rawAnswer?.choice ?? '');
    const accepted = (q.acceptedAnswers || []).map(normalize).filter(Boolean);
    const correct = Boolean(userText) && accepted.some((ans) => (
      q.caseSensitive ? userText === ans : userText.toLowerCase() === ans.toLowerCase()
    ));
    return {
      type: 'short',
      text: userText,
      choice: null,
      correct,
      correctIndex: null,
      acceptedAnswers: accepted,
      explanation: q.explanation || '',
    };
  }
  const choice = Number(rawAnswer?.choice);
  return {
    type: 'mcq',
    choice,
    text: null,
    correct: choice === q.correctIndex,
    correctIndex: q.correctIndex,
    explanation: q.explanation || '',
  };
}

export function computeRewards(attempt) {
  const score = attempt.score || 0;
  const answered = attempt.answered || 0;
  const total = attempt.totalQuestions || 0;
  const percent = attempt.percent || 0;
  const perTopic = attempt.perTopic || [];
  const completedSections = perTopic.filter((p) => p.total > 0 && (p.answered ?? p.total) >= p.total).length;
  const perfectSections = perTopic.filter((p) => p.total > 0 && p.correct >= p.total).length;
  const isDone = attempt.status === 'completed';
  const zeroDistractions = (attempt.tabSwitches || []).length === 0 && (attempt.siteCloses || []).length === 0;

  let xp = score * 10 + completedSections * 20;
  if (isDone && percent >= 80) xp += 50;
  if (isDone && zeroDistractions && answered > 0) xp += 30;
  if (isDone && total > 0 && score === total) xp += 50;

  const badges = [];
  if (completedSections >= 1) badges.push({ id: 'first-section', icon: '🎯', label: 'Section Finisher' });
  if (perfectSections >= 1) badges.push({ id: 'section-master', icon: '💯', label: 'Section Master' });
  if (isDone && zeroDistractions && answered > 0) badges.push({ id: 'laser-focus', icon: '🦉', label: 'Laser Focus' });
  if (isDone && answered > 0 && percent >= 70 && attempt.durationSeconds != null && (attempt.durationSeconds / answered) < 15) {
    badges.push({ id: 'speedy', icon: '⚡', label: 'Speedy Solver' });
  }
  if (isDone && percent >= 85 && percent < 100) badges.push({ id: 'high-flyer', icon: '🔥', label: 'High Flyer' });
  if (isDone && total > 0 && score === total) badges.push({ id: 'perfect', icon: '🏆', label: 'Perfect Score' });

  return { xp, badges };
}

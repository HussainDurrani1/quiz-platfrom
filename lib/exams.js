// Exams are DATA: seed exams ship as JSON in seed/, admin-created/edited
// exams live in storage under exams/<id>.json and override seeds by id.
// A tombstone exams/<id>.deleted.json hides a seed exam.
import fs from 'node:fs';
import path from 'node:path';
import { getJSON, listKeys } from './store.js';

function seedExams() {
  const dir = path.join(process.cwd(), 'seed');
  if (!fs.existsSync(dir)) return [];
  return fs.readdirSync(dir).filter((f) => f.endsWith('.json')).map((f) => {
    try { return JSON.parse(fs.readFileSync(path.join(dir, f), 'utf8')); }
    catch { return null; }
  }).filter(Boolean);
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
  for (const key of keys) {
    if (!key.endsWith('.json') || key.endsWith('.deleted.json')) continue;
    const exam = await getJSON(key);
    if (exam && exam.id) byId.set(exam.id, { ...exam, source: 'admin' });
  }
  return [...byId.values()];
}

export async function getExam(id) {
  const tomb = await getJSON(`exams/${id}.deleted.json`);
  if (tomb) return null;
  const stored = await getJSON(`exams/${id}.json`);
  if (stored) return stored;
  return seedExams().find((e) => e.id === id) || null;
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
  const strip = (q) => ({ prompt: q.prompt, options: q.options });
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
      if (!Array.isArray(q.options) || q.options.length < 2) errs.push(`${label}[${j}].options needs at least 2 options`);
      if (!Number.isInteger(q.correctIndex) || q.correctIndex < 0 || q.correctIndex >= (q.options || []).length)
        errs.push(`${label}[${j}].correctIndex out of range`);
    });
    checkQs(t.questions, `topics[${i}].questions`);
    checkQs(t.quickCheck, `topics[${i}].quickCheck`);
  });
  return errs;
}

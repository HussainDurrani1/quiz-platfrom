// Reusable Question Bank API (teacher/admin only).
// Stored at bank/questions.json in Blob / local .data/.
import { getJSON, putJSON } from '../lib/store.js';

const BANK_KEY = 'bank/questions.json';

function authed(req) {
  const pw = process.env.ADMIN_PASSWORD;
  return pw && req.headers['x-admin-password'] === pw;
}

function normalizeBankItem(q) {
  const type = ['short', 'blanks', 'writing'].includes(q.type) ? q.type : 'mcq';
  const base = {
    id: q.id || `bq-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`,
    subject: String(q.subject || 'General').trim(),
    tag: String(q.tag || '').trim(),
    lang: q.lang === 'ur' ? 'ur' : 'en',
    type,
    prompt: String(q.prompt || '').trim(),
    image: String(q.image || '').trim(),
    audio: String(q.audio || '').trim(),
    maxMarks: Math.max(1, Number(q.maxMarks) || 1),
    explanation: String(q.explanation || '').trim(),
    createdAt: q.createdAt || new Date().toISOString(),
  };
  if (type === 'short') {
    return {
      ...base,
      acceptedAnswers: (q.acceptedAnswers || []).map((a) => String(a || '').trim()).filter(Boolean),
      caseSensitive: Boolean(q.caseSensitive),
    };
  }
  if (type === 'blanks') {
    return {
      ...base,
      blanks: (q.blanks || []).map((arr) => (arr || []).map((a) => String(a || '').trim()).filter(Boolean)),
      caseSensitive: Boolean(q.caseSensitive),
    };
  }
  if (type === 'writing') {
    return {
      ...base,
      minWords: Math.max(0, Number(q.minWords) || 0),
      rubric: String(q.rubric || '').trim(),
    };
  }
  return {
    ...base,
    options: (q.options || []).map((o) => String(o || '').trim()),
    correctIndex: Number(q.correctIndex || 0),
  };
}

export default async function handler(req, res) {
  try {
    if (!authed(req)) return res.status(401).json({ error: 'Unauthorized' });

    const existing = (await getJSON(BANK_KEY)) || { questions: [] };
    const list = Array.isArray(existing.questions) ? existing.questions : [];

    if (req.method === 'GET') {
      return res.status(200).json({ questions: list });
    }

    if (req.method !== 'POST') return res.status(405).json({ error: 'Method not allowed' });
    const b = req.body || {};

    if (b.action === 'add') {
      const incoming = Array.isArray(b.questions) ? b.questions : (b.question ? [b.question] : []);
      if (!incoming.length) return res.status(400).json({ error: 'No questions provided' });
      const added = [];
      for (const raw of incoming) {
        const item = normalizeBankItem(raw);
        if (!item.prompt) continue;
        if (item.type === 'mcq' && item.options.length < 2) continue;
        if (item.type === 'short' && item.acceptedAnswers.length < 1) continue;
        if (item.type === 'blanks' && (!item.blanks.length || item.blanks.some((arr) => !arr.length))) continue;
        // Avoid exact duplicate prompt+type in same subject
        const dup = list.find((x) => x.prompt === item.prompt && x.type === item.type && x.subject === item.subject);
        if (!dup) {
          list.unshift(item);
          added.push(item);
        }
      }
      await putJSON(BANK_KEY, { questions: list });
      return res.status(200).json({ ok: true, addedCount: added.length, questions: list });
    }

    if (b.action === 'delete') {
      const id = String(b.id || '');
      const next = list.filter((q) => q.id !== id);
      await putJSON(BANK_KEY, { questions: next });
      return res.status(200).json({ ok: true, questions: next });
    }

    return res.status(400).json({ error: 'Unknown action' });
  } catch (e) {
    res.status(500).json({ error: String(e.message || e) });
  }
}

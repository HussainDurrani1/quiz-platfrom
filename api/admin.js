// Teacher/admin API. Every call needs header x-admin-password matching
// env ADMIN_PASSWORD. Actions via ?action= or body.action.
import { allExams, examSummary, getExam, validateExam } from '../lib/exams.js';
import { putJSON, getJSON, listKeys, deleteKey } from '../lib/store.js';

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
      const attempts = [];
      for (const key of keys) {
        const a = await getJSON(key);
        if (!a) continue;
        if (req.query.exam && a.examId !== req.query.exam) continue;
        if (req.query.student && !a.student.toLowerCase().includes(req.query.student.toLowerCase())) continue;
        const { answers, ...summary } = a;
        attempts.push({ ...summary, key });
      }
      attempts.sort((x, y) => (y.finishedAt || '').localeCompare(x.finishedAt || ''));
      return res.status(200).json({ attempts });
    }

    if (action === 'attempt') {
      const a = await getJSON(req.query.key || '');
      if (!a) return res.status(404).json({ error: 'Attempt not found' });
      return res.status(200).json({ attempt: a });
    }

    if (action === 'exams') {
      const exams = await allExams();
      return res.status(200).json({ exams: exams.map(examSummary) });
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
      return res.status(200).json({ ok: true, id: exam.id });
    }

    if (action === 'deleteExam' && req.method === 'POST') {
      const id = req.body.id;
      if (!id) return res.status(400).json({ error: 'id required' });
      await deleteKey(`exams/${id}.json`);
      await putJSON(`exams/${id}.deleted.json`, { deletedAt: new Date().toISOString() });
      return res.status(200).json({ ok: true });
    }

    return res.status(400).json({ error: 'Unknown action' });
  } catch (e) {
    res.status(500).json({ error: String(e.message || e) });
  }
}

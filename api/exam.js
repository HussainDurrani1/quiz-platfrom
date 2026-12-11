import { getExam, publicExam } from '../lib/exams.js';

export default async function handler(req, res) {
  try {
    const id = req.query.id;
    const exam = id && await getExam(id);
    if (!exam) return res.status(404).json({ error: 'Exam not found' });
    res.status(200).json({ exam: publicExam(exam) });
  } catch (e) {
    res.status(500).json({ error: String(e.message || e) });
  }
}

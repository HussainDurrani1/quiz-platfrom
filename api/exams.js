import { allExams, examSummary } from '../lib/exams.js';

export default async function handler(req, res) {
  try {
    const exams = await allExams();
    res.status(200).json({ exams: exams.map(examSummary) });
  } catch (e) {
    res.status(500).json({ error: String(e.message || e) });
  }
}

// Server-side answer check so correct answers never ship to the browser.
// POST {examId, topicIndex, kind: "quick"|"test", questionIndex, choice, text}
import { getExam, gradeQuestion } from '../lib/exams.js';

export default async function handler(req, res) {
  if (req.method !== 'POST') return res.status(405).json({ error: 'POST only' });
  try {
    const { examId, topicIndex, kind, questionIndex, choice, text, blanks } = req.body || {};
    const exam = await getExam(examId);
    if (!exam) return res.status(404).json({ error: 'Exam not found' });
    const topic = exam.topics[topicIndex];
    const q = topic && (kind === 'quick' ? topic.quickCheck : topic.questions)?.[questionIndex];
    if (!q) return res.status(400).json({ error: 'Question not found' });
    const graded = gradeQuestion(q, { choice, text, blanks });
    res.status(200).json(graded);
  } catch (e) {
    res.status(500).json({ error: String(e.message || e) });
  }
}

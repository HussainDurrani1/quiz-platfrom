// Save a finished attempt. Score is computed server-side from the exam's
// answer key; the client only sends choices + tracking stats.
import { getExam } from '../lib/exams.js';
import { putJSON, listKeys, slugify } from '../lib/store.js';

export default async function handler(req, res) {
  if (req.method !== 'POST') return res.status(405).json({ error: 'POST only' });
  try {
    const b = req.body || {};
    const exam = await getExam(b.examId);
    if (!exam) return res.status(404).json({ error: 'Exam not found' });
    const student = String(b.student || '').trim().slice(0, 60);
    if (!student) return res.status(400).json({ error: 'Student name is required' });

    // answers: [{topicIndex, questionIndex, choice, seconds}]
    const answers = Array.isArray(b.answers) ? b.answers : [];
    const perTopic = exam.topics.map((t) => ({ topicId: t.id, title: t.title, correct: 0, total: t.questions.length }));
    let correct = 0, total = 0;
    const graded = answers.map((a) => {
      const topic = exam.topics[a.topicIndex];
      const q = topic?.questions?.[a.questionIndex];
      if (!q) return null;
      const ok = a.choice === q.correctIndex;
      total++; if (ok) { correct++; perTopic[a.topicIndex].correct++; }
      return {
        topicIndex: a.topicIndex, topicTitle: topic.title, questionIndex: a.questionIndex,
        prompt: q.prompt, options: q.options, choice: a.choice,
        correctIndex: q.correctIndex, correct: ok,
        explanation: q.explanation || '', seconds: a.seconds ?? null,
      };
    }).filter(Boolean);
    const totalQuestions = exam.topics.reduce((n, t) => n + t.questions.length, 0);

    const studentSlug = slugify(student);
    const prior = await listKeys(`attempts/${exam.id}/${studentSlug}/`);
    const attemptNumber = prior.filter((k) => k.endsWith('.json')).length + 1;
    const finishedAt = new Date().toISOString();
    const attempt = {
      id: `${Date.now()}-${Math.random().toString(36).slice(2, 8)}`,
      examId: exam.id, examTitle: exam.title, student, studentSlug, attemptNumber,
      startedAt: b.startedAt || null, finishedAt,
      durationSeconds: b.durationSeconds ?? null,
      score: correct, totalQuestions, answered: total,
      percent: totalQuestions ? Math.round((correct / totalQuestions) * 100) : 0,
      perTopic, answers: graded,
      lessons: Array.isArray(b.lessons) ? b.lessons : [],
      tabSwitches: Array.isArray(b.tabSwitches) ? b.tabSwitches : [],
      autoSubmitted: Boolean(b.autoSubmitted),
      feedbackMode: exam.settings?.feedback || 'end',
    };
    const key = `attempts/${exam.id}/${studentSlug}/${attempt.id}.json`;
    await putJSON(key, attempt);
    res.status(200).json({ ok: true, attempt: { ...attempt, answers: graded } });
  } catch (e) {
    res.status(500).json({ error: String(e.message || e) });
  }
}

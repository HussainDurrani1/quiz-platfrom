# Quiz Platform

Tracked quiz/exam web app for tutoring: students open a link, enter their name,
read lessons (time + scroll + 2-question quick check tracked), then take a test
where tab/app switching is detected, logged, warned, and auto-submits after a
configurable number of switches. Every attempt is saved for the teacher.

**Cost: free forever on free tiers** — Vercel Hobby hosting + Vercel Blob
storage (private JSON documents). No database server, no card.

## How it works

- **Exams are data, not code.** An exam is one JSON object (see format below).
  Seed exams live in `seed/*.json` in this repo; exams created/edited in the
  admin UI live in Blob storage under `exams/<id>.json` and override seeds.
- **Attempts** are JSON documents in Blob under
  `attempts/<examId>/<studentSlug>/<id>.json` — score is computed server-side,
  correct answers never ship to the student's browser.
- Frontend: `public/` (vanilla JS, hash routing). Backend: `api/*.js`
  Vercel serverless functions. Storage layer: `lib/store.js`
  (Blob in production, local `.data/` folder when no token — for dev).

## Student links

- Home (all exams): `/`
- One exam: `/#/exam/<exam-id>` — e.g. `/#/exam/grade7-english-urdu`,
  `/#/exam/grade4-english`. The teacher dashboard has a "Copy link" button.

## Teacher dashboard

`/#/admin` — password-protected (env var `ADMIN_PASSWORD`).

- Attempts table: student, exam, score, attempt #, date, duration, tab
  switches; filter by exam/student; click a row for detail (wrong answers,
  lesson time/scroll/quick-check, switch timestamps).
- Exams: create / edit / delete. Editing is JSON paste — the editor pre-fills
  a template for new exams and validates on save.

## Adding a new exam (no code changes)

Option A — admin UI: Teacher → "+ New exam (JSON)" → edit → Save. Live instantly.
Option B — repo seed: add `seed/<id>.json`, redeploy. Good for permanent exams.

### Exam JSON format

```json
{
  "id": "grade5-maths-fractions",
  "title": "Grade 5 Maths — Fractions",
  "subject": "Maths",
  "grade": 5,
  "description": "Shown on the home page.",
  "settings": { "feedback": "end", "tabSwitchLimit": 3, "requireLessons": true },
  "topics": [
    {
      "id": "adding-fractions",
      "title": "Adding Fractions",
      "lang": "en",
      "lesson": "<p>HTML lesson: rule + <b>examples</b>, lists/tables OK.</p>",
      "quickCheck": [
        { "prompt": "…?", "options": ["A","B","C","D"], "correctIndex": 0, "explanation": "One line." },
        { "prompt": "…?", "options": ["A","B","C","D"], "correctIndex": 1, "explanation": "One line." }
      ],
      "questions": [
        { "prompt": "…?", "options": ["A","B","C","D"], "correctIndex": 2, "explanation": "One line." }
      ]
    }
  ]
}
```

- `settings.feedback`: `"instant"` = practice mode (answer + explanation after
  each question); `"end"` = exam mode (review at the end).
- `settings.tabSwitchLimit`: switches allowed before auto-submit (default 3).
- `settings.requireLessons`: `false` skips straight to the test.
- Urdu topics: set `"lang": "ur"` and wrap lesson HTML in
  `<div dir="rtl" lang="ur">…</div>` (Nastaliq font loads automatically).

## Secrets (names only — values live in Vercel env vars, never in code)

- `ADMIN_PASSWORD` — teacher dashboard password.
- `BLOB_READ_WRITE_TOKEN` — created automatically when the Blob store is
  connected to the Vercel project.

## Run locally

```bash
ADMIN_PASSWORD=choose-one node dev-server.mjs   # http://localhost:3000
```

Local attempts/exams are stored in `.data/` (git-ignored style; delete to reset).

## Deploy / redeploy

Vercel project `quiz-platform` (Hobby/free). Deploy this folder with the
Vercel CLI (`vercel deploy --prod`) or the Muse Vercel connector
(`upload_file` each file, then `create_deployment`). Env vars and the Blob
store persist across deployments.

## Free-tier limits (and what happens if exceeded)

- Vercel Hobby: 100 GB bandwidth/month, serverless functions included.
  A tutoring quiz uses a tiny fraction; if exceeded, the site pauses until
  the next month — no charge, ever (Hobby cannot bill).
- Vercel Blob free: ~1 GB storage. Each attempt is a few KB, so this holds
  well over 100,000 attempts. If full, new attempts fail to save (students
  see "Could not submit") until old attempts are deleted from the Blob store.
- Honest limit: tab switching is **detected and logged**, not prevented —
  no web page can stop a student switching apps on a phone. Lesson "reading"
  is proxied by time-on-page, scroll-to-end, and passing the quick check.

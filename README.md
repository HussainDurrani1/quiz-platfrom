# Quizify

A calm, mobile-friendly **multi-teacher private classroom assessment platform** built for tutors, schools, and independent educators. Teachers organize isolated classes, build concept-first quizzes with rich question types, monitor live student progress and browser integrity, and mark written or handwritten work—while students join in two taps with a 6-character Class Code.

Live deployment: **https://quiz-platform-zeta-five.vercel.app**

---

## Interface Overview

### Landing & Student Class Entry (Light & Dark Themes)
Students join directly using a 6-character **Class Code** (`#/c/<CODE>`) without needing personal email registration. Light and dark modes switch instantly and persist per device.

| Light Mode | Dark Mode |
|---|---|
| ![Quizify Light Mode Home](docs/screenshots/landing-light.png) | ![Quizify Dark Mode Home](docs/screenshots/landing-dark.png) |

### Teacher Workspace
Teachers get a dedicated sidebar workspace for managing private classes, rosters, student progress & inline grading, tests, and a reusable Question Bank.

![Quizify Teacher Workspace](docs/screenshots/teacher-workspace.png)

### Student Classroom & Test Runner
Students view assigned tests, saved progress bars, past results, and class leaderboards inside their private classroom portal, then enter a distraction-free test view with live activity tracking and optional per-batch timers.

| Student Classroom Portal | Distraction-Free Test Runner |
|---|---|
| ![Quizify Student Classroom](docs/screenshots/student-dashboard.png) | ![Quizify Test Runner](docs/screenshots/test-runner.png) |

---

## Key Features

### Multi-Teacher Isolation & Classrooms
- **Independent Teacher Accounts:** Teachers sign up, log in, reset passwords, and manage their profile (`#/teacher`) backed by Supabase Auth & PostgreSQL Row-Level Security (RLS).
- **Private Classes & Invite Codes:** Each class gets a unique 6-character Class Code (`#/c/<CODE>`) with one-click invite links and code rotation.
- **Zero-Email Student Access:** Teachers add students manually or in bulk (Name, optional Roll No, and teacher-assigned Password). Class rosters and leaderboards remain completely hidden until a student authenticates.

### Concept-First Learning & Rich Question Types
- **Concept Lessons & Quick Checks:** Sections can include formatted concept explanations (`English LTR` or `Urdu RTL` with `Noto Nastaliq Urdu` typography) and a 2-question Quick Concept Check before unlocking questions.
- **Four Question Formats:**
  - **Multiple Choice (MCQ)** — auto-graded server-side.
  - **Fill in the Blanks** — inline text inputs checked per blank against accepted answers.
  - **Short Answer** — text answers compared against accepted variants.
  - **Long Answer / Creative Writing** — saved for teacher inline marking and written feedback.
- **Question Bank:** Teachers can save and reuse questions tagged by subject and type across tests.

### Reliable Progress Saving & Batch Timers
- **Sectioned Quizzes & Batches:** Tests are split into sections and solved in batches (default 5 questions at once).
- **Automatic Draft & Progress Persistence:** Option selections, blank inputs, short/writing drafts, and passed concept Quick Checks auto-save locally and sync to Supabase (`drafts_json` / `lessons_json`), so closing or reloading a tab never loses in-progress answers.
- **Optional Batch Timers & Alarm:** Teachers can configure a countdown timer per question batch with an audible Web Audio warning alert in the final 10s / 30s and automatic locking when time expires.

### Integrity & Activity Monitoring
- **Tab Switch, Focus & Close Detection:** Tracks tab switches, window blurs (`desktop`), tab/browser closes (`pagehide` + reopen recovery), 25-second active heartbeats, and offline queued events.
- **Clear Student Notices & Teacher Timelines:** Students receive clear warning prompts for tab switches and tab/browser closes; teachers can inspect exact event timestamps and duration away per attempt.
- **Configurable Auto-Submit:** Optional threshold to auto-submit a test if a student exceeds the allowed number of tab switches.

### Marking, Gamification & Image Work
- **Inline Grading & Question Review:** Teachers review wrong answers, mark open-ended submissions, add written comments, and mark a test `graded_complete`. Students can inspect question-by-question feedback once graded.
- **XP, Badges & Private Leaderboards:** Students earn XP and achievement badges, with optional class-scoped leaderboards (`All Time` / `This Week`).
- **Optional Photo Attachments:** Questions can allow compressed image uploads (stored under `.data/attachments/` locally or Cloudflare R2 in production when `R2_*` credentials are configured, with automatic deletion after grading or via 15-day cleanup cron).

---

## Architecture & Project Structure

- **Frontend:** Vanilla ES Modules & CSS in `public/` (`index.html`, `style.css`, `app.js`, `teacher.js`, `favicon.svg`) with hash routing, light/dark CSS theme tokens, Material Symbols, and Vercel Analytics.
- **Backend:** Vercel Serverless Functions in `api/`:
  - `api/auth.js` — Teacher registration, login, password reset, profile, legacy data import.
  - `api/classes.js` — Private class CRUD, invite code rotation, student roster management, assignment toggles.
  - `api/tests.js` — Test builder persistence, Question Bank CRUD, assignment linking.
  - `api/attempts.js` — Live student progress monitoring, inline grading, completion & image cleanup triggers.
  - `api/student.js` — Public class-code lookup, private student session login/logout, student dashboard, class leaderboard.
  - `api/quiz.js` — Attempt lifecycle, server-side answer checking (`checkBatch` / `checkSingle`), draft/lesson syncing (`saveProgress`), activity logging/heartbeats (`trackEvent`), and results.
  - `api/attachments.js` & `api/cron-cleanup.js` — Presigned attachment upload/view endpoints and daily 15-day incomplete attachment cleanup cron.
- **Database:** Supabase PostgreSQL with RLS policies and `SECURITY DEFINER` RPC functions (`lib/supabase.js`).
- **Sample Seed Tests:** JSON exam fixtures in `seed/` (e.g., Grade 4 English, Grade 4 Maths, Grade 5 Science, Grade 6 English, Grade 7 English & Urdu).

---

## Environment Variables

Required in `.env.local` (for local development) and Vercel Project Settings:

- `SUPABASE_URL` — Your Supabase project URL.
- `SUPABASE_PUBLISHABLE_KEY` (or `SUPABASE_ANON_KEY`) — Supabase publishable/anon key.
- `CRON_SECRET` — Bearer secret protecting `/api/cron-cleanup`.

Optional (only if enabling Cloudflare R2 photo storage in production; disabled gracefully on Vercel when unset, and falls back to `.data/attachments/` on localhost):

- `R2_ACCOUNT_ID`
- `R2_BUCKET_NAME`
- `R2_ACCESS_KEY_ID`
- `R2_SECRET_ACCESS_KEY`

---

## Run Locally

```bash
npm install
npm run dev   # starts dev-server.mjs at http://localhost:3000
```

`dev-server.mjs` automatically loads `.env.local`, serves static assets from `public/`, and routes `/api/*` handlers locally.

---

## Deploy

Configured via `vercel.json` (functions in `api/*.js` with daily cron `/api/cron-cleanup`):

```bash
vercel deploy --prod
```

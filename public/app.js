import { viewAdmin } from './teacher.js';

export const app = document.getElementById('app');
export const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));

export async function api(path, opts = {}) {
  const { headers, ...rest } = opts;
  const res = await fetch(path, { ...rest, headers: { 'content-type': 'application/json', ...(headers || {}) } });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) {
    const err = new Error(data.error || ('Request failed: ' + res.status));
    err.status = res.status;
    throw err;
  }
  return data;
}
export const post = (path, body, headers) => api(path, { method: 'POST', body: JSON.stringify(body), headers });

export function slugify(s) {
  return String(s || 'student').toLowerCase().trim()
    .replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 40) || 'student';
}

export function fmtDateTime(iso) {
  if (!iso) return '—';
  return new Date(iso).toLocaleString('en-GB', {
    day: '2-digit', month: 'short', hour: '2-digit', minute: '2-digit', hour12: true,
  });
}

export function fmtTime(iso) {
  if (!iso) return '—';
  return new Date(iso).toLocaleTimeString('en-GB', { hour: '2-digit', minute: '2-digit', second: '2-digit', hour12: true });
}

export function fmtDuration(sec) {
  if (sec == null) return '—';
  const s = Math.max(0, Math.round(sec));
  const m = Math.floor(s / 60);
  const r = s % 60;
  return m ? `${m}m ${r}s` : `${r}s`;
}

// ---------- Device LocalStorage Persistence ----------
const LS_PREFIX = 'qp_v2_attempt:';
const LS_LAST_STUDENT = 'qp_v2_last_student';
const LS_RESULTS = 'qp_v2_results';

function saveCompletedResult(attempt) {
  try {
    const raw = JSON.parse(localStorage.getItem(LS_RESULTS) || '[]');
    const list = Array.isArray(raw) ? raw : [];
    const entry = {
      attemptId: attempt.id,
      examId: attempt.examId,
      examTitle: attempt.examTitle,
      student: attempt.student,
      studentSlug: attempt.studentSlug || slugify(attempt.student),
      score: attempt.score,
      totalMarks: attempt.totalMarks || attempt.totalQuestions,
      pendingReviewCount: attempt.pendingReviewCount || 0,
      finishedAt: attempt.finishedAt || new Date().toISOString(),
    };
    const next = [entry, ...list.filter((x) => x.attemptId !== entry.attemptId)].slice(0, 15);
    localStorage.setItem(LS_RESULTS, JSON.stringify(next));
  } catch { /* ignore */ }
}

function listCompletedResults() {
  try {
    const raw = JSON.parse(localStorage.getItem(LS_RESULTS) || '[]');
    return Array.isArray(raw) ? raw : [];
  } catch { return []; }
}

function storageKey(examId, student) {
  return `${LS_PREFIX}${examId}:${slugify(student)}`;
}

function saveLocalState(state) {
  if (!state || !state.exam?.id || !state.student) return;
  try {
    localStorage.setItem(LS_LAST_STUDENT, state.student);
    const { exam, ...persistable } = state;
    localStorage.setItem(storageKey(exam.id, state.student), JSON.stringify(persistable));
  } catch { /* ignore quota errors */ }
}

function loadLocalState(examId, student) {
  try {
    const raw = localStorage.getItem(storageKey(examId, student));
    return raw ? JSON.parse(raw) : null;
  } catch { return null; }
}

function listLocalAttempts(examId = null) {
  const list = [];
  try {
    for (let i = 0; i < localStorage.length; i++) {
      const k = localStorage.key(i);
      if (!k || !k.startsWith(LS_PREFIX)) continue;
      const parsed = JSON.parse(localStorage.getItem(k) || 'null');
      if (!parsed || parsed.status !== 'in_progress') continue;
      if (examId && parsed.examId !== examId) continue;
      list.push(parsed);
    }
  } catch { /* ignore */ }
  return list.sort((a, b) => (b.lastCheckedAt || b.startedAt || '').localeCompare(a.lastCheckedAt || a.startedAt || ''));
}

function countStateProgress(state, exam) {
  const topics = exam?.topics || [];
  let total = 0, answered = 0, correct = 0;
  topics.forEach((t, ti) => {
    const qs = t.questions || [];
    total += qs.length;
    const sec = state.sections?.[ti];
    if (sec && sec.checked) {
      const vals = Object.values(sec.checked);
      answered += vals.length;
      correct += vals.filter((v) => v.correct).length;
    }
  });
  return { total, answered, correct };
}

function sendBeaconProgress(payload) {
  try {
    const blob = new Blob([JSON.stringify(payload)], { type: 'application/json' });
    if (navigator.sendBeacon) {
      const ok = navigator.sendBeacon('/api/progress', blob);
      if (ok) return;
    }
    fetch('/api/progress', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(payload),
      keepalive: true,
    }).catch(() => {});
  } catch { /* ignore */ }
}

// ---------- Active Student Session ----------
let S = null;
let trackingAttached = false;
let lessonCleanup = null;

function stopLessonTimer() {
  if (lessonCleanup) {
    lessonCleanup();
    lessonCleanup = null;
  }
}

function makeEventId() {
  return `${Date.now()}-${Math.random().toString(36).slice(2, 7)}`;
}

function currentSectionLabel() {
  if (!S || S.activeTopicIndex == null) return 'Sections Hub';
  const t = S.exam?.topics?.[S.activeTopicIndex];
  return t ? t.title : 'Test';
}

function getElapsedSeconds() {
  if (!S) return 0;
  const base = S.accumulatedSeconds || 0;
  const active = S.sessionOpenedAt ? Math.round((Date.now() - S.sessionOpenedAt) / 1000) : 0;
  return base + Math.max(0, active);
}

function syncClockBeforeSave() {
  if (!S) return;
  S.accumulatedSeconds = getElapsedSeconds();
  S.sessionOpenedAt = Date.now();
}

function attachTracking() {
  if (trackingAttached || !S || S.status !== 'in_progress') return;
  trackingAttached = true;

  const isTouchDevice = window.matchMedia && window.matchMedia('(pointer: coarse)').matches;
  let blurTimer = null;

  const recordLeave = (source) => {
    if (!S || S.status !== 'in_progress' || S.pendingAway) return;
    const nowIso = new Date().toISOString();
    const id = makeEventId();
    const sectionTitle = currentSectionLabel();
    S.pendingAway = { id, at: nowIso, ts: Date.now(), sectionTitle, source };
    S.tabSwitches.push({ id, at: nowIso, awaySeconds: null, sectionTitle, source });
    saveLocalState(S);
    sendBeaconProgress({
      action: 'trackEvent',
      examId: S.exam.id,
      attemptId: S.attemptId,
      student: S.student,
      type: 'tab_switch',
      event: { id, at: nowIso, awaySeconds: null, sectionTitle, source },
      durationSeconds: getElapsedSeconds(),
    });
  };

  const recordReturn = () => {
    if (blurTimer) { clearTimeout(blurTimer); blurTimer = null; }
    if (!S || S.status !== 'in_progress' || !S.pendingAway) return;
    const away = S.pendingAway;
    S.pendingAway = null;
    const awaySeconds = Math.max(1, Math.round((Date.now() - away.ts) / 1000));
    const item = S.tabSwitches.find((x) => x.id === away.id);
    if (item) item.awaySeconds = awaySeconds;
    saveLocalState(S);
    sendBeaconProgress({
      action: 'trackEvent',
      examId: S.exam.id,
      attemptId: S.attemptId,
      student: S.student,
      type: 'return',
      eventId: away.id,
      awaySeconds,
      durationSeconds: getElapsedSeconds(),
    });

    updateLiveTrackingBanner();
    const limit = S.exam.settings.tabSwitchLimit ?? 3;
    if (S.activeView === 'test' || S.activeView === 'lesson') {
      if (S.exam.settings.autoSubmitOnSwitch && S.tabSwitches.length >= limit) {
        finishExam(true);
      } else {
        showSwitchWarning(limit, awaySeconds);
      }
    }
  };

  const onVis = () => {
    if (document.visibilityState === 'hidden') recordLeave('visibility');
    else if (document.visibilityState === 'visible') recordReturn();
  };

  const onPageHide = () => {
    if (!S || S.status !== 'in_progress') return;
    syncClockBeforeSave();
    const nowIso = new Date().toISOString();
    const sectionTitle = currentSectionLabel();
    let replaceEventId = null;
    let closeId = makeEventId();

    // If visibilitychange -> hidden fired right before pagehide (<1.5s), treat it as a site close instead of a tab switch
    if (S.pendingAway && (Date.now() - S.pendingAway.ts) < 1500) {
      replaceEventId = S.pendingAway.id;
      closeId = S.pendingAway.id;
      S.tabSwitches = S.tabSwitches.filter((x) => x.id !== replaceEventId);
    }
    S.pendingAway = null;
    S.closedCleanlyByPagehide = true;
    const closeEv = { id: closeId, at: nowIso, source: 'pagehide', sectionTitle };
    S.siteCloses.push(closeEv);
    saveLocalState(S);

    sendBeaconProgress({
      action: 'trackEvent',
      examId: S.exam.id,
      attemptId: S.attemptId,
      student: S.student,
      type: 'site_close',
      replaceEventId,
      event: closeEv,
      durationSeconds: getElapsedSeconds(),
    });
  };

  const onBlur = () => {
    if (isTouchDevice) return;
    if (blurTimer) clearTimeout(blurTimer);
    blurTimer = setTimeout(() => {
      if (!document.hasFocus() && document.visibilityState === 'visible') {
        recordLeave('window_blur');
      }
    }, 220);
  };

  const onFocus = () => {
    if (isTouchDevice) return;
    recordReturn();
  };

  document.addEventListener('visibilitychange', onVis);
  window.addEventListener('pagehide', onPageHide);
  window.addEventListener('blur', onBlur);
  window.addEventListener('focus', onFocus);

  S._detach = () => {
    if (blurTimer) clearTimeout(blurTimer);
    document.removeEventListener('visibilitychange', onVis);
    window.removeEventListener('pagehide', onPageHide);
    window.removeEventListener('blur', onBlur);
    window.removeEventListener('focus', onFocus);
    trackingAttached = false;
  };
}

function detachTracking() {
  if (S && S._detach) {
    S._detach();
    S._detach = null;
  }
  trackingAttached = false;
}

function updateLiveTrackingBanner() {
  const el = document.getElementById('liveTrackingStrip');
  if (!el || !S) return;
  el.innerHTML = renderTrackingChips();
}

function safeMediaUrl(url) {
  const s = String(url || '').trim();
  if (!s) return '';
  if (/^(https?:\/\/|\/|data:(image|audio)\/)/i.test(s)) return s;
  return '';
}

function renderMedia(q) {
  const img = safeMediaUrl(q?.image);
  const aud = safeMediaUrl(q?.audio);
  if (!img && !aud) return '';
  return `<div class="media-box">
    ${img ? `<img src="${esc(img)}" alt="Question image" loading="lazy">` : ''}
    ${aud ? `<audio controls preload="none" src="${esc(aud)}"></audio>` : ''}
  </div>`;
}

function renderDueChip(dueDate) {
  if (!dueDate) return '';
  const today = new Date().toISOString().slice(0, 10);
  const label = new Date(dueDate + 'T00:00:00').toLocaleDateString('en-GB', { day: 'numeric', month: 'short' });
  if (dueDate < today) return `<span class="chip bad">⚠️ Past due (${esc(label)})</span>`;
  if (dueDate === today) return `<span class="chip warn">📅 Due today</span>`;
  return `<span class="chip neutral">📅 Due ${esc(label)}</span>`;
}

function shuffleArr(arr) {
  const a = [...arr];
  for (let i = a.length - 1; i > 0; i--) {
    const j = Math.floor(Math.random() * (i + 1));
    [a[i], a[j]] = [a[j], a[i]];
  }
  return a;
}

let timerInterval = null;
function stopExamTimer() {
  if (timerInterval) {
    clearInterval(timerInterval);
    timerInterval = null;
  }
}

function getRemainingSeconds() {
  const mins = Number(S?.exam?.settings?.timeLimitMinutes || 0);
  if (!mins || !S) return null;
  return Math.max(0, mins * 60 - getElapsedSeconds());
}

function formatTimer(sec) {
  const m = Math.floor(sec / 60);
  const s = sec % 60;
  return `${String(m).padStart(2, '0')}:${String(s).padStart(2, '0')}`;
}

function renderTimerPill() {
  const rem = getRemainingSeconds();
  if (rem == null) return '';
  const cls = rem <= 60 ? 'bad' : rem <= 300 ? 'warn' : '';
  return `<span class="timer-pill ${cls}" id="examTimerPill">⏱ ${formatTimer(rem)} left</span>`;
}

function startExamTimer() {
  stopExamTimer();
  const mins = Number(S?.exam?.settings?.timeLimitMinutes || 0);
  if (!mins || !S || S.status !== 'in_progress') return;
  timerInterval = setInterval(() => {
    if (!S || S.status !== 'in_progress') { stopExamTimer(); return; }
    const rem = getRemainingSeconds();
    const pill = document.getElementById('examTimerPill');
    if (pill && rem != null) {
      pill.textContent = `⏱ ${formatTimer(rem)} left`;
      pill.className = `timer-pill ${rem <= 60 ? 'bad' : rem <= 300 ? 'warn' : ''}`;
    }
    if (rem != null && rem <= 0) {
      stopExamTimer();
      finishExam(true, 'time_up');
    }
  }, 1000);
}

function renderTrackingChips() {
  if (!S) return '';
  const sw = S.tabSwitches.length;
  const cl = S.siteCloses.length;
  return `
    ${renderTimerPill()}
    <span class="chip neutral">⏱ Started: ${esc(fmtTime(S.startedAt))}</span>
    ${S.lastCheckedAt ? `<span class="chip ok">✓ Last saved: ${esc(fmtTime(S.lastCheckedAt))}</span>` : '<span class="chip neutral">⏳ Not checked yet</span>'}
    ${sw > 0 ? `<span class="chip warn">⚠️ Tab switches: ${sw}</span>` : ''}
    ${cl > 0 ? `<span class="chip bad">🚪 Site closes: ${cl}</span>` : ''}
  `;
}

function renderSectionSteps(activeTi) {
  if (!S?.exam?.topics) return '';
  return `<div class="step-strip" title="Section ${activeTi + 1} of ${S.exam.topics.length}">
    ${S.exam.topics.map((t, idx) => {
      const sec = S.sections?.[idx];
      const done = Object.keys(sec?.checked || {}).length >= (t.questions || []).length;
      const cls = idx === activeTi ? 'current' : (done ? 'done' : '');
      return `<span class="step-seg ${cls}"></span>`;
    }).join('')}
  </div>`;
}

export function updateNavBar(routeHash = location.hash || '#/') {
  const isAdmin = routeHash.startsWith('#/admin');
  const isBoard = routeHash.startsWith('#/leaderboard');
  const navStudent = document.getElementById('navStudent');
  const navBoard = document.getElementById('navLeaderboard');
  const navTeacher = document.getElementById('navTeacher');
  const badge = document.getElementById('navUserBadge');
  if (navStudent) navStudent.classList.toggle('active', !isAdmin && !isBoard);
  if (navBoard) navBoard.classList.toggle('active', isBoard);
  if (navTeacher) navTeacher.classList.toggle('active', isAdmin);
  if (badge) {
    if (isAdmin) {
      badge.innerHTML = '';
    } else {
      const name = S?.student || localStorage.getItem(LS_LAST_STUDENT) || '';
      if (name) {
        const init = name.trim().slice(0, 1).toUpperCase();
        badge.innerHTML = `<span class="user-pill" title="Student: ${esc(name)}"><span class="user-avatar">${esc(init)}</span><span>${esc(name.split(' ')[0])}</span></span>`;
      } else {
        badge.innerHTML = '';
      }
    }
  }
}

function showSwitchWarning(limit, awaySeconds) {
  document.querySelectorAll('.modal.switch-modal').forEach((m) => m.remove());
  const n = S.tabSwitches.length;
  const m = document.createElement('div');
  m.className = 'modal switch-modal';
  m.innerHTML = `
    <div class="card">
      <h2 style="margin-top:0">⚠️ Tab / App Switch Recorded (${n})</h2>
      <p>You left the test for <b>${awaySeconds}s</b>. Switching tabs or apps is recorded and shown to your teacher.</p>
      ${S.exam.settings.autoSubmitOnSwitch ? `<p class="warnbox">After ${limit} switches this test submits automatically.</p>` : ''}
      <button class="btn" id="warnOk">Back to test</button>
    </div>`;
  document.body.appendChild(m);
  m.querySelector('#warnOk').onclick = () => m.remove();
}

// ---------- Home ----------
async function viewHome() {
  stopLessonTimer();
  detachTracking();
  updateNavBar('#/');
  app.innerHTML = '<div class="card muted">Loading tests…</div>';
  let exams = [];
  try {
    exams = (await api('/api/exams')).exams;
  } catch (e) {
    app.innerHTML = `<div class="card"><h2>Could not load tests</h2><p class="muted">${esc(e.message)}</p></div>`;
    return;
  }

  const savedList = listLocalAttempts();
  const completedResults = listCompletedResults();
  const examMap = new Map(exams.map((e) => [e.id, e]));
  const savedByExam = new Map();
  for (const st of savedList) {
    if (!savedByExam.has(st.examId)) savedByExam.set(st.examId, st);
  }

  const resultsHtml = completedResults.length ? `
    <div class="card" style="background:#f8fafc">
      <div class="between" style="margin-bottom:8px">
        <h2 style="margin:0">📄 My Submitted Results &amp; Teacher Marks</h2>
        <span class="muted small">Tap to check teacher feedback &amp; marks</span>
      </div>
      <div class="grid-2" style="margin:8px 0 0">
        ${completedResults.slice(0, 4).map((r) => `
          <a class="card exam-card" style="padding:14px;text-decoration:none;color:inherit" href="#/result/${esc(r.examId)}/${esc(r.studentSlug)}/${esc(r.attemptId)}">
            <div class="between">
              <strong>${esc(r.examTitle)}</strong>
              <span class="chip ${r.pendingReviewCount ? 'warn' : 'ok'}">${r.pendingReviewCount ? '⏳ Pending Marking' : `${r.score}/${r.totalMarks}`}</span>
            </div>
            <p class="muted small" style="margin:4px 0 0">Student: <b>${esc(r.student)}</b> · ${esc(fmtDateTime(r.finishedAt))}</p>
          </a>`).join('')}
      </div>
    </div>` : '';

  const resumeHtml = savedList.length ? `
    <div class="card resume-card">
      <div class="between" style="margin-bottom:8px">
        <div>
          <h2 style="margin:0">Continue where you left off</h2>
          <p class="muted small" style="margin:2px 0 0">Saved on this device — pick up right where you stopped.</p>
        </div>
        <span class="chip ok">✓ Ready to resume</span>
      </div>
      <div class="grid-2" style="margin:8px 0 0">
        ${savedList.map((st) => {
          const ex = examMap.get(st.examId);
          const total = ex ? ex.questionCount : (st.totalQuestions || 0);
          let answered = 0;
          Object.values(st.sections || {}).forEach((sec) => {
            answered += Object.keys(sec.checked || {}).length;
          });
          const pct = total ? Math.round((answered / total) * 100) : 0;
          return `
            <div class="card" style="padding:14px;box-shadow:var(--shadow-sm)">
              <div class="between">
                <strong>${esc(st.examTitle || ex?.title || st.examId)}</strong>
                <span class="chip ok">${answered}/${total} saved</span>
              </div>
              <p class="muted small" style="margin:4px 0 8px">Student: <b>${esc(st.student)}</b> · Last saved ${esc(fmtDateTime(st.lastCheckedAt || st.startedAt))}</p>
              <div class="progress"><div style="width:${pct}%"></div></div>
              <button class="btn sm" data-resume-exam="${esc(st.examId)}" data-resume-student="${esc(st.student)}">Continue test →</button>
            </div>`;
        }).join('')}
      </div>
    </div>` : '';

  app.innerHTML = `
    <div class="welcome-hero">
      <div class="hero-deco-left" aria-hidden="true">
        <svg width="78" height="78" viewBox="0 0 80 80" fill="none">
          <rect x="14" y="12" width="46" height="58" rx="8" transform="rotate(-8 14 12)" fill="#fff" stroke="#cbd5e1" stroke-width="2"/>
          <path d="M24 28h22M24 38h18M24 48h14" stroke="#94a3b8" stroke-width="2.5" stroke-linecap="round"/>
          <circle cx="55" cy="58" r="12" fill="#fef3c7" stroke="#f59e0b" stroke-width="2"/>
          <path d="M50 58l3 3 7-7" stroke="#d97706" stroke-width="2.5" stroke-linecap="round" stroke-linejoin="round"/>
        </svg>
      </div>
      <div class="hero-deco-right" aria-hidden="true">
        <svg width="78" height="78" viewBox="0 0 80 80" fill="none">
          <rect x="20" y="10" width="46" height="58" rx="8" transform="rotate(8 20 10)" fill="#fff" stroke="#cbd5e1" stroke-width="2"/>
          <path d="M29 26h20M29 36h22M29 46h16" stroke="#94a3b8" stroke-width="2.5" stroke-linecap="round"/>
          <circle cx="22" cy="22" r="5" fill="#fde047"/>
          <path d="M58 58l2 5 5 2-5 2-2 5-2-5-5-2 5-2 2-5z" fill="#60a5fa"/>
        </svg>
      </div>
      <h1>Welcome! Choose a test</h1>
      <p>Each test is divided into sections. Your progress saves automatically every 2 questions when you click <b>Check questions</b>, so you can continue anytime.</p>
      <span class="autosave-pill">
        <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.5" stroke-linecap="round" stroke-linejoin="round"><path d="M22 11.08V12a10 10 0 1 1-5.93-9.14"/><polyline points="22 4 12 14.01 9 11.01"/></svg>
        Auto-Save Active
      </span>
    </div>
    ${resumeHtml}
    ${resultsHtml}
    <div class="grid-2">
      ${exams.length ? exams.map((e) => {
        const isPractice = e.settings?.feedback === 'instant';
        const timeLimit = Number(e.settings?.timeLimitMinutes || 0);
        const estMins = timeLimit || Math.max(5, Math.round((e.questionCount || 10) * 0.75));
        const saved = savedByExam.get(e.id);
        let savedAns = 0;
        if (saved) Object.values(saved.sections || {}).forEach((s) => { savedAns += Object.keys(s.checked || {}).length; });
        const savedPct = saved && e.questionCount ? Math.round((savedAns / e.questionCount) * 100) : 0;

        return `
        <div class="card exam-card">
          <div>
            <div class="between" style="margin-bottom:8px">
              <div class="chips" style="margin:0">
                ${e.subject ? `<span class="chip">${esc(e.subject)}</span>` : ''}
                ${e.grade !== '' ? `<span class="chip neutral">Grade ${esc(e.grade)}</span>` : ''}
                ${renderDueChip(e.settings?.dueDate)}
              </div>
              <span class="chip ${isPractice ? 'mode-practice' : 'mode-exam'}">
                ${isPractice ? '● Practice Mode' : '⏱ Test Mode'}
              </span>
            </div>
            <h2 style="margin:6px 0">${esc(e.title)}</h2>
            <p class="muted small" style="margin:0">${esc(e.description)}</p>
            <div class="exam-meta">
              <span class="exam-meta-item">📖 <b>${e.topicCount}</b> sections</span>
              <span class="exam-meta-item">❓ <b>${e.questionCount}</b> questions</span>
              <span class="exam-meta-item">⏱ ${timeLimit ? `<b>${timeLimit}m</b> limit` : `~${estMins} mins`}</span>
            </div>
          </div>
          <div class="exam-footer">
            ${saved ? `
              <div style="flex:1;min-width:90px">
                <div class="progress" style="margin:0 0 4px;height:7px"><div style="width:${savedPct}%"></div></div>
                <span class="muted small">${savedAns}/${e.questionCount} saved</span>
              </div>` : '<span class="muted small">Ready to start</span>'}
            <div class="row">
              ${saved ? `<button class="btn sm ghost" data-resume-exam="${esc(e.id)}" data-resume-student="${esc(saved.student)}">Continue →</button>` : ''}
              <a class="btn sm ${isPractice ? 'navy' : ''}" href="#/exam/${esc(e.id)}">${isPractice ? 'Start Practice →' : 'Open Test →'}</a>
            </div>
          </div>
        </div>`;
      }).join('') : '<div class="card"><p class="muted">No tests available yet.</p></div>'}
    </div>`;

  app.querySelectorAll('[data-resume-exam]').forEach((btn) => {
    btn.onclick = () => {
      sessionStorage.setItem('qp_auto_resume', JSON.stringify({
        examId: btn.dataset.resumeExam,
        student: btn.dataset.resumeStudent,
      }));
      location.hash = '#/exam/' + btn.dataset.resumeExam;
    };
  });
}

// ---------- Exam Entry & Resume ----------
async function viewExam(id) {
  stopLessonTimer();
  detachTracking();
  updateNavBar('#/exam/' + id);
  app.innerHTML = '<div class="card muted">Loading test…</div>';
  let exam;
  try { exam = (await api('/api/exam?id=' + encodeURIComponent(id))).exam; }
  catch (e) {
    app.innerHTML = `<div class="card"><h2>Test not found</h2><p class="muted">${esc(e.message)}</p><a class="btn" href="#/">Back to tests</a></div>`;
    return;
  }

  // Check if auto-resuming from Home "Continue" button
  let autoResumeStudent = null;
  try {
    const raw = sessionStorage.getItem('qp_auto_resume');
    if (raw) {
      const parsed = JSON.parse(raw);
      sessionStorage.removeItem('qp_auto_resume');
      if (parsed.examId === exam.id && parsed.student) autoResumeStudent = parsed.student;
    }
  } catch { /* ignore */ }

  if (autoResumeStudent) {
    const local = loadLocalState(exam.id, autoResumeStudent);
    if (local && local.status === 'in_progress') {
      await startOrResumeSession(exam, autoResumeStudent, local);
      return;
    }
  }

  const savedForExam = listLocalAttempts(exam.id);
  const lastStudent = localStorage.getItem(LS_LAST_STUDENT) || '';
  const totalQs = exam.topics.reduce((n, t) => n + t.questions.length, 0);
  const batchSize = exam.settings.questionsPerBatch || 2;

  app.innerHTML = `
    <div class="card hero-card">
      <div class="chips" style="margin-top:0">
        ${exam.subject ? `<span class="chip">${esc(exam.subject)}</span>` : ''}
        ${exam.grade !== '' ? `<span class="chip neutral">Grade ${esc(exam.grade)}</span>` : ''}
        <span class="chip">${exam.topics.length} sections</span>
        <span class="chip">${totalQs} questions</span>
        ${exam.settings.timeLimitMinutes ? `<span class="chip warn">⏱ ${exam.settings.timeLimitMinutes} mins limit</span>` : ''}
        ${renderDueChip(exam.settings.dueDate)}
      </div>
      <h1 style="margin:6px 0">${esc(exam.title)}</h1>
      <p class="muted">${esc(exam.description)}</p>
      <div class="feedback info" style="font-weight:500">
        <b>How this test works:</b><br>
        • The test is divided into <b>${exam.topics.length} separate sections</b> — you can solve each section one by one.<br>
        • Questions appear <b>${batchSize} at a time</b>. Click <b>Check questions</b> to save your progress on this device and send it to your teacher.<br>
        • Switching tabs/apps or closing the site is recorded for your teacher, and your saved progress stays ready when you come back.
      </div>
    </div>

    ${savedForExam.length ? `
      <div class="card resume-card">
        <h2 style="margin-top:0">Saved progress on this device</h2>
        ${savedForExam.map((st) => {
          const p = countStateProgress(st, exam);
          return `
            <div class="between" style="padding:10px 0;border-bottom:1px solid var(--line)">
              <div>
                <b>${esc(st.student)}</b>
                <div class="muted small">${p.answered}/${p.total} questions saved · Last saved ${esc(fmtDateTime(st.lastCheckedAt || st.startedAt))}</div>
              </div>
              <div class="row">
                <button class="btn sm" data-resume-name="${esc(st.student)}">Continue →</button>
                <button class="btn sm ghost" data-discard-name="${esc(st.student)}">Reset</button>
              </div>
            </div>`;
        }).join('')}
      </div>` : ''}

    <div class="card">
      <h2 style="margin-top:0">${savedForExam.length ? 'Or start as a student' : 'Enter your name to start'}</h2>
      <label class="field-label" for="studentName">Student full name</label>
      <input type="text" id="studentName" value="${esc(lastStudent)}" placeholder="Write your full name" autocomplete="name">
      <button class="btn lg" id="startBtn">Start / Continue Test →</button>
      <div id="entryMsg"></div>
    </div>`;

  app.querySelectorAll('[data-resume-name]').forEach((b) => {
    b.onclick = () => {
      const name = b.dataset.resumeName;
      const local = loadLocalState(exam.id, name);
      startOrResumeSession(exam, name, local);
    };
  });

  app.querySelectorAll('[data-discard-name]').forEach((b) => {
    b.onclick = () => {
      if (!confirm(`Clear saved local progress for "${b.dataset.discardName}"?`)) return;
      localStorage.removeItem(storageKey(exam.id, b.dataset.discardName));
      viewExam(id);
    };
  });

  document.getElementById('studentName').onkeydown = (e) => { if (e.key === 'Enter') document.getElementById('startBtn').click(); };
  document.getElementById('startBtn').onclick = async () => {
    const name = document.getElementById('studentName').value.trim();
    if (!name) {
      document.getElementById('entryMsg').innerHTML = '<div class="feedback bad">Please write your name first.</div>';
      return;
    }
    const local = loadLocalState(exam.id, name);
    if (local && local.status === 'in_progress') {
      await startOrResumeSession(exam, name, local);
      return;
    }
    // Check if there is an in-progress attempt on the server for this student
    try {
      const { attempt: serverAttempt } = await api(`/api/progress?examId=${encodeURIComponent(exam.id)}&student=${encodeURIComponent(name)}`);
      if (serverAttempt && serverAttempt.status === 'in_progress') {
        const restored = hydrateFromServer(exam, serverAttempt);
        await startOrResumeSession(exam, name, restored);
        return;
      }
    } catch { /* fallback to fresh start */ }

    await startOrResumeSession(exam, name, null);
  };
}

function hydrateFromServer(exam, a) {
  const sections = {};
  (exam.topics || []).forEach((t, ti) => {
    const checked = {};
    (a.answers || []).filter((ans) => ans.topicIndex === ti).forEach((ans) => {
      checked[ans.questionIndex] = {
        type: ans.type || 'mcq',
        choice: ans.choice,
        text: ans.text ?? null,
        correct: ans.correct,
        correctIndex: ans.correctIndex,
        acceptedAnswers: ans.acceptedAnswers || null,
        explanation: ans.explanation || '',
        seconds: ans.seconds ?? null,
        checkedAt: ans.checkedAt || a.lastCheckedAt || null,
      };
    });
    const lessonInfo = (a.lessons || []).find((l) => l.topicId === t.id || l.title === t.title);
    const batchSize = exam.settings.questionsPerBatch || 2;
    const answeredCount = Object.keys(checked).length;
    const savedOrder = a.shuffleState?.questionOrders?.[ti];
    const savedOptOrders = a.shuffleState?.optionOrders?.[ti];
    sections[ti] = {
      lessonPassed: Boolean(lessonInfo?.quickCheckPassed),
      lessonSeconds: lessonInfo?.seconds || 0,
      scrolledToEnd: Boolean(lessonInfo?.scrolledToEnd),
      quickCheckAttempts: lessonInfo?.quickCheckAttempts || 0,
      batchIndex: Math.floor(answeredCount / batchSize),
      questionOrder: Array.isArray(savedOrder) && savedOrder.length === t.questions.length ? savedOrder : t.questions.map((_, qi) => qi),
      optionOrders: savedOptOrders || {},
      drafts: {},
      checked,
    };
  });
  return {
    attemptId: a.id,
    examId: exam.id,
    examTitle: exam.title,
    student: a.student,
    status: a.status || 'in_progress',
    startedAt: a.startedAt,
    lastCheckedAt: a.lastCheckedAt,
    totalQuestions: a.totalQuestions,
    accumulatedSeconds: a.durationSeconds || 0,
    sections,
    tabSwitches: Array.isArray(a.tabSwitches) ? a.tabSwitches : [],
    siteCloses: Array.isArray(a.siteCloses) ? a.siteCloses : [],
    pendingAway: null,
    closedCleanlyByPagehide: false,
    activeView: 'hub',
    activeTopicIndex: null,
  };
}

async function startOrResumeSession(exam, student, existingLocal) {
  const nowIso = new Date().toISOString();
  const totalQuestions = exam.topics.reduce((n, t) => n + t.questions.length, 0);

  if (existingLocal && existingLocal.status === 'in_progress') {
    S = {
      ...existingLocal,
      exam,
      sessionOpenedAt: Date.now(),
      activeView: 'hub',
      activeTopicIndex: null,
    };

    // Detect if browser tab/app was closed & reopened without sessionStorage alive marker
    const aliveKey = 'qp_alive_' + S.attemptId;
    const wasAliveInTab = sessionStorage.getItem(aliveKey);
    if (!wasAliveInTab) {
      if (S.pendingAway) {
        // Tab was hidden and killed by OS without pagehide; upgrade that leave to a site close
        const pa = S.pendingAway;
        S.tabSwitches = S.tabSwitches.filter((x) => x.id !== pa.id);
        const closeEv = { id: pa.id, at: pa.at, source: 'reopen_after_kill', sectionTitle: pa.sectionTitle };
        S.siteCloses.push(closeEv);
        S.pendingAway = null;
        sendBeaconProgress({
          action: 'trackEvent', examId: exam.id, attemptId: S.attemptId, student: S.student,
          type: 'site_close', replaceEventId: pa.id, event: closeEv,
        });
      } else if (S.closedCleanlyByPagehide) {
        // pagehide already logged this close cleanly
        S.closedCleanlyByPagehide = false;
      } else if (S.hasVisitedOnce) {
        // Fallback if OS killed tab cleanly without pendingAway
        const closeEv = { id: makeEventId(), at: nowIso, source: 'reopen', sectionTitle: 'Resumed session' };
        S.siteCloses.push(closeEv);
        sendBeaconProgress({
          action: 'trackEvent', examId: exam.id, attemptId: S.attemptId, student: S.student,
          type: 'site_close', event: closeEv,
        });
      }
    }
    S.hasVisitedOnce = true;
    sessionStorage.setItem(aliveKey, '1');
    saveLocalState(S);
  } else {
    const attemptId = `${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
    const sections = {};
    const questionOrders = {};
    const optionOrders = {};
    exam.topics.forEach((t, ti) => {
      const baseQs = t.questions.map((_, qi) => qi);
      const qOrder = exam.settings.shuffleQuestions ? shuffleArr(baseQs) : baseQs;
      const optOrders = {};
      t.questions.forEach((q, qi) => {
        if ((q.type || 'mcq') !== 'short' && Array.isArray(q.options)) {
          const baseOpts = q.options.map((_, oi) => oi);
          optOrders[qi] = exam.settings.shuffleOptions ? shuffleArr(baseOpts) : baseOpts;
        }
      });
      questionOrders[ti] = qOrder;
      optionOrders[ti] = optOrders;
      sections[ti] = {
        lessonPassed: false, lessonSeconds: 0, scrolledToEnd: false, quickCheckAttempts: 0,
        batchIndex: 0, questionOrder: qOrder, optionOrders: optOrders, drafts: {}, checked: {},
      };
    });
    S = {
      attemptId,
      examId: exam.id,
      examTitle: exam.title,
      exam,
      student,
      status: 'in_progress',
      startedAt: nowIso,
      lastCheckedAt: null,
      totalQuestions,
      accumulatedSeconds: 0,
      sessionOpenedAt: Date.now(),
      sections,
      tabSwitches: [],
      siteCloses: [],
      pendingAway: null,
      closedCleanlyByPagehide: false,
      hasVisitedOnce: true,
      activeView: 'hub',
      activeTopicIndex: null,
    };
    sessionStorage.setItem('qp_alive_' + attemptId, '1');
    saveLocalState(S);

    post('/api/progress', {
      action: 'start',
      examId: exam.id,
      attemptId,
      student,
      startedAt: nowIso,
      shuffleState: { questionOrders, optionOrders },
    }).catch(() => {});
  }

  attachTracking();
  startExamTimer();
  renderHub();
}

function buildLessonsPayload() {
  return S.exam.topics.map((t, ti) => {
    const sec = S.sections[ti] || {};
    return {
      topicId: t.id,
      title: t.title,
      seconds: sec.lessonSeconds || 0,
      scrolledToEnd: Boolean(sec.scrolledToEnd),
      quickCheckAttempts: sec.quickCheckAttempts || 0,
      quickCheckPassed: Boolean(sec.lessonPassed),
    };
  });
}

// ---------- Sections Hub ----------
function renderHub() {
  stopLessonTimer();
  S.activeView = 'hub';
  S.activeTopicIndex = null;
  saveLocalState(S);
  updateNavBar('#/exam/' + S.exam.id);

  const { exam } = S;
  const { total, answered, correct } = countStateProgress(S, exam);
  const pct = total ? Math.round((answered / total) * 100) : 0;
  const allDone = total > 0 && answered >= total;
  const instant = exam.settings.feedback === 'instant';
  const requireLessons = exam.settings.requireLessons !== false;
  const allFirst = requireLessons && exam.settings.conceptFlow === 'all-first';
  const unpassedLessonIdx = allFirst
    ? exam.topics.findIndex((t, ti) => (Boolean(t.lesson) || (t.quickCheck || []).length > 0) && !S.sections[ti]?.lessonPassed)
    : -1;
  const conceptsLocked = allFirst && unpassedLessonIdx !== -1;

  app.innerHTML = `
    <div class="card hero-card">
      <div class="between">
        <div>
          <span class="chip">${esc(S.student)}</span>
          <h1 style="margin:6px 0 4px">${esc(exam.title)}</h1>
        </div>
        <a class="btn sm ghost" href="#/exam/${esc(exam.id)}">Switch student</a>
      </div>
      <div class="chips" id="liveTrackingStrip">${renderTrackingChips()}</div>
      <div class="between" style="margin-top:8px">
        <span class="small"><b>Overall Progress:</b> ${answered} of ${total} questions saved (${pct}%)${instant && answered > 0 ? ` · Auto-checked right: <b>${correct}/${answered}</b>` : ''}</span>
      </div>
      <div class="progress ${allDone ? 'ok' : ''}"><div style="width:${pct}%"></div></div>
    </div>

    ${conceptsLocked ? `
      <div class="card" style="border-color:var(--brand-border);background:var(--brand-soft)">
        <div class="between">
          <div>
            <h2 style="margin:0;color:var(--brand-dark)">📖 Step 1: Learn the Concepts First</h2>
            <p class="small" style="margin:4px 0 0;color:var(--brand-dark)">Read all concept explanations first to unlock the test sections.</p>
          </div>
          <button class="btn lg" id="startAllConceptsBtn">Start Concept ${unpassedLessonIdx + 1} →</button>
        </div>
      </div>` : ''}

    ${allDone ? `
      <div class="card" style="border-color:var(--ok-border);background:var(--ok-bg)">
        <div class="between">
          <div>
            <h2 style="margin:0;color:var(--ok)">🎉 All sections completed!</h2>
            <p class="small" style="margin:4px 0 0;color:var(--ok)">Submit your completed test to see your final score report.</p>
          </div>
          <button class="btn ok lg" id="finishAllBtn">Finish & Submit Test →</button>
        </div>
      </div>` : ''}

    <h2 style="margin:16px 0 8px">Sections (${exam.topics.length})</h2>
    <p class="muted small" style="margin-top:0">Solve one section at a time. Your progress in each section is saved separately.</p>

    <div class="grid-2">
      ${exam.topics.map((t, ti) => {
        const sec = S.sections[ti] || { checked: {}, lessonPassed: false };
        const qTotal = t.questions.length;
        const checkedList = Object.values(sec.checked || {});
        const qAnswered = checkedList.length;
        const qCorrect = checkedList.filter((c) => c.correct).length;
        const secDone = qTotal > 0 && qAnswered >= qTotal;
        const secPct = qTotal ? Math.round((qAnswered / qTotal) * 100) : 0;
        const hasLesson = requireLessons && (Boolean(t.lesson) || (t.quickCheck || []).length > 0);
        const needLesson = hasLesson && !sec.lessonPassed && qAnswered === 0;

        let statusBadge = '<span class="chip neutral">Not started</span>';
        if (secDone) statusBadge = `<span class="chip ok">Completed${instant ? ` · ${qCorrect}/${qTotal}` : ''}</span>`;
        else if (qAnswered > 0) statusBadge = `<span class="chip warn">In progress · ${qAnswered}/${qTotal}</span>`;
        else if (sec.lessonPassed) statusBadge = '<span class="chip">Concept done</span>';

        const lockedByAllFirst = conceptsLocked && needLesson;
        const btnLabel = secDone
          ? 'Review section'
          : needLesson
            ? 'Read concept & start →'
            : conceptsLocked
              ? '🔒 Finish concepts first'
              : qAnswered > 0
                ? 'Continue section →'
                : 'Start section →';

        return `
          <div class="section-card ${secDone ? 'done' : qAnswered > 0 ? 'active' : ''}">
            <div class="section-head">
              <div style="display:flex;align-items:center;gap:10px">
                <span class="section-num">${ti + 1}</span>
                <div>
                  <strong ${t.lang === 'ur' ? 'dir="rtl" lang="ur"' : ''}>${esc(t.title)}</strong>
                  <div class="muted small">${qTotal} questions${t.lang === 'ur' ? ' · Urdu' : ''}</div>
                </div>
              </div>
              ${statusBadge}
            </div>
            <div class="progress ${secDone ? 'ok' : ''}" style="margin:4px 0"><div style="width:${secPct}%"></div></div>
            <div class="between">
              <span class="muted small">${qAnswered}/${qTotal} checked</span>
              <div class="row">
                ${hasLesson && sec.lessonPassed && !secDone ? `<button class="btn sm ghost" data-lesson-sec="${ti}">Concept</button>` : ''}
                <button class="btn sm ${secDone ? 'secondary' : ''}" data-open-sec="${ti}" ${conceptsLocked && !needLesson && !secDone ? 'disabled' : ''}>${btnLabel}</button>
              </div>
            </div>
          </div>`;
      }).join('')}
    </div>

    ${!allDone && answered > 0 ? `
      <div class="card" style="text-align:center">
        <p class="muted small" style="margin-top:0">Your progress so far (${answered}/${total}) is already saved for your teacher. Finish all sections above before submitting, or submit early if instructed.</p>
        <button class="btn ghost sm" id="finishEarlyBtn">Submit incomplete test early</button>
      </div>` : ''}`;

  const startAllBtn = document.getElementById('startAllConceptsBtn');
  if (startAllBtn) startAllBtn.onclick = () => showSectionLesson(unpassedLessonIdx);

  app.querySelectorAll('[data-open-sec]').forEach((b) => {
    b.onclick = () => openSection(Number(b.dataset.openSec));
  });
  app.querySelectorAll('[data-lesson-sec]').forEach((b) => {
    b.onclick = () => showSectionLesson(Number(b.dataset.lessonSec));
  });
  const finishBtn = document.getElementById('finishAllBtn');
  if (finishBtn) finishBtn.onclick = () => finishExam(false);
  const earlyBtn = document.getElementById('finishEarlyBtn');
  if (earlyBtn) {
    earlyBtn.onclick = () => {
      if (confirm(`You have answered ${answered} of ${total} questions. Submit your test now?`)) {
        finishExam(false);
      }
    };
  }
}

function openSection(ti) {
  const t = S.exam.topics[ti];
  const sec = S.sections[ti];
  const requireLessons = S.exam.settings.requireLessons !== false;
  const hasLesson = requireLessons && (Boolean(t.lesson) || (t.quickCheck || []).length > 0);
  if (hasLesson && !sec.lessonPassed) {
    showSectionLesson(ti);
  } else {
    const batchSize = S.exam.settings.questionsPerBatch || 2;
    const order = Array.isArray(sec.questionOrder) && sec.questionOrder.length === t.questions.length
      ? sec.questionOrder : t.questions.map((_, qi) => qi);
    const totalBatches = Math.ceil(order.length / batchSize);
    // Jump to first unchecked batch
    let targetBatch = 0;
    for (let b = 0; b < totalBatches; b++) {
      const start = b * batchSize;
      const end = Math.min(order.length, start + batchSize);
      let batchAllChecked = true;
      for (let pos = start; pos < end; pos++) {
        if (!sec.checked[order[pos]]) { batchAllChecked = false; break; }
      }
      if (!batchAllChecked) { targetBatch = b; break; }
      targetBatch = b;
    }
    showSectionBatch(ti, targetBatch);
  }
}

// ---------- Lesson View (Per Section) ----------
function showSectionLesson(ti) {
  stopLessonTimer();
  const { exam } = S;
  const t = exam.topics[ti];
  const sec = S.sections[ti];
  S.activeView = 'lesson';
  S.activeTopicIndex = ti;
  saveLocalState(S);

  let visibleSince = document.visibilityState === 'visible' ? Date.now() : null;
  const onVis = () => {
    if (document.visibilityState === 'hidden' && visibleSince) {
      sec.lessonSeconds += (Date.now() - visibleSince) / 1000;
      visibleSince = null;
      saveLocalState(S);
    }
    if (document.visibilityState === 'visible') visibleSince = Date.now();
  };
  document.addEventListener('visibilitychange', onVis);

  const finishTiming = () => {
    if (visibleSince) sec.lessonSeconds += (Date.now() - visibleSince) / 1000;
    visibleSince = null;
    sec.lessonSeconds = Math.round(sec.lessonSeconds);
    document.removeEventListener('visibilitychange', onVis);
    saveLocalState(S);
  };
  lessonCleanup = finishTiming;

  const hasQuick = (t.quickCheck || []).length > 0;

  app.innerHTML = `
    <div style="margin-bottom:8px">
      <button class="btn sm ghost" id="backHubBtn">‹ All Sections</button>
    </div>
    <div class="status-bar">
      <div class="chips" id="liveTrackingStrip" style="margin:0">${renderTrackingChips()}</div>
      <div style="display:flex;align-items:center;gap:10px">
        <span class="small"><b>Section ${ti + 1} of ${exam.topics.length}</b> · Lesson</span>
        ${renderSectionSteps(ti)}
      </div>
    </div>
    <div class="card lesson" ${t.lang === 'ur' ? 'dir="rtl" lang="ur"' : ''}>
      <div class="between" dir="ltr" style="margin-bottom:10px">
        <h1 style="margin:0">${esc(t.title)}</h1>
        <span class="chip">Lesson</span>
      </div>
      ${t.lesson || '<p class="muted">No lesson notes for this section.</p>'}
      <div id="lessonEnd"></div>
    </div>
    ${hasQuick ? `
      <div class="card" id="quickCard">
        <div class="between" style="margin-bottom:6px">
          <h2 style="margin:0">Quick check</h2>
          <span class="muted small">🔒 Pass to unlock Section ${ti + 1} questions</span>
        </div>
        <div id="quickQs"></div>
        <div id="quickFeedback"></div>
        <div class="between" style="margin-top:16px;padding-top:12px;border-top:1px solid var(--line-soft)">
          <button class="btn" id="quickBtn">Check quick answers →</button>
          ${renderSectionSteps(ti)}
        </div>
      </div>` : `
      <div class="card" style="text-align:center">
        <button class="btn lg" id="continueToQsBtn">Start Section ${ti + 1} Questions →</button>
      </div>`}`;

  window.scrollTo(0, 0);
  document.getElementById('backHubBtn').onclick = () => { finishTiming(); renderHub(); };

  const io = new IntersectionObserver((es) => {
    if (es[0].isIntersecting) { sec.scrolledToEnd = true; saveLocalState(S); io.disconnect(); }
  }, { threshold: 0.5 });
  io.observe(document.getElementById('lessonEnd'));

  const afterLessonDestination = () => {
    if (exam.settings.conceptFlow === 'all-first') {
      const nextLessonIdx = exam.topics.findIndex((topic, idx) =>
        idx > ti && (Boolean(topic.lesson) || (topic.quickCheck || []).length > 0) && !S.sections[idx]?.lessonPassed
      );
      if (nextLessonIdx !== -1) return showSectionLesson(nextLessonIdx);
      const anyUnpassed = exam.topics.findIndex((topic, idx) =>
        (Boolean(topic.lesson) || (topic.quickCheck || []).length > 0) && !S.sections[idx]?.lessonPassed
      );
      if (anyUnpassed !== -1) return showSectionLesson(anyUnpassed);
      return renderHub();
    }
    return showSectionBatch(ti, 0);
  };

  if (!hasQuick) {
    document.getElementById('continueToQsBtn').onclick = () => {
      sec.lessonPassed = true;
      finishTiming();
      saveLocalState(S);
      post('/api/progress', {
        action: 'lessonPass', examId: exam.id, attemptId: S.attemptId, student: S.student,
        lessons: buildLessonsPayload(), tabSwitches: S.tabSwitches, siteCloses: S.siteCloses,
        durationSeconds: getElapsedSeconds(),
      }).then((res) => {
        if (res.lastCheckedAt && S) { S.lastCheckedAt = res.lastCheckedAt; saveLocalState(S); }
      }).catch(() => {});
      afterLessonDestination();
    };
    return;
  }

  const picks = new Array(t.quickCheck.length).fill(null);
  const letters = ['A', 'B', 'C', 'D', 'E', 'F'];
  document.getElementById('quickQs').innerHTML = t.quickCheck.map((q, qi) => {
    const qType = q.type || 'mcq';
    const singleCol = qType !== 'short' && (q.options || []).some((o) => String(o).length > 48);
    return `
      <div style="margin:16px 0" ${t.lang === 'ur' ? 'dir="rtl" lang="ur"' : ''}>
        ${renderMedia(q)}
        <p style="font-weight:700;margin-bottom:10px">${qi + 1}. ${esc(q.prompt)}</p>
        ${qType === 'short'
          ? `<input type="text" class="short-answer-input" data-q-short="${qi}" placeholder="Type your answer…">`
          : `<div class="opt-grid ${singleCol ? 'single-col' : ''}">
              ${(q.options || []).map((o, oi) => `
                <button class="opt" data-q="${qi}" data-o="${oi}">
                  <span class="opt-letter">${letters[oi] || oi + 1}</span>
                  <span>${esc(o)}</span>
                </button>`).join('')}
            </div>`}
      </div>`;
  }).join('');

  app.querySelectorAll('.opt[data-q]').forEach((b) => b.onclick = () => {
    picks[+b.dataset.q] = { choice: +b.dataset.o };
    app.querySelectorAll(`.opt[data-q="${b.dataset.q}"]`).forEach((x) => x.classList.toggle('picked', x === b));
  });
  app.querySelectorAll('.short-answer-input[data-q-short]').forEach((inp) => inp.oninput = () => {
    const val = inp.value.trim();
    picks[+inp.dataset.qShort] = val ? { text: val } : null;
  });

  document.getElementById('quickBtn').onclick = async () => {
    if (picks.some((p) => p === null)) {
      document.getElementById('quickFeedback').innerHTML = '<div class="feedback bad">Please answer all quick check questions first.</div>';
      return;
    }
    sec.quickCheckAttempts++;
    const btn = document.getElementById('quickBtn');
    btn.disabled = true;
    btn.textContent = 'Checking…';
    let res;
    try {
      const elapsed = getElapsedSeconds();
      const pendingLesson = {
        topicId: t.id, title: t.title, seconds: sec.lessonSeconds,
        scrolledToEnd: Boolean(sec.scrolledToEnd), quickCheckAttempts: sec.quickCheckAttempts, quickCheckPassed: true,
      };
      const allLessons = buildLessonsPayload().map((l, idx) => idx === ti ? pendingLesson : l);
      res = await post('/api/progress', {
        action: 'checkQuick',
        examId: exam.id,
        attemptId: S.attemptId,
        student: S.student,
        startedAt: S.startedAt,
        topicIndex: ti,
        answers: picks,
        lessons: allLessons,
        tabSwitches: S.tabSwitches,
        siteCloses: S.siteCloses,
        durationSeconds: elapsed,
      });
    } catch (e) {
      btn.disabled = false;
      btn.textContent = 'Check quick answers →';
      document.getElementById('quickFeedback').innerHTML = `<div class="feedback bad">Could not check answers: ${esc(e.message)}</div>`;
      return;
    }

    const fb = document.getElementById('quickFeedback');
    const results = res.results || [];
    if (res.passed) {
      sec.lessonPassed = true;
      finishTiming();
      if (res.lastCheckedAt) S.lastCheckedAt = res.lastCheckedAt;
      saveLocalState(S);
      fb.innerHTML = `<div class="feedback ok">✅ Great job! Concept completed.</div>`;
      setTimeout(afterLessonDestination, 400);
    } else {
      btn.disabled = false;
      btn.textContent = 'Check quick answers →';
      saveLocalState(S);
      fb.innerHTML = results.map((r, qi) => r.correct
        ? `<div class="feedback ok">Q${qi + 1}: ✅ ${esc(r.explanation)}</div>`
        : `<div class="feedback bad">Q${qi + 1}: ❌ Not quite. ${esc(r.explanation)}</div>`).join('');
    }
  };
}

// ---------- Section Questions (2 at a time + Check questions) ----------
function showSectionBatch(ti, batchIdx) {
  stopLessonTimer();
  const { exam } = S;
  const t = exam.topics[ti];
  const sec = S.sections[ti];
  const batchSize = exam.settings.questionsPerBatch || 2;
  const totalQs = t.questions.length;
  const totalBatches = Math.ceil(totalQs / batchSize);
  const bIdx = Math.max(0, Math.min(batchIdx, totalBatches - 1));

  S.activeView = 'test';
  S.activeTopicIndex = ti;
  sec.batchIndex = bIdx;
  saveLocalState(S);

  const order = Array.isArray(sec.questionOrder) && sec.questionOrder.length === totalQs
    ? sec.questionOrder : t.questions.map((_, qi) => qi);
  const start = bIdx * batchSize;
  const end = Math.min(totalQs, start + batchSize);
  const indices = order.slice(start, end);

  const batchShownAt = Date.now();
  const instant = exam.settings.feedback === 'instant';
  const allChecked = indices.every((qi) => Boolean(sec.checked[qi]));
  const checkedCount = Object.keys(sec.checked).length;
  const secPct = totalQs ? Math.round((checkedCount / totalQs) * 100) : 0;
  const letters = ['A', 'B', 'C', 'D', 'E', 'F'];

  const isDraftReady = (qi) => {
    const q = t.questions[qi];
    const qType = q.type || 'mcq';
    if (qType === 'short' || qType === 'writing') {
      const txt = typeof sec.drafts?.[qi] === 'string' ? sec.drafts[qi] : sec.drafts?.[qi]?.text;
      return Boolean(String(txt || '').trim());
    }
    if (qType === 'blanks') {
      const count = q.blankCount || 1;
      const arr = sec.drafts?.[qi]?.blanks || [];
      return arr.length >= count && Array.from({ length: count }, (_, i) => String(arr[i] || '').trim()).every(Boolean);
    }
    return sec.drafts?.[qi] != null;
  };

  const countWords = (s) => (String(s || '').trim().match(/\S+/g) || []).length;

  const renderBlanksSentence = (q, qi, saved, draftBlanks, showFeedback) => {
    const count = q.blankCount || 1;
    const parts = String(q.prompt || '').split(/___+/g);
    const makeInput = (bi) => {
      const val = saved ? (saved.blanks?.[bi] ?? '') : (draftBlanks?.[bi] ?? '');
      const ok = saved?.blankResults?.[bi];
      const cls = showFeedback ? (ok ? 'correct' : 'wrong') : '';
      return `<input type="text" class="blank-inline ${cls}" data-blank-qi="${qi}" data-bi="${bi}" value="${esc(val)}" placeholder="blank ${bi + 1}" ${saved ? 'disabled' : ''}>`;
    };
    if (parts.length > 1) {
      let html = '<div class="blank-sentence">';
      for (let i = 0; i < parts.length; i++) {
        html += esc(parts[i]);
        if (i < parts.length - 1) html += makeInput(i);
      }
      html += '</div>';
      return html;
    }
    let html = `<div class="q-prompt">${esc(q.prompt)}</div><div class="row" style="margin-bottom:8px">`;
    for (let bi = 0; bi < count; bi++) html += makeInput(bi);
    html += '</div>';
    return html;
  };

  app.innerHTML = `
    <div class="between" style="margin-bottom:8px">
      <button class="btn sm ghost" id="backHubBtn">‹ All Sections</button>
      <div class="row">
        ${exam.settings.allowConceptPeek && t.lesson ? `<button class="btn sm secondary" id="peekConceptBtn">📖 Review Concept</button>` : ''}
        <span class="chip">Section ${ti + 1} of ${exam.topics.length}: ${esc(t.title)}</span>
      </div>
    </div>
    <div id="conceptPeekDrawer" style="display:none">
      <div class="card lesson" ${t.lang === 'ur' ? 'dir="rtl" lang="ur"' : ''}>
        <div class="between" dir="ltr" style="margin-bottom:8px">
          <b>📖 Concept: ${esc(t.title)}</b>
          <button class="btn sm ghost" id="closePeekBtn">Hide</button>
        </div>
        ${t.lesson}
      </div>
    </div>

    <div class="status-bar">
      <div style="flex:1;min-width:220px">
        <div class="between" style="margin-bottom:4px">
          <span class="small"><b>Questions ${start + 1}–${end} of ${totalQs}</b> <span class="muted">(Batch ${bIdx + 1}/${totalBatches})</span></span>
          <span class="small muted">${checkedCount}/${totalQs} saved</span>
        </div>
        <div class="progress ${checkedCount >= totalQs ? 'ok' : ''}" style="margin:4px 0 6px"><div style="width:${secPct}%"></div></div>
        <div class="chips" id="liveTrackingStrip" style="margin:0">${renderTrackingChips()}</div>
      </div>
      <div style="display:flex;align-items:center;gap:8px">
        ${renderSectionSteps(ti)}
      </div>
    </div>

    <div id="batchQuestions">
      ${indices.map((qi, posInBatch) => {
        const q = t.questions[qi];
        const qType = q.type || 'mcq';
        const saved = sec.checked[qi];
        const showFeedback = Boolean(saved && qType !== 'writing' && (instant || S.status === 'completed'));
        const blockClass = showFeedback ? (saved.correct ? 'checked-ok' : 'checked-bad') : '';
        const marksLbl = (q.maxMarks || 1) > 1 ? ` · ${q.maxMarks} marks` : '';

        let promptAndBody = '';
        if (qType === 'blanks') {
          const draftBlanks = saved ? (saved.blanks || []) : (sec.drafts?.[qi]?.blanks || []);
          promptAndBody = renderBlanksSentence(q, qi, saved, draftBlanks, showFeedback);
        } else if (qType === 'writing') {
          const draftText = saved ? (saved.text ?? '') : (typeof sec.drafts?.[qi] === 'string' ? sec.drafts[qi] : (sec.drafts?.[qi]?.text ?? ''));
          const wc = countWords(draftText);
          promptAndBody = `
            <div class="q-prompt">${esc(q.prompt)}</div>
            <textarea class="writing-input" data-writing-qi="${qi}" placeholder="Write your full answer here…" ${saved ? 'disabled' : ''}>${esc(draftText)}</textarea>
            <div class="word-count" dir="ltr">
              <span id="wc_${qi}">${wc} word${wc === 1 ? '' : 's'}</span>
              <span>${q.minWords ? `Suggested length: ${q.minWords}+ words` : 'Marked by teacher after submission'}</span>
            </div>`;
        } else if (qType === 'short') {
          const draftText = saved ? (saved.text ?? '') : (typeof sec.drafts?.[qi] === 'string' ? sec.drafts[qi] : (sec.drafts?.[qi]?.text ?? ''));
          const inputCls = showFeedback ? (saved.correct ? 'correct' : 'wrong') : '';
          promptAndBody = `
            <div class="q-prompt">${esc(q.prompt)}</div>
            <input type="text" class="short-answer-input ${inputCls}" data-short-qi="${qi}" value="${esc(draftText)}" placeholder="Type your answer here…" ${saved ? 'disabled' : ''}>
          `;
        } else {
          const opts = q.options || [];
          const optOrder = Array.isArray(sec.optionOrders?.[qi]) && sec.optionOrders[qi].length === opts.length
            ? sec.optionOrders[qi] : opts.map((_, oi) => oi);
          const draftChoice = saved ? saved.choice : (sec.drafts?.[qi] ?? null);
          const singleCol = opts.some((o) => String(o).length > 48);
          promptAndBody = `
            <div class="q-prompt">${esc(q.prompt)}</div>
            <div class="opt-grid ${singleCol ? 'single-col' : ''}">
              ${optOrder.map((origOi, displayIdx) => {
                const opt = opts[origOi];
                let cls = 'opt';
                if (showFeedback) {
                  if (origOi === saved.correctIndex) cls += ' correct';
                  else if (origOi === saved.choice) cls += ' wrong';
                } else if (draftChoice === origOi) {
                  cls += ' picked';
                }
                return `
                  <button class="${cls}" data-qi="${qi}" data-oi="${origOi}" ${saved ? 'disabled' : ''}>
                    <span class="opt-letter">${letters[displayIdx] || displayIdx + 1}</span>
                    <span>${esc(opt)}</span>
                  </button>`;
              }).join('')}
            </div>`;
        }

        let feedbackHtml = '';
        if (saved && qType === 'writing') {
          if (saved.awardedMarks != null) {
            feedbackHtml = `<div class="feedback ok">📝 Marked by teacher: <b>${saved.awardedMarks}/${saved.maxMarks}</b>${saved.teacherComment ? `<div style="font-weight:500;margin-top:4px">${esc(saved.teacherComment)}</div>` : ''}</div>`;
          } else {
            feedbackHtml = `<div class="feedback info">⏳ Saved at ${esc(fmtTime(saved.checkedAt))}. Your teacher will read and mark this (${saved.maxMarks || q.maxMarks || 1} marks).</div>`;
          }
        } else if (showFeedback) {
          const corrText = qType === 'short'
            ? (saved?.acceptedAnswers?.join(' / ') || '—')
            : qType === 'blanks'
              ? (saved?.acceptedBlanks?.map((arr, idx) => `Blank ${idx + 1}: ${(arr || []).join(' / ')}`).join(' · ') || '—')
              : (q.options?.[saved?.correctIndex] ?? '—');
          feedbackHtml = `
            <div class="feedback ${saved.correct ? 'ok' : 'bad'}">
              ${saved.correct ? '✅ Correct!' : `❌ Correct answer: ${esc(corrText)}.`}
              ${saved.explanation ? `<div style="font-weight:500;margin-top:4px">${esc(saved.explanation)}</div>` : ''}
            </div>`;
        } else if (saved) {
          feedbackHtml = `<div class="feedback info">✓ Saved at ${esc(fmtTime(saved.checkedAt))}. Full answer review will unlock when you finish the test.</div>`;
        }

        const typeTag = qType === 'short' ? ' · Short Answer'
          : qType === 'blanks' ? ' · Fill in the Blanks'
            : qType === 'writing' ? ' · Written Q/A' : '';

        return `
          <div class="q-block ${blockClass}" data-qi="${qi}" ${t.lang === 'ur' ? 'dir="rtl" lang="ur"' : ''}>
            <div class="q-header" dir="ltr">
              <span class="q-badge">Question ${start + posInBatch + 1} of ${totalQs}${typeTag}${marksLbl}</span>
              ${saved ? `<span class="chip ${qType === 'writing' ? (saved.awardedMarks != null ? 'ok' : 'warn') : (showFeedback ? (saved.correct ? 'ok' : 'bad') : 'ok')}">${
                qType === 'writing'
                  ? (saved.awardedMarks != null ? `📝 ${saved.awardedMarks}/${saved.maxMarks}` : '⏳ Pending review')
                  : (showFeedback ? (saved.correct ? '✓ Correct' : '✗ Incorrect') : '✓ Saved')
              }</span>` : ''}
            </div>
            ${renderMedia(q)}
            ${promptAndBody}
            ${feedbackHtml}
          </div>`;
      }).join('')}
    </div>

    <div id="batchError"></div>

    <div class="batch-bar">
      <div class="row">
        ${bIdx > 0 ? `<button class="btn secondary sm" id="prevBatchBtn">← Previous</button>` : ''}
        <span class="muted small">${allChecked ? 'This pair is checked & saved.' : `Answer ${indices.length > 1 ? 'all questions above' : 'this question'} and click Check questions to save.`}</span>
      </div>
      <div class="row">
        ${!allChecked ? `
          <button class="btn lg" id="checkBatchBtn" ${indices.some((qi) => !isDraftReady(qi)) ? 'disabled' : ''}>
            Check questions ✓
          </button>` : bIdx + 1 < totalBatches ? `
          <button class="btn lg" id="nextBatchBtn">Next ${Math.min(batchSize, totalQs - end)} questions →</button>` : `
          <button class="btn ok lg" id="completeSectionBtn">Complete Section →</button>`}
      </div>
    </div>`;

  window.scrollTo(0, 0);

  document.getElementById('backHubBtn').onclick = () => renderHub();
  const peekBtn = document.getElementById('peekConceptBtn');
  const peekDrawer = document.getElementById('conceptPeekDrawer');
  if (peekBtn && peekDrawer) {
    peekBtn.onclick = () => { peekDrawer.style.display = peekDrawer.style.display === 'none' ? 'block' : 'none'; };
    document.getElementById('closePeekBtn').onclick = () => { peekDrawer.style.display = 'none'; };
  }
  const prevBtn = document.getElementById('prevBatchBtn');
  if (prevBtn) prevBtn.onclick = () => showSectionBatch(ti, bIdx - 1);

  if (!allChecked) {
    const syncCheckBtn = () => {
      const checkBtn = document.getElementById('checkBatchBtn');
      if (checkBtn) checkBtn.disabled = indices.some((idx) => !isDraftReady(idx));
    };

    app.querySelectorAll('.opt[data-qi]').forEach((btn) => {
      btn.onclick = () => {
        const qi = Number(btn.dataset.qi);
        const oi = Number(btn.dataset.oi);
        if (sec.checked[qi]) return;
        sec.drafts[qi] = oi;
        saveLocalState(S);
        app.querySelectorAll(`.opt[data-qi="${qi}"]`).forEach((x) => x.classList.toggle('picked', Number(x.dataset.oi) === oi));
        syncCheckBtn();
      };
    });

    app.querySelectorAll('.short-answer-input[data-short-qi]').forEach((inp) => {
      inp.oninput = () => {
        const qi = Number(inp.dataset.shortQi);
        if (sec.checked[qi]) return;
        sec.drafts[qi] = { text: inp.value };
        saveLocalState(S);
        syncCheckBtn();
      };
    });

    app.querySelectorAll('.writing-input[data-writing-qi]').forEach((ta) => {
      ta.oninput = () => {
        const qi = Number(ta.dataset.writingQi);
        if (sec.checked[qi]) return;
        sec.drafts[qi] = { text: ta.value };
        const wcEl = document.getElementById('wc_' + qi);
        if (wcEl) {
          const wc = countWords(ta.value);
          wcEl.textContent = `${wc} word${wc === 1 ? '' : 's'}`;
        }
        saveLocalState(S);
        syncCheckBtn();
      };
    });

    app.querySelectorAll('.blank-inline[data-blank-qi]').forEach((inp) => {
      inp.oninput = () => {
        const qi = Number(inp.dataset.blankQi);
        const bi = Number(inp.dataset.bi);
        if (sec.checked[qi]) return;
        if (!sec.drafts[qi] || !Array.isArray(sec.drafts[qi].blanks)) sec.drafts[qi] = { blanks: [] };
        sec.drafts[qi].blanks[bi] = inp.value;
        saveLocalState(S);
        syncCheckBtn();
      };
    });

    document.getElementById('checkBatchBtn').onclick = async () => {
      const checkBtn = document.getElementById('checkBatchBtn');
      const errBox = document.getElementById('batchError');
      errBox.innerHTML = '';
      const perQSeconds = Math.max(1, Math.round((Date.now() - batchShownAt) / 1000 / indices.length));
      const payloadAnswers = indices.map((qi) => {
        const q = t.questions[qi];
        const qType = q.type || 'mcq';
        if (qType === 'short' || qType === 'writing') {
          const txt = typeof sec.drafts?.[qi] === 'string' ? sec.drafts[qi] : sec.drafts?.[qi]?.text;
          return { questionIndex: qi, text: String(txt || '').trim(), choice: null, seconds: perQSeconds };
        }
        if (qType === 'blanks') {
          return { questionIndex: qi, blanks: (sec.drafts?.[qi]?.blanks || []).map((v) => String(v || '').trim()), seconds: perQSeconds };
        }
        return { questionIndex: qi, choice: sec.drafts[qi], seconds: perQSeconds };
      });

      checkBtn.disabled = true;
      checkBtn.textContent = 'Checking & saving…';

      try {
        const res = await post('/api/progress', {
          action: 'checkBatch',
          examId: exam.id,
          attemptId: S.attemptId,
          student: S.student,
          startedAt: S.startedAt,
          topicIndex: ti,
          answers: payloadAnswers,
          lessons: buildLessonsPayload(),
          tabSwitches: S.tabSwitches,
          siteCloses: S.siteCloses,
          durationSeconds: getElapsedSeconds(),
        });

        res.results.forEach((r) => {
          sec.checked[r.questionIndex] = {
            type: r.type || 'mcq',
            choice: r.choice,
            text: r.text ?? null,
            blanks: r.blanks || null,
            blankResults: r.blankResults || null,
            acceptedBlanks: r.acceptedBlanks || null,
            correct: r.correct,
            needsReview: Boolean(r.needsReview),
            maxMarks: r.maxMarks || 1,
            awardedMarks: r.awardedMarks ?? null,
            correctIndex: r.correctIndex,
            acceptedAnswers: r.acceptedAnswers || null,
            explanation: r.explanation || '',
            seconds: perQSeconds,
            checkedAt: res.lastCheckedAt,
          };
          delete sec.drafts[r.questionIndex];
        });
        S.lastCheckedAt = res.lastCheckedAt;
        syncClockBeforeSave();
        saveLocalState(S);
        showSectionBatch(ti, bIdx);
      } catch (e) {
        checkBtn.disabled = false;
        checkBtn.textContent = 'Check questions ✓';
        errBox.innerHTML = `<div class="feedback bad">Could not save progress: ${esc(e.message)}. Please check your internet connection and tap again.</div>`;
      }
    };
  } else {
    const nextBtn = document.getElementById('nextBatchBtn');
    if (nextBtn) nextBtn.onclick = () => showSectionBatch(ti, bIdx + 1);
    const doneBtn = document.getElementById('completeSectionBtn');
    if (doneBtn) doneBtn.onclick = () => showSectionComplete(ti);
  }
}

function showSectionComplete(ti) {
  stopLessonTimer();
  const { exam } = S;
  const t = exam.topics[ti];
  const sec = S.sections[ti];
  const vals = Object.values(sec.checked || {});
  const total = t.questions.length;
  const correct = vals.filter((v) => v.correct).length;
  const instant = exam.settings.feedback === 'instant';
  const progress = countStateProgress(S, exam);
  const allExamDone = progress.answered >= progress.total;

  // Find next incomplete section
  const nextIncompleteIdx = exam.topics.findIndex((topic, idx) => {
    const s = S.sections[idx];
    return Object.keys(s?.checked || {}).length < topic.questions.length;
  });

  app.innerHTML = `
    <div class="card" style="text-align:center">
      <span class="chip ok">Section ${ti + 1} Complete</span>
      <h1 style="margin:10px 0 4px">${esc(t.title)}</h1>
      ${instant
        ? `<div class="score-big" style="margin:10px 0">${correct} / ${total}</div>
           <p class="muted">${Math.round((correct / total) * 100)}% in this section</p>`
        : `<p class="muted">All <b>${total}</b> answers in this section are checked and saved.</p>`}
      <div class="row" style="justify-content:center;margin-top:16px">
        ${allExamDone
          ? `<button class="btn ok lg" id="submitWholeBtn">Finish & Submit Full Test →</button>`
          : nextIncompleteIdx !== -1
            ? `<button class="btn lg" id="nextSecBtn">Next Section: ${esc(exam.topics[nextIncompleteIdx].title)} →</button>`
            : ''}
        <button class="btn secondary" id="backToHubBtn">All Sections</button>
      </div>
    </div>`;

  document.getElementById('backToHubBtn').onclick = () => renderHub();
  const nextSecBtn = document.getElementById('nextSecBtn');
  if (nextSecBtn) nextSecBtn.onclick = () => openSection(nextIncompleteIdx);
  const submitBtn = document.getElementById('submitWholeBtn');
  if (submitBtn) submitBtn.onclick = () => finishExam(false);
}

// ---------- Finalize Full Exam ----------
async function finishExam(autoSubmitted = false, autoSubmitReason = '') {
  if (!S || S.status === 'completed') return;
  stopLessonTimer();
  stopExamTimer();
  detachTracking();
  document.querySelectorAll('.modal').forEach((m) => m.remove());
  app.innerHTML = '<div class="card muted">Submitting final test results…</div>';

  try {
    const { attempt } = await post('/api/progress', {
      action: 'finish',
      examId: S.exam.id,
      attemptId: S.attemptId,
      student: S.student,
      startedAt: S.startedAt,
      durationSeconds: getElapsedSeconds(),
      lessons: buildLessonsPayload(),
      tabSwitches: S.tabSwitches,
      siteCloses: S.siteCloses,
      autoSubmitted,
      autoSubmitReason,
    });

    const examRef = S.exam;
    S.status = 'completed';
    saveLocalState(S);
    sessionStorage.removeItem('qp_alive_' + S.attemptId);
    saveCompletedResult(attempt);
    renderAttemptReport(attempt, examRef, false);
  } catch (e) {
    app.innerHTML = `
      <div class="card">
        <h2>Could not submit</h2>
        <p class="muted">${esc(e.message)}</p>
        <button class="btn" onclick="location.reload()">Try again</button>
      </div>`;
  }
}

function formatStudentAnswerHtml(a) {
  const qType = a.type || 'mcq';
  if (qType === 'writing') {
    const txt = (a.text || '').trim();
    return `<div style="margin-top:6px;padding:10px 12px;border:1px solid var(--line);border-radius:10px;background:#fafbff;white-space:pre-wrap">${txt ? esc(txt) : '<span class="muted">No response written</span>'}</div>`;
  }
  if (qType === 'blanks') {
    const blanks = Array.isArray(a.blanks) ? a.blanks : [];
    const results = Array.isArray(a.blankResults) ? a.blankResults : [];
    const acc = Array.isArray(a.acceptedBlanks) ? a.acceptedBlanks : [];
    return `<div class="chips" style="margin:6px 0 0">${blanks.map((val, bi) => {
      const ok = results[bi];
      const corrText = acc[bi]?.length ? ` (expected: ${acc[bi].join(' / ')})` : '';
      return `<span class="chip ${ok ? 'ok' : 'bad'}">Blank ${bi + 1}: ${esc(val || '—')}${ok ? ' ✓' : corrText}</span>`;
    }).join('')}</div>`;
  }
  if (qType === 'short') {
    const gave = a.text || '—';
    const corr = (a.acceptedAnswers || []).join(' / ') || '—';
    return `
      <div class="small" style="margin-top:4px;color:${a.correct ? 'var(--ok)' : 'var(--bad)'}">Your answer: <b>${esc(gave)}</b></div>
      ${!a.correct ? `<div class="small" style="color:var(--ok)">Correct answer: <b>${esc(corr)}</b></div>` : ''}`;
  }
  const gave = a.options?.[a.choice] ?? '—';
  const corr = a.options?.[a.correctIndex] ?? '—';
  return `
    <div class="small" style="margin-top:4px;color:${a.correct ? 'var(--ok)' : 'var(--bad)'}">Your answer: <b>${esc(gave)}</b></div>
    ${!a.correct ? `<div class="small" style="color:var(--ok)">Correct answer: <b>${esc(corr)}</b></div>` : ''}`;
}

function renderAttemptReport(attempt, examRef, isResultRoute = false) {
  const answers = attempt.answers || [];
  const totalMarks = attempt.totalMarks || attempt.totalQuestions || 0;
  const pendingCount = attempt.pendingReviewCount || 0;
  const wrong = answers.filter((a) => !a.needsReview && !a.correct);
  const practiceWrong = wrong.filter((a) => (a.type || 'mcq') !== 'writing');
  const correctList = answers.filter((a) => !a.needsReview && a.correct);
  const writtenOrMarked = answers.filter((a) => (a.type || 'mcq') === 'writing' || a.awardedMarks != null || a.teacherComment);
  const unanswered = Math.max(0, (attempt.totalQuestions || 0) - (attempt.answered || 0));
  const isPerfect = unanswered === 0 && wrong.length === 0 && pendingCount === 0 && attempt.totalQuestions > 0;
  const rewards = attempt.rewards || { xp: 0, badges: [] };
  const weakSections = (attempt.perTopic || []).filter((p) => {
    const ans = p.answered ?? p.total;
    const tot = p.marksTotal ?? p.total;
    const earned = p.marksEarned ?? p.correct;
    return ans > 0 && tot > 0 && (earned / tot) < 0.6;
  });
  const statusChip = attempt.autoSubmitted
    ? `<span class="chip bad">${attempt.autoSubmitReason === 'time_up' ? '⏱ Time expired' : 'Auto-submitted'}</span>`
    : unanswered > 0
      ? `<span class="chip warn">Submitted (${attempt.answered}/${attempt.totalQuestions} answered)</span>`
      : '<span class="chip ok">Completed</span>';

  const resultHash = `#/result/${encodeURIComponent(attempt.examId)}/${encodeURIComponent(attempt.studentSlug || slugify(attempt.student))}/${encodeURIComponent(attempt.id)}`;
  let reviewFilter = 'all';

  const renderReviewList = () => {
    const box = document.getElementById('studentReviewList');
    if (!box) return;
    const filtered = answers.filter((a) => {
      if (reviewFilter === 'wrong') return !a.needsReview && !a.correct;
      if (reviewFilter === 'correct') return !a.needsReview && a.correct;
      if (reviewFilter === 'written') return (a.type || 'mcq') === 'writing' || a.awardedMarks != null || a.teacherComment;
      return true;
    });
    if (!filtered.length) {
      box.innerHTML = '<p class="muted small" style="margin:8px 0 0">No questions in this filter.</p>';
      return;
    }
    box.innerHTML = filtered.map((a) => {
      const qType = a.type || 'mcq';
      const maxM = a.maxMarks || 1;
      const cls = a.needsReview ? 'pending' : (a.correct ? 'ok' : 'bad');
      const statusBadge = a.needsReview
        ? `<span class="chip warn">⏳ Pending teacher marking (/${maxM} marks)</span>`
        : a.awardedMarks != null
          ? `<span class="chip ${a.correct ? 'ok' : 'warn'}">Teacher Mark: ${a.awardedMarks}/${maxM}</span>`
          : a.correct
            ? `<span class="chip ok">✓ Correct (${maxM}/${maxM})</span>`
            : `<span class="chip bad">✗ Wrong (0/${maxM})</span>`;
      const typeLabel = qType === 'writing' ? 'Written Q/A' : qType === 'blanks' ? 'Blanks' : qType === 'short' ? 'Short' : 'MCQ';
      return `
        <div class="review-card ${cls}">
          <div class="between" style="gap:8px;flex-wrap:wrap">
            <div class="chips" style="margin:0">
              <span class="chip neutral">${esc(a.topicTitle || '')}</span>
              <span class="chip neutral">${typeLabel}</span>
            </div>
            ${statusBadge}
          </div>
          <p style="margin:8px 0 4px;font-weight:700">${esc(a.prompt || `Question ${(a.questionIndex ?? 0) + 1}`)}</p>
          ${formatStudentAnswerHtml(a)}
          ${a.teacherComment ? `<div class="teacher-note"><b>Teacher feedback:</b> ${esc(a.teacherComment)}</div>` : ''}
          ${a.explanation ? `<div class="muted small" style="margin-top:6px">💡 ${esc(a.explanation)}</div>` : ''}
        </div>`;
    }).join('');
  };

  app.innerHTML = `
    <div class="card" style="text-align:center">
      <div class="chips" style="justify-content:center">
        <span class="chip">${esc(attempt.student)}</span>
        <span class="chip neutral">Attempt #${attempt.attemptNumber || 1}</span>
        ${statusChip}
        ${pendingCount > 0 ? `<span class="chip warn">⏳ ${pendingCount} awaiting marks</span>` : attempt.gradedStatus === 'graded' && writtenOrMarked.length ? '<span class="chip ok">✓ Teacher Marked</span>' : ''}
        <span class="xp-pill">⭐ +${rewards.xp || 0} XP</span>
      </div>
      <div class="score-big" style="margin:10px 0 4px">${attempt.score} / ${totalMarks}</div>
      <p style="font-size:18px;margin:4px 0"><b>${attempt.percent}%</b> — ${
        pendingCount > 0
          ? `Auto-marked score so far (${attempt.pendingMarks || 0} written marks pending teacher review)`
          : attempt.percent >= 80 ? 'Excellent work! 🌟'
            : attempt.percent >= 60 ? 'Good job! 👍'
              : attempt.percent >= 40 ? 'Keep practising! 💪'
                : 'Review the lessons and try again. 📖'
      }</p>
      ${(rewards.badges || []).length ? `
        <div class="badge-row">
          ${rewards.badges.map((b) => `<span class="badge-pill">${esc(b.icon)} ${esc(b.label)}</span>`).join('')}
        </div>` : ''}
      <p class="muted small">
        Started: ${esc(fmtDateTime(attempt.startedAt))} · Submitted: ${esc(fmtDateTime(attempt.finishedAt))}<br>
        Time spent: ${fmtDuration(attempt.durationSeconds)} · Tab switches: ${(attempt.tabSwitches || []).length} · Site closes: ${(attempt.siteCloses || []).length}
      </p>
      <div class="row" style="justify-content:center;margin-top:10px">
        <button class="btn sm ghost" id="copyMyResultBtn">🔗 Copy Result Link</button>
        ${isResultRoute ? `<button class="btn sm secondary" id="refreshResultBtn">↻ Check for Teacher Marks</button>` : ''}
      </div>
    </div>

    ${pendingCount > 0 ? `
      <div class="warnbox">
        📝 <b>${pendingCount} short Q/A or creative writing question(s)</b> have been saved for your teacher to review and mark (${attempt.pendingMarks || 0} marks). Reopen your result link later to see your teacher's marks and feedback!
      </div>` : ''}

    ${weakSections.length ? `
      <div class="warnbox">
        📌 <b>Focus areas for revision:</b> ${weakSections.map((w) => `${esc(w.title)} (${w.marksEarned ?? w.correct}/${w.marksTotal ?? w.total})`).join(', ')}
      </div>` : ''}

    <div class="card">
      <h2 style="margin-top:0">Section breakdown</h2>
      <table class="data">
        <tr><th>Section</th><th>Answered</th><th>Marks</th></tr>
        ${(attempt.perTopic || []).map((p) => `
          <tr>
            <td><b>${esc(p.title)}</b></td>
            <td>${p.answered ?? p.total}/${p.total}</td>
            <td><b>${p.marksEarned ?? p.correct}/${p.marksTotal ?? p.total}</b>${p.pendingCount ? ` <span class="chip warn" style="margin-left:6px">⏳ ${p.pendingCount} pending</span>` : ''}</td>
          </tr>`).join('')}
      </table>
    </div>

    ${answers.length ? `
      <div class="card">
        <div class="between" style="margin-bottom:10px;flex-wrap:wrap;gap:8px">
          <h2 style="margin:0">Question-by-Question Review (${answers.length})</h2>
          ${practiceWrong.length ? `<button class="btn sm" id="retryMistakesBtn">🔁 Practice Wrong Answers (${practiceWrong.length})</button>` : ''}
        </div>
        <div class="tabs" id="reviewFilterTabs" style="margin-bottom:12px">
          <button class="tab-btn active" data-rf="all">All (${answers.length})</button>
          <button class="tab-btn" data-rf="wrong">Wrong (${wrong.length})</button>
          <button class="tab-btn" data-rf="correct">Correct (${correctList.length})</button>
          ${writtenOrMarked.length ? `<button class="tab-btn" data-rf="written">Written / Marked (${writtenOrMarked.length})</button>` : ''}
        </div>
        <div id="studentReviewList"></div>
      </div>` : isPerfect
        ? '<div class="card feedback ok">🎉 Perfect score — no mistakes!</div>'
        : attempt.answered === 0
          ? '<div class="card warnbox">No questions were answered in this attempt.</div>'
          : `<div class="card feedback info">✓ No mistakes in the ${attempt.answered} answered question(s) (${unanswered} question(s) left unanswered).</div>`}

    <div class="row">
      <a class="btn" href="#/exam/${esc(attempt.examId)}">Take test again</a>
      ${examRef?.settings?.showLeaderboard !== false ? `<a class="btn secondary" href="#/leaderboard/${esc(attempt.examId)}">🏆 View Leaderboard</a>` : ''}
      <a class="btn ghost" href="#/">All tests</a>
    </div>`;

  renderReviewList();
  document.querySelectorAll('#reviewFilterTabs .tab-btn').forEach((btn) => {
    btn.onclick = () => {
      reviewFilter = btn.dataset.rf;
      document.querySelectorAll('#reviewFilterTabs .tab-btn').forEach((b) => b.classList.toggle('active', b === btn));
      renderReviewList();
    };
  });
  const copyBtn = document.getElementById('copyMyResultBtn');
  if (copyBtn) {
    copyBtn.onclick = async () => {
      const url = `${location.origin}/${resultHash}`;
      try { await navigator.clipboard.writeText(url); copyBtn.textContent = '✓ Result Link Copied'; }
      catch { prompt('Copy your result link:', url); }
      setTimeout(() => { copyBtn.textContent = '🔗 Copy Result Link'; }, 1800);
    };
  }
  const refBtn = document.getElementById('refreshResultBtn');
  if (refBtn) refBtn.onclick = () => viewResult(attempt.examId, attempt.studentSlug || slugify(attempt.student), attempt.id);

  const retryBtn = document.getElementById('retryMistakesBtn');
  if (retryBtn && examRef) retryBtn.onclick = () => startMistakePractice(examRef, practiceWrong);
}

async function viewResult(examId, studentSlug, attemptId) {
  stopLessonTimer();
  stopExamTimer();
  detachTracking();
  updateNavBar('#/results');
  app.innerHTML = '<div class="card muted">Loading submitted result &amp; teacher marks…</div>';
  try {
    const [{ attempt }, { exam }] = await Promise.all([
      api(`/api/progress?examId=${encodeURIComponent(examId)}&student=${encodeURIComponent(studentSlug)}&attemptId=${encodeURIComponent(attemptId)}`),
      api(`/api/exam?id=${encodeURIComponent(examId)}`),
    ]);
    if (attempt?.status === 'completed') saveCompletedResult(attempt);
    renderAttemptReport(attempt, exam, true);
  } catch (e) {
    app.innerHTML = `
      <div class="card">
        <h2>Could not load result</h2>
        <p class="muted">${esc(e.message)}</p>
        <a class="btn" href="#/">Back to Tests</a>
      </div>`;
  }
}

function startMistakePractice(exam, wrongList) {
  let idx = 0;
  let mastered = 0;
  const letters = ['A', 'B', 'C', 'D', 'E', 'F'];

  const renderItem = () => {
    if (idx >= wrongList.length) {
      app.innerHTML = `
        <div class="card" style="text-align:center">
          <span class="chip ok">Mistakes Practice Complete</span>
          <h1 style="margin:10px 0 4px">Great effort! 🌟</h1>
          <p class="muted">You got <b>${mastered} of ${wrongList.length}</b> missed questions right on this retry.</p>
          <div class="row" style="justify-content:center;margin-top:16px">
            <a class="btn" href="#/exam/${esc(exam.id)}">Retake Full Test</a>
            <a class="btn secondary" href="#/">All Tests</a>
          </div>
        </div>`;
      return;
    }

    const item = wrongList[idx];
    const topic = exam.topics?.[item.topicIndex];
    const publicQ = topic?.questions?.[item.questionIndex] || { type: item.type || 'mcq', prompt: item.prompt, options: item.options || [] };
    const qType = publicQ.type || 'mcq';

    app.innerHTML = `
      <div class="between" style="margin-bottom:8px">
        <a class="btn sm ghost" href="#/exam/${esc(exam.id)}">‹ Exit Practice</a>
        <span class="chip warn">🔁 Retry Mistakes · ${idx + 1} of ${wrongList.length}</span>
      </div>
      <div class="progress"><div style="width:${(idx / wrongList.length) * 100}%"></div></div>
      <div class="q-block" ${topic?.lang === 'ur' ? 'dir="rtl" lang="ur"' : ''}>
        <div class="q-header" dir="ltr">
          <span class="q-badge">${esc(item.topicTitle)}</span>
          <span class="muted small">Mastered: ${mastered}/${wrongList.length}</span>
        </div>
        ${renderMedia(publicQ)}
        <div class="q-prompt">${esc(publicQ.prompt)}</div>
        ${qType === 'short'
          ? `<input type="text" class="short-answer-input" id="retryShortInp" placeholder="Type your answer…">`
          : qType === 'blanks'
            ? `<div id="retryBlanksBox">${Array.from({ length: publicQ.blankCount || item.blanks?.length || 1 }, (_, bi) => `<input type="text" class="blank-inline" data-rbi="${bi}" placeholder="blank ${bi + 1}">`).join('')}</div>`
            : `<div class="opt-grid ${(publicQ.options || []).some((o) => String(o).length > 48) ? 'single-col' : ''}">
                ${(publicQ.options || []).map((opt, oi) => `
                  <button class="opt" data-oi="${oi}"><span class="opt-letter">${letters[oi] || oi + 1}</span><span>${esc(opt)}</span></button>
                `).join('')}
              </div>`}
        <div id="retryFb"></div>
        <div class="between" style="margin-top:14px">
          <button class="btn" id="retryCheckBtn">Check answer ✓</button>
          <button class="btn ok" id="retryNextBtn" style="display:none">${idx + 1 < wrongList.length ? 'Next question →' : 'Finish practice →'}</button>
        </div>
      </div>`;

    let picked = null;
    let checked = false;
    app.querySelectorAll('.opt[data-oi]').forEach((b) => {
      b.onclick = () => {
        if (checked) return;
        picked = Number(b.dataset.oi);
        app.querySelectorAll('.opt[data-oi]').forEach((x) => x.classList.toggle('picked', Number(x.dataset.oi) === picked));
      };
    });

    document.getElementById('retryCheckBtn').onclick = async () => {
      const payload = { examId: exam.id, topicIndex: item.topicIndex, kind: 'test', questionIndex: item.questionIndex };
      if (qType === 'short') {
        const txt = document.getElementById('retryShortInp').value.trim();
        if (!txt) return;
        payload.text = txt;
      } else if (qType === 'blanks') {
        const vals = [...app.querySelectorAll('[data-rbi]')].map((el) => el.value.trim());
        if (vals.some((v) => !v)) return;
        payload.blanks = vals;
      } else {
        if (picked === null) return;
        payload.choice = picked;
      }
      const btn = document.getElementById('retryCheckBtn');
      btn.disabled = true;
      try {
        const r = await post('/api/check', payload);
        checked = true;
        if (r.correct) mastered++;
        if (qType === 'short') {
          const inp = document.getElementById('retryShortInp');
          inp.disabled = true;
          inp.classList.add(r.correct ? 'correct' : 'wrong');
        } else if (qType === 'blanks') {
          app.querySelectorAll('[data-rbi]').forEach((el, bi) => {
            el.disabled = true;
            el.classList.add(r.blankResults?.[bi] ? 'correct' : 'wrong');
          });
        } else {
          app.querySelectorAll('.opt[data-oi]').forEach((x) => {
            x.disabled = true;
            const oi = Number(x.dataset.oi);
            if (oi === r.correctIndex) x.classList.add('correct');
            else if (oi === picked) x.classList.add('wrong');
          });
        }
        const corrLabel = qType === 'short'
          ? (r.acceptedAnswers || []).join(' / ')
          : qType === 'blanks'
            ? (r.acceptedBlanks || []).map((a) => (a || []).join(' / ')).join(' | ')
            : publicQ.options?.[r.correctIndex];
        document.getElementById('retryFb').innerHTML = `
          <div class="feedback ${r.correct ? 'ok' : 'bad'}">
            ${r.correct ? '✅ Spot on!' : `❌ Correct answer: ${esc(corrLabel)}.`}
            ${r.explanation ? `<div style="font-weight:500;margin-top:4px">${esc(r.explanation)}</div>` : ''}
          </div>`;
        btn.style.display = 'none';
        document.getElementById('retryNextBtn').style.display = 'inline-flex';
      } catch (e) {
        btn.disabled = false;
        document.getElementById('retryFb').innerHTML = `<div class="feedback bad">${esc(e.message)}</div>`;
      }
    };

    document.getElementById('retryNextBtn').onclick = () => { idx++; renderItem(); };
  };

  renderItem();
}

// ---------- Leaderboard ----------
async function viewLeaderboard(initialExamId = '') {
  stopLessonTimer();
  stopExamTimer();
  detachTracking();
  updateNavBar('#/leaderboard');

  let selectedExam = initialExamId;
  let period = 'all';

  const loadAndRender = async () => {
    app.innerHTML = '<div class="card muted">Loading leaderboard…</div>';
    try {
      const qs = new URLSearchParams({ period });
      if (selectedExam) qs.set('examId', selectedExam);
      const data = await api('/api/leaderboard?' + qs.toString());
      const entries = data.entries || [];
      const top3 = entries.slice(0, 3);
      const medals = ['🥇', '🥈', '🥉'];

      app.innerHTML = `
        <div class="welcome-hero" style="padding:26px 20px;margin-bottom:16px">
          <h1 style="margin:0 0 6px">🏆 Student Leaderboard</h1>
          <p style="margin:0">Top scores, XP points, and focus badges earned across tests.</p>
        </div>

        <div class="card">
          <div class="between" style="margin-bottom:14px">
            <div class="tabs" style="margin:0">
              <button class="tab-btn ${period === 'all' ? 'active' : ''}" id="lbAllBtn">All Time</button>
              <button class="tab-btn ${period === 'week' ? 'active' : ''}" id="lbWeekBtn">This Week</button>
            </div>
            <div style="min-width:220px">
              <select id="lbExamFilter" style="margin:0">
                <option value="">All Tests (Overall XP)</option>
                ${(data.exams || []).map((e) => `<option value="${esc(e.id)}" ${selectedExam === e.id ? 'selected' : ''}>${esc(e.title)}</option>`).join('')}
              </select>
            </div>
          </div>

          ${data.enabled === false ? `
            <div class="feedback info">The teacher has hidden the leaderboard for this test.</div>
          ` : !entries.length ? `
            <p class="muted" style="text-align:center;padding:24px 0">No scores recorded for this view yet.</p>
          ` : `
            <div class="podium-grid">
              ${top3.map((e, i) => `
                <div class="podium-card rank-${i + 1}">
                  <div class="podium-medal">${medals[i]}</div>
                  <h3 style="margin:4px 0">${esc(e.student)}</h3>
                  <div style="font-size:24px;font-weight:800;color:var(--brand-dark)">${e.percent}%</div>
                  <div class="muted small">${e.score}/${e.totalQuestions} · ${fmtDuration(e.durationSeconds)}</div>
                  <div class="chips" style="justify-content:center;margin-top:8px">
                    <span class="xp-pill">⭐ ${e.xp} XP</span>
                    ${(e.badges || []).slice(0, 2).map((b) => `<span class="chip neutral" title="${esc(b.label)}">${esc(b.icon)}</span>`).join('')}
                  </div>
                </div>`).join('')}
            </div>

            <div style="overflow-x:auto">
              <table class="data">
                <thead>
                  <tr>
                    <th>Rank</th>
                    <th>Student</th>
                    <th>Score</th>
                    <th>XP</th>
                    <th>Badges</th>
                    <th>Time</th>
                  </tr>
                </thead>
                <tbody>
                  ${entries.map((e) => `
                    <tr>
                      <td><b>#${e.rank}</b></td>
                      <td><b>${esc(e.student)}</b>${e.testsCount ? ` <span class="muted small">(${e.testsCount} tests)</span>` : ''}</td>
                      <td><b>${e.percent}%</b> <span class="muted small">(${e.score}/${e.totalQuestions})</span></td>
                      <td><span class="xp-pill">⭐ ${e.xp}</span></td>
                      <td>${(e.badges || []).map((b) => `<span title="${esc(b.label)}" style="margin-right:4px">${esc(b.icon)}</span>`).join('') || '<span class="muted">—</span>'}</td>
                      <td class="small">${fmtDuration(e.durationSeconds)}</td>
                    </tr>`).join('')}
                </tbody>
              </table>
            </div>`}
        </div>`;

      document.getElementById('lbAllBtn').onclick = () => { period = 'all'; loadAndRender(); };
      document.getElementById('lbWeekBtn').onclick = () => { period = 'week'; loadAndRender(); };
      document.getElementById('lbExamFilter').onchange = (ev) => { selectedExam = ev.target.value; loadAndRender(); };
    } catch (e) {
      app.innerHTML = `<div class="card feedback bad">Could not load leaderboard: ${esc(e.message)}</div>`;
    }
  };

  loadAndRender();
}

// ---------- Router ----------
function route() {
  const hash = location.hash || '#/';
  const examMatch = hash.match(/^#\/exam\/([\w-]+)/);
  const lbMatch = hash.match(/^#\/leaderboard(?:\/([\w-]+))?/);
  const resMatch = hash.match(/^#\/result\/([\w-]+)\/([\w-]+)\/([\w-]+)/);
  if (S && S.status === 'in_progress') {
    stopLessonTimer();
    stopExamTimer();
    detachTracking();
  }
  if (examMatch) viewExam(examMatch[1]);
  else if (resMatch) viewResult(resMatch[1], resMatch[2], resMatch[3]);
  else if (lbMatch) viewLeaderboard(lbMatch[1] || '');
  else if (hash.startsWith('#/admin')) viewAdmin();
  else viewHome();
}

window.addEventListener('hashchange', route);
route();

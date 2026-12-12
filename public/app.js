import { viewAdmin } from './teacher.js';

export const app = document.getElementById('app');
export const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));

export async function api(path, opts = {}) {
  const { headers, ...rest } = opts;
  const res = await fetch(path, { ...rest, headers: { 'content-type': 'application/json', ...(headers || {}) } });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(data.error || ('Request failed: ' + res.status));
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

function renderTrackingChips() {
  if (!S) return '';
  const sw = S.tabSwitches.length;
  const cl = S.siteCloses.length;
  return `
    <span class="chip neutral">Started: ${esc(fmtTime(S.startedAt))}</span>
    ${S.lastCheckedAt ? `<span class="chip ok">Last saved: ${esc(fmtTime(S.lastCheckedAt))}</span>` : '<span class="chip neutral">Not checked yet</span>'}
    ${sw > 0 ? `<span class="chip warn">Tab switches: ${sw}</span>` : ''}
    ${cl > 0 ? `<span class="chip warn">Site closes: ${cl}</span>` : ''}
  `;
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
  app.innerHTML = '<div class="card muted">Loading tests…</div>';
  let exams = [];
  try {
    exams = (await api('/api/exams')).exams;
  } catch (e) {
    app.innerHTML = `<div class="card"><h2>Could not load tests</h2><p class="muted">${esc(e.message)}</p></div>`;
    return;
  }

  const savedList = listLocalAttempts();
  const examMap = new Map(exams.map((e) => [e.id, e]));

  const resumeHtml = savedList.length ? `
    <div class="card resume-card">
      <h2 style="margin-top:0">Continue where you left off</h2>
      <p class="muted small" style="margin-top:0">Your progress is saved on this device.</p>
      <div class="grid-2" style="margin-bottom:0">
        ${savedList.map((st) => {
          const ex = examMap.get(st.examId);
          const total = ex ? ex.questionCount : (st.totalQuestions || 0);
          let answered = 0;
          Object.values(st.sections || {}).forEach((sec) => {
            answered += Object.keys(sec.checked || {}).length;
          });
          const pct = total ? Math.round((answered / total) * 100) : 0;
          return `
            <div class="card" style="padding:14px">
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
    <div class="card hero-card">
      <h1 style="margin:0 0 6px">Welcome! Choose a test</h1>
      <p class="muted" style="margin:0">Each test is divided into sections. Your progress saves automatically every 2 questions when you click <b>Check questions</b>, so you can continue anytime.</p>
    </div>
    ${resumeHtml}
    <div class="grid-2">
      ${exams.length ? exams.map((e) => `
        <a class="card exam-card" href="#/exam/${esc(e.id)}">
          <div>
            <div class="chips" style="margin-top:0">
              ${e.subject ? `<span class="chip">${esc(e.subject)}</span>` : ''}
              ${e.grade !== '' ? `<span class="chip neutral">Grade ${esc(e.grade)}</span>` : ''}
              <span class="chip ${e.settings?.feedback === 'instant' ? 'ok' : 'neutral'}">${e.settings?.feedback === 'instant' ? 'Practice Mode' : 'Test Mode'}</span>
            </div>
            <h2 style="margin:6px 0">${esc(e.title)}</h2>
            <p class="muted small" style="margin:0 0 12px">${esc(e.description)}</p>
          </div>
          <div class="between" style="padding-top:10px;border-top:1px solid var(--line)">
            <span class="muted small"><b>${e.topicCount}</b> sections · <b>${e.questionCount}</b> questions</span>
            <span style="color:var(--brand);font-weight:700;font-size:14px">Open →</span>
          </div>
        </a>`).join('') : '<div class="card"><p class="muted">No tests available yet.</p></div>'}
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
        choice: ans.choice,
        correct: ans.correct,
        correctIndex: ans.correctIndex,
        explanation: ans.explanation || '',
        seconds: ans.seconds ?? null,
        checkedAt: ans.checkedAt || a.lastCheckedAt || null,
      };
    });
    const lessonInfo = (a.lessons || []).find((l) => l.topicId === t.id || l.title === t.title);
    const batchSize = exam.settings.questionsPerBatch || 2;
    const answeredCount = Object.keys(checked).length;
    sections[ti] = {
      lessonPassed: Boolean(lessonInfo?.quickCheckPassed),
      lessonSeconds: lessonInfo?.seconds || 0,
      scrolledToEnd: Boolean(lessonInfo?.scrolledToEnd),
      quickCheckAttempts: lessonInfo?.quickCheckAttempts || 0,
      batchIndex: Math.floor(answeredCount / batchSize),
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
    exam.topics.forEach((_, ti) => {
      sections[ti] = {
        lessonPassed: false, lessonSeconds: 0, scrolledToEnd: false, quickCheckAttempts: 0,
        batchIndex: 0, drafts: {}, checked: {},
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

    try {
      await post('/api/progress', {
        action: 'start',
        examId: exam.id,
        attemptId,
        student,
        startedAt: nowIso,
      });
    } catch { /* will sync on first checkBatch */ }
  }

  attachTracking();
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

  const { exam } = S;
  const { total, answered, correct } = countStateProgress(S, exam);
  const pct = total ? Math.round((answered / total) * 100) : 0;
  const allDone = total > 0 && answered >= total;
  const instant = exam.settings.feedback === 'instant';
  const requireLessons = exam.settings.requireLessons !== false;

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
        <span class="small"><b>Overall Progress:</b> ${answered} of ${total} questions saved (${pct}%)${instant && answered > 0 ? ` · Score so far: <b>${correct}/${answered}</b>` : ''}</span>
      </div>
      <div class="progress ${allDone ? 'ok' : ''}"><div style="width:${pct}%"></div></div>
    </div>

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
        else if (sec.lessonPassed) statusBadge = '<span class="chip">Lesson done</span>';

        const btnLabel = secDone
          ? 'Review section'
          : needLesson
            ? 'Read lesson & start →'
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
                ${hasLesson && sec.lessonPassed && !secDone ? `<button class="btn sm ghost" data-lesson-sec="${ti}">Lesson</button>` : ''}
                <button class="btn sm ${secDone ? 'secondary' : ''}" data-open-sec="${ti}">${btnLabel}</button>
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
    const totalBatches = Math.ceil(t.questions.length / batchSize);
    // Jump to first unchecked batch
    let targetBatch = 0;
    for (let b = 0; b < totalBatches; b++) {
      const start = b * batchSize;
      const end = Math.min(t.questions.length, start + batchSize);
      let batchAllChecked = true;
      for (let qi = start; qi < end; qi++) {
        if (!sec.checked[qi]) { batchAllChecked = false; break; }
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
    <div class="between" style="margin-bottom:10px">
      <button class="btn sm ghost" id="backHubBtn">← All Sections</button>
      <span class="chip">Section ${ti + 1} of ${exam.topics.length} · Lesson</span>
    </div>
    <div class="chips" id="liveTrackingStrip">${renderTrackingChips()}</div>
    <div class="card lesson" ${t.lang === 'ur' ? 'dir="rtl" lang="ur"' : ''}>
      <h1 style="margin-top:0">${esc(t.title)}</h1>
      ${t.lesson || '<p class="muted">No lesson notes for this section.</p>'}
      <div id="lessonEnd"></div>
    </div>
    ${hasQuick ? `
      <div class="card" id="quickCard">
        <h2 style="margin-top:0">Quick check — pass to unlock Section ${ti + 1} questions</h2>
        <div id="quickQs"></div>
        <div id="quickFeedback"></div>
        <button class="btn" id="quickBtn">Check quick answers</button>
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

  if (!hasQuick) {
    document.getElementById('continueToQsBtn').onclick = async () => {
      sec.lessonPassed = true;
      finishTiming();
      try {
        const res = await post('/api/progress', {
          action: 'lessonPass', examId: exam.id, attemptId: S.attemptId, student: S.student,
          lessons: buildLessonsPayload(), tabSwitches: S.tabSwitches, siteCloses: S.siteCloses,
          durationSeconds: getElapsedSeconds(),
        });
        if (res.lastCheckedAt) S.lastCheckedAt = res.lastCheckedAt;
      } catch { /* local saved */ }
      saveLocalState(S);
      showSectionBatch(ti, 0);
    };
    return;
  }

  const picks = new Array(t.quickCheck.length).fill(null);
  const letters = ['A', 'B', 'C', 'D', 'E', 'F'];
  document.getElementById('quickQs').innerHTML = t.quickCheck.map((q, qi) => `
    <div style="margin:14px 0" ${t.lang === 'ur' ? 'dir="rtl" lang="ur"' : ''}>
      <p style="font-weight:700;margin-bottom:8px">${qi + 1}. ${esc(q.prompt)}</p>
      ${q.options.map((o, oi) => `
        <button class="opt" data-q="${qi}" data-o="${oi}">
          <span class="opt-letter">${letters[oi] || oi + 1}</span>
          <span>${esc(o)}</span>
        </button>`).join('')}
    </div>`).join('');

  app.querySelectorAll('.opt').forEach((b) => b.onclick = () => {
    picks[+b.dataset.q] = +b.dataset.o;
    app.querySelectorAll(`.opt[data-q="${b.dataset.q}"]`).forEach((x) => x.classList.toggle('picked', x === b));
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
    const results = [];
    try {
      for (let qi = 0; qi < t.quickCheck.length; qi++) {
        results.push(await post('/api/check', { examId: exam.id, topicIndex: ti, kind: 'quick', questionIndex: qi, choice: picks[qi] }));
      }
    } catch (e) {
      btn.disabled = false;
      btn.textContent = 'Check quick answers';
      document.getElementById('quickFeedback').innerHTML = `<div class="feedback bad">Could not check answers: ${esc(e.message)}</div>`;
      return;
    }

    const fb = document.getElementById('quickFeedback');
    if (results.every((r) => r.correct)) {
      sec.lessonPassed = true;
      finishTiming();
      try {
        const res = await post('/api/progress', {
          action: 'lessonPass', examId: exam.id, attemptId: S.attemptId, student: S.student,
          lessons: buildLessonsPayload(), tabSwitches: S.tabSwitches, siteCloses: S.siteCloses,
          durationSeconds: getElapsedSeconds(),
        });
        if (res.lastCheckedAt) S.lastCheckedAt = res.lastCheckedAt;
      } catch { /* saved locally */ }
      saveLocalState(S);
      fb.innerHTML = `<div class="feedback ok">✅ Great job! Lesson passed. Opening Section ${ti + 1} questions…</div>`;
      setTimeout(() => showSectionBatch(ti, 0), 750);
    } else {
      btn.disabled = false;
      btn.textContent = 'Check quick answers';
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

  const start = bIdx * batchSize;
  const end = Math.min(totalQs, start + batchSize);
  const indices = [];
  for (let qi = start; qi < end; qi++) indices.push(qi);

  const batchShownAt = Date.now();
  const instant = exam.settings.feedback === 'instant';
  const allChecked = indices.every((qi) => Boolean(sec.checked[qi]));
  const checkedCount = Object.keys(sec.checked).length;
  const secPct = totalQs ? Math.round((checkedCount / totalQs) * 100) : 0;
  const letters = ['A', 'B', 'C', 'D', 'E', 'F'];

  app.innerHTML = `
    <div class="between" style="margin-bottom:8px">
      <button class="btn sm ghost" id="backHubBtn">← All Sections</button>
      <span class="chip">Section ${ti + 1}: ${esc(t.title)}</span>
    </div>

    <div class="card" style="padding:14px 18px;margin-top:6px">
      <div class="between">
        <span class="small"><b>Questions ${start + 1}–${end} of ${totalQs}</b> (Batch ${bIdx + 1} of ${totalBatches})</span>
        <span class="small muted">${checkedCount}/${totalQs} saved in this section</span>
      </div>
      <div class="progress ${checkedCount >= totalQs ? 'ok' : ''}" style="margin:8px 0 6px"><div style="width:${secPct}%"></div></div>
      <div class="chips" id="liveTrackingStrip" style="margin-bottom:0">${renderTrackingChips()}</div>
    </div>

    <div id="batchQuestions">
      ${indices.map((qi) => {
        const q = t.questions[qi];
        const saved = sec.checked[qi];
        const draftChoice = saved ? saved.choice : (sec.drafts?.[qi] ?? null);
        const showFeedback = Boolean(saved && (instant || S.status === 'completed'));
        const blockClass = showFeedback ? (saved.correct ? 'checked-ok' : 'checked-bad') : '';

        return `
          <div class="q-block ${blockClass}" data-qi="${qi}" ${t.lang === 'ur' ? 'dir="rtl" lang="ur"' : ''}>
            <div class="q-header" dir="ltr">
              <span class="q-badge">Question ${qi + 1} of ${totalQs}</span>
              ${saved ? `<span class="chip ${showFeedback ? (saved.correct ? 'ok' : 'bad') : 'ok'}">${showFeedback ? (saved.correct ? '✓ Correct' : '✗ Incorrect') : '✓ Saved'}</span>` : ''}
            </div>
            <div class="q-prompt">${esc(q.prompt)}</div>
            <div class="q-opts">
              ${q.options.map((opt, oi) => {
                let cls = 'opt';
                if (showFeedback) {
                  if (oi === saved.correctIndex) cls += ' correct';
                  else if (oi === saved.choice) cls += ' wrong';
                } else if (draftChoice === oi) {
                  cls += ' picked';
                }
                return `
                  <button class="${cls}" data-qi="${qi}" data-oi="${oi}" ${saved ? 'disabled' : ''}>
                    <span class="opt-letter">${letters[oi] || oi + 1}</span>
                    <span>${esc(opt)}</span>
                  </button>`;
              }).join('')}
            </div>
            ${showFeedback ? `
              <div class="feedback ${saved.correct ? 'ok' : 'bad'}">
                ${saved.correct ? '✅ Correct!' : `❌ Correct answer: ${esc(q.options[saved.correctIndex])}.`}
                ${saved.explanation ? `<div style="font-weight:500;margin-top:4px">${esc(saved.explanation)}</div>` : ''}
              </div>` : saved ? `
              <div class="feedback info">✓ Saved at ${esc(fmtTime(saved.checkedAt))}. Full answer review will unlock when you finish the test.</div>` : ''}
          </div>`;
      }).join('')}
    </div>

    <div id="batchError"></div>

    <div class="batch-bar">
      <div class="row">
        ${bIdx > 0 ? `<button class="btn secondary sm" id="prevBatchBtn">← Previous</button>` : ''}
        <span class="muted small">${allChecked ? 'This pair is checked & saved.' : `Answer ${indices.length > 1 ? 'both questions' : 'this question'} and click Check questions to save.`}</span>
      </div>
      <div class="row">
        ${!allChecked ? `
          <button class="btn lg" id="checkBatchBtn" ${indices.some((qi) => (sec.drafts?.[qi] ?? null) === null) ? 'disabled' : ''}>
            Check questions ✓
          </button>` : bIdx + 1 < totalBatches ? `
          <button class="btn lg" id="nextBatchBtn">Next ${Math.min(batchSize, totalQs - end)} questions →</button>` : `
          <button class="btn ok lg" id="completeSectionBtn">Complete Section →</button>`}
      </div>
    </div>`;

  window.scrollTo(0, 0);

  document.getElementById('backHubBtn').onclick = () => renderHub();
  const prevBtn = document.getElementById('prevBatchBtn');
  if (prevBtn) prevBtn.onclick = () => showSectionBatch(ti, bIdx - 1);

  if (!allChecked) {
    app.querySelectorAll('.opt[data-qi]').forEach((btn) => {
      btn.onclick = () => {
        const qi = Number(btn.dataset.qi);
        const oi = Number(btn.dataset.oi);
        if (sec.checked[qi]) return;
        sec.drafts[qi] = oi;
        saveLocalState(S);
        app.querySelectorAll(`.opt[data-qi="${qi}"]`).forEach((x) => x.classList.toggle('picked', Number(x.dataset.oi) === oi));
        const ready = indices.every((idx) => sec.drafts[idx] != null);
        const checkBtn = document.getElementById('checkBatchBtn');
        if (checkBtn) checkBtn.disabled = !ready;
      };
    });

    document.getElementById('checkBatchBtn').onclick = async () => {
      const checkBtn = document.getElementById('checkBatchBtn');
      const errBox = document.getElementById('batchError');
      errBox.innerHTML = '';
      const perQSeconds = Math.max(1, Math.round((Date.now() - batchShownAt) / 1000 / indices.length));
      const payloadAnswers = indices.map((qi) => ({
        questionIndex: qi,
        choice: sec.drafts[qi],
        seconds: perQSeconds,
      }));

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
            choice: r.choice,
            correct: r.correct,
            correctIndex: r.correctIndex,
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
async function finishExam(autoSubmitted = false) {
  if (!S || S.status === 'completed') return;
  stopLessonTimer();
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
    });

    S.status = 'completed';
    saveLocalState(S);
    sessionStorage.removeItem('qp_alive_' + S.attemptId);

    const wrong = (attempt.answers || []).filter((a) => !a.correct);
    const unanswered = Math.max(0, (attempt.totalQuestions || 0) - (attempt.answered || 0));
    const isPerfect = unanswered === 0 && wrong.length === 0 && attempt.totalQuestions > 0;
    const statusChip = attempt.autoSubmitted
      ? '<span class="chip bad">Auto-submitted</span>'
      : unanswered > 0
        ? `<span class="chip warn">Submitted (${attempt.answered}/${attempt.totalQuestions} answered)</span>`
        : '<span class="chip ok">Completed</span>';

    app.innerHTML = `
      <div class="card" style="text-align:center">
        <div class="chips" style="justify-content:center">
          <span class="chip">${esc(attempt.student)}</span>
          <span class="chip neutral">Attempt #${attempt.attemptNumber}</span>
          ${statusChip}
        </div>
        <div class="score-big" style="margin:10px 0 4px">${attempt.score} / ${attempt.totalQuestions}</div>
        <p style="font-size:18px;margin:4px 0"><b>${attempt.percent}%</b> — ${
          attempt.percent >= 80 ? 'Excellent work! 🌟'
            : attempt.percent >= 60 ? 'Good job! 👍'
              : attempt.percent >= 40 ? 'Keep practising! 💪'
                : 'Review the lessons and try again. 📖'
        }</p>
        <p class="muted small">
          Started: ${esc(fmtDateTime(attempt.startedAt))} · Submitted: ${esc(fmtDateTime(attempt.finishedAt))}<br>
          Time spent: ${fmtDuration(attempt.durationSeconds)} · Tab switches: ${(attempt.tabSwitches || []).length} · Site closes: ${(attempt.siteCloses || []).length}
        </p>
      </div>

      <div class="card">
        <h2 style="margin-top:0">Section breakdown</h2>
        <table class="data">
          <tr><th>Section</th><th>Answered</th><th>Score</th></tr>
          ${(attempt.perTopic || []).map((p) => `
            <tr>
              <td><b>${esc(p.title)}</b></td>
              <td>${p.answered ?? p.total}/${p.total}</td>
              <td><b>${p.correct}/${p.total}</b></td>
            </tr>`).join('')}
        </table>
      </div>

      ${wrong.length ? `
        <div class="card">
          <h2 style="margin-top:0">Review mistakes (${wrong.length})</h2>
          ${wrong.map((a) => `
            <div style="padding:12px 0;border-bottom:1px solid var(--line)">
              <p style="margin:0 0 4px"><b>${esc(a.prompt)}</b> <span class="muted small">(${esc(a.topicTitle)})</span></p>
              <div class="small" style="color:var(--bad)">Your answer: ${esc(a.options?.[a.choice] ?? '—')}</div>
              <div class="small" style="color:var(--ok)">Correct answer: ${esc(a.options?.[a.correctIndex])}</div>
              ${a.explanation ? `<div class="muted small" style="margin-top:3px">${esc(a.explanation)}</div>` : ''}
            </div>`).join('')}
        </div>` : isPerfect
          ? '<div class="card feedback ok">🎉 Perfect score — no mistakes!</div>'
          : attempt.answered === 0
            ? '<div class="card warnbox">No questions were answered in this attempt.</div>'
            : `<div class="card feedback info">✓ No mistakes in the ${attempt.answered} answered question(s) (${unanswered} question(s) left unanswered).</div>`}

      <div class="row">
        <a class="btn" href="#/exam/${esc(S.exam.id)}">Take test again</a>
        <a class="btn secondary" href="#/">All tests</a>
      </div>`;
  } catch (e) {
    app.innerHTML = `
      <div class="card">
        <h2>Could not submit</h2>
        <p class="muted">${esc(e.message)}</p>
        <button class="btn" onclick="location.reload()">Try again</button>
      </div>`;
  }
}

// ---------- Router ----------
function route() {
  const hash = location.hash || '#/';
  const examMatch = hash.match(/^#\/exam\/([\w-]+)/);
  if (S && S.status === 'in_progress') {
    stopLessonTimer();
    detachTracking();
  }
  if (examMatch) viewExam(examMatch[1]);
  else if (hash.startsWith('#/admin')) viewAdmin();
  else viewHome();
}

window.addEventListener('hashchange', route);
route();

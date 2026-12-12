import { app, esc, api, slugify, fmtDateTime, fmtTime, fmtDuration, updateNavBar } from './app.js';

const adminPw = () => sessionStorage.getItem('adminPw') || '';
const adminApi = (path, opts = {}) => api(path, {
  ...opts,
  headers: { 'x-admin-password': adminPw(), ...(opts.headers || {}) },
});
const adminPost = (body) => adminApi('/api/admin', { method: 'POST', body: JSON.stringify(body) });

let activeTab = 'attempts'; // 'attempts' | 'exams' | 'bank'
let selectedAttemptKey = null;
let cachedBankQuestions = null;
let viewAdminGen = 0;

function handleAuthFailure(e, messageBox = null) {
  if (e?.status === 401) {
    sessionStorage.removeItem('adminPw');
    cachedBankQuestions = null;
    app.innerHTML = `<div class="card"><h2>Session expired</h2><p class="muted">${esc(e.message || 'Please log in again.')}</p><button class="btn" id="reloginBtn">Log in again</button></div>`;
    document.getElementById('reloginBtn').onclick = () => viewAdmin();
    return true;
  }
  if (messageBox) {
    messageBox.innerHTML = `<div class="card feedback bad">Could not load data: ${esc(e?.message || 'Network error')}. <button class="btn sm ghost" id="retryTabBtn" style="margin-left:8px">Retry</button></div>`;
    document.getElementById('retryTabBtn')?.addEventListener('click', () => viewAdmin());
  }
  return false;
}

export async function viewAdmin() {
  updateNavBar('#/admin');
  if (!adminPw()) {
    app.innerHTML = `
      <div class="card" style="max-width:440px;margin:30px auto">
        <h1 style="margin-top:0">Teacher Portal</h1>
        <p class="muted small">Enter your teacher password to view live student progress and manage tests.</p>
        <label class="field-label" for="pw">Password</label>
        <input type="password" id="pw" placeholder="Teacher password" autofocus>
        <button class="btn lg" id="loginBtn" style="width:100%">Log in →</button>
        <div id="loginErr"></div>
      </div>`;
    const submitLogin = async () => {
      sessionStorage.setItem('adminPw', document.getElementById('pw').value);
      try {
        await adminPost({ action: 'login' });
        viewAdmin();
      } catch {
        sessionStorage.removeItem('adminPw');
        document.getElementById('loginErr').innerHTML = '<div class="feedback bad">Wrong password. Please try again.</div>';
      }
    };
    document.getElementById('loginBtn').onclick = submitLogin;
    document.getElementById('pw').onkeydown = (e) => { if (e.key === 'Enter') submitLogin(); };
    return;
  }

  const gen = ++viewAdminGen;
  app.innerHTML = '<div class="card muted">Loading teacher dashboard…</div>';
  let exams, attempts, storageWarning;
  try {
    const [exRes, atRes] = await Promise.all([
      adminApi('/api/admin?action=exams'),
      adminApi('/api/admin?action=attempts'),
    ]);
    if (gen !== viewAdminGen) return;
    exams = exRes.exams;
    attempts = atRes.attempts;
    storageWarning = atRes.storageWarning || exRes.storageWarning;
  } catch (e) {
    if (gen !== viewAdminGen) return;
    if (!handleAuthFailure(e)) {
      app.innerHTML = `
        <div class="card">
          <h2>Could not load teacher dashboard</h2>
          <p class="muted">${esc(e?.message || 'Temporary network or server error. Your login is still active.')}</p>
          <button class="btn" id="retryDashBtn">Retry</button>
        </div>`;
      document.getElementById('retryDashBtn').onclick = () => viewAdmin();
    }
    return;
  }

  const inProgressCount = attempts.filter((a) => a.status === 'in_progress').length;
  const completedAttempts = attempts.filter((a) => a.status === 'completed');
  const avgPct = completedAttempts.length
    ? Math.round(completedAttempts.reduce((s, a) => s + (a.percent || 0), 0) / completedAttempts.length)
    : null;

  app.innerHTML = `
    <div class="between">
      <div>
        <h1 style="margin:0">Teacher Dashboard</h1>
        <p class="muted small" style="margin:2px 0 0">Monitor live student progress, tab/close events, and manage tests</p>
      </div>
      <div class="row">
        <button class="btn sm ghost" id="refreshDashBtn">↻ Refresh</button>
        <button class="btn sm" id="topNewExamBtn">+ Create New Test</button>
        <button class="btn sm ghost" id="logoutBtn">Log out</button>
      </div>
    </div>

    ${storageWarning ? `<div class="feedback bad" style="margin-top:12px">⚠️ ${esc(storageWarning)}</div>` : ''}

    <div class="kpi-grid">
      <div class="kpi-card">
        <div class="kpi-icon blue">
          <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"><path d="M17 21v-2a4 4 0 0 0-4-4H5a4 4 0 0 0-4 4v2"/><circle cx="9" cy="7" r="4"/><path d="M23 21v-2a4 4 0 0 0-3-3.87"/><path d="M16 3.13a4 4 0 0 1 0 7.75"/></svg>
        </div>
        <div class="kpi-val">${attempts.length}</div>
        <div class="kpi-lbl">Total Attempts</div>
        <div class="kpi-sub">All recorded sessions</div>
      </div>
      <div class="kpi-card">
        <div class="kpi-icon amber">
          <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"><polyline points="22 12 18 12 15 21 9 3 6 12 2 12"/></svg>
        </div>
        <div class="kpi-val">${inProgressCount}</div>
        <div class="kpi-lbl">In Progress Now</div>
        <div class="kpi-sub">Live status</div>
      </div>
      <div class="kpi-card">
        <div class="kpi-icon green">
          <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"><path d="M22 11.08V12a10 10 0 1 1-5.93-9.14"/><polyline points="22 4 12 14.01 9 11.01"/></svg>
        </div>
        <div class="kpi-val">${completedAttempts.length}</div>
        <div class="kpi-lbl">Completed</div>
        <div class="kpi-sub">Submitted attempts</div>
      </div>
      <div class="kpi-card">
        <div class="kpi-icon purple">
          <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"><line x1="18" y1="20" x2="18" y2="10"/><line x1="12" y1="20" x2="12" y2="4"/><line x1="6" y1="20" x2="6" y2="14"/></svg>
        </div>
        <div class="kpi-val">${avgPct != null ? avgPct + '%' : '—'}</div>
        <div class="kpi-lbl">Avg Completed Score</div>
        <div class="kpi-sub">Class average</div>
      </div>
    </div>

    <div class="tabs">
      <button class="tab-btn ${activeTab === 'attempts' ? 'active' : ''}" id="tabAttempts">Student Progress (${attempts.length})</button>
      <button class="tab-btn ${activeTab === 'exams' ? 'active' : ''}" id="tabExams">Tests & Questions (${exams.length})</button>
      <button class="tab-btn ${activeTab === 'bank' ? 'active' : ''}" id="tabBank">Question Bank</button>
    </div>

    <div id="tabContent"></div>`;

  const switchTab = (tab) => {
    activeTab = tab;
    document.getElementById('tabAttempts')?.classList.toggle('active', tab === 'attempts');
    document.getElementById('tabExams')?.classList.toggle('active', tab === 'exams');
    document.getElementById('tabBank')?.classList.toggle('active', tab === 'bank');
    if (tab === 'attempts') renderAttemptsTab(exams, attempts);
    else if (tab === 'bank') renderBankTab();
    else renderExamsTab(exams);
  };

  document.getElementById('refreshDashBtn').onclick = () => { cachedBankQuestions = null; viewAdmin(); };
  document.getElementById('topNewExamBtn').onclick = () => {
    switchTab('exams');
    document.getElementById('newExamBtn')?.click();
  };
  document.getElementById('logoutBtn').onclick = () => { sessionStorage.removeItem('adminPw'); cachedBankQuestions = null; viewAdmin(); };
  document.getElementById('tabAttempts').onclick = () => switchTab('attempts');
  document.getElementById('tabExams').onclick = () => switchTab('exams');
  document.getElementById('tabBank').onclick = () => switchTab('bank');

  switchTab(activeTab);
}

// ---------- Tab 1: Student Progress & Attempts ----------
function renderAttemptsTab(exams, attempts) {
  const box = document.getElementById('tabContent');
  box.innerHTML = `
    <div class="card">
      <div class="row row-grow">
        <select id="filterExam" style="margin-bottom:0">
          <option value="">All tests</option>
          ${exams.map((e) => `<option value="${esc(e.id)}">${esc(e.title)}</option>`).join('')}
        </select>
        <select id="filterStatus" style="margin-bottom:0">
          <option value="">All statuses</option>
          <option value="in_progress">In Progress</option>
          <option value="completed">Completed</option>
          <option value="pending_review">Needs Teacher Marking</option>
        </select>
        <input type="text" id="filterStudent" placeholder="Search student name…" style="margin-bottom:0">
      </div>
      <div style="overflow-x:auto;margin-top:14px">
        <table class="data">
          <thead>
            <tr>
              <th>Student</th>
              <th>Test</th>
              <th>Status</th>
              <th>Progress / Score</th>
              <th>Started</th>
              <th>Last Checked / Submitted</th>
              <th>Tab Switches</th>
              <th>Site Closes</th>
            </tr>
          </thead>
          <tbody id="attemptRows"></tbody>
        </table>
      </div>
    </div>
    <div id="attemptDetail"></div>`;

  const renderRows = () => {
    const fe = document.getElementById('filterExam').value;
    const fst = document.getElementById('filterStatus').value;
    const fs = document.getElementById('filterStudent').value.toLowerCase();
    const rows = attempts.filter((a) =>
      (!fe || a.examId === fe) &&
      (!fst || (fst === 'pending_review' ? (a.pendingReviewCount || 0) > 0 : a.status === fst)) &&
      (!fs || a.student.toLowerCase().includes(fs))
    );

    document.getElementById('attemptRows').innerHTML = rows.length ? rows.map((a) => {
      const isLive = a.status === 'in_progress';
      const swCount = (a.tabSwitches || []).length;
      const clCount = (a.siteCloses || []).length;
      const lastTs = a.lastCheckedAt || a.finishedAt;
      const sel = selectedAttemptKey === a.key ? 'selected' : '';
      const totMarks = a.totalMarks || a.totalQuestions;
      const pend = a.pendingReviewCount || 0;
      return `
        <tr class="clickable ${sel}" data-key="${esc(a.key)}">
          <td><b>${esc(a.student)}</b> <span class="muted small">#${a.attemptNumber || 1}</span></td>
          <td>${esc(a.examTitle)}</td>
          <td>
            ${isLive ? '<span class="chip warn"><span class="live-dot"></span> In Progress</span>' : '<span class="chip ok">Completed</span>'}
            ${pend > 0 ? `<div style="margin-top:4px"><span class="chip warn">⏳ ${pend} to mark</span></div>` : ''}
          </td>
          <td>
            <b>${a.score}/${totMarks}</b> (${a.percent}%)
            <div class="muted small">${a.answered ?? a.totalQuestions}/${a.totalQuestions} answered</div>
          </td>
          <td class="small">${esc(fmtDateTime(a.startedAt))}</td>
          <td class="small">${lastTs ? esc(fmtDateTime(lastTs)) : '<span class="muted">Not yet</span>'}</td>
          <td><span class="chip ${swCount > 0 ? 'warn' : 'neutral'}">${swCount}</span>${a.autoSubmitted ? ' ⚠️' : ''}</td>
          <td><span class="chip ${clCount > 0 ? 'bad' : 'neutral'}">${clCount}</span></td>
        </tr>`;
    }).join('') : '<tr><td colspan="8" class="muted" style="text-align:center;padding:20px">No student attempts match your filter.</td></tr>';

    box.querySelectorAll('tr.clickable').forEach((tr) => {
      tr.onclick = () => {
        selectedAttemptKey = tr.dataset.key;
        renderRows();
        showAttemptDetail(tr.dataset.key);
      };
    });
  };

  document.getElementById('filterExam').onchange = renderRows;
  document.getElementById('filterStatus').onchange = renderRows;
  document.getElementById('filterStudent').oninput = renderRows;
  renderRows();
  if (selectedAttemptKey && attempts.some((a) => a.key === selectedAttemptKey)) {
    showAttemptDetail(selectedAttemptKey);
  }
}

async function showAttemptDetail(key) {
  const box = document.getElementById('attemptDetail');
  box.innerHTML = '<div class="card muted">Loading attempt details…</div>';
  let a;
  let rubrics = {};
  try {
    const res = await adminApi('/api/admin?action=attempt&key=' + encodeURIComponent(key));
    a = res.attempt;
    rubrics = res.rubrics || {};
  } catch (e) {
    box.innerHTML = `<div class="card feedback bad">${esc(e.message)}</div>`;
    return;
  }

  const answers = a.answers || [];
  const totMarks = a.totalMarks || a.totalQuestions || 0;
  const pendCount = a.pendingReviewCount || 0;
  const pendingList = answers.filter((x) => x.needsReview);
  const wrong = answers.filter((x) => !x.needsReview && !x.correct);
  const correctList = answers.filter((x) => !x.needsReview && x.correct);
  const tabSwitches = a.tabSwitches || [];
  const siteCloses = a.siteCloses || [];
  const rewards = a.rewards || { xp: 0, badges: [] };
  const weakSections = (a.perTopic || []).filter((p) => {
    const ans = p.answered ?? p.total;
    const tot = p.marksTotal ?? p.total;
    const earned = p.marksEarned ?? p.correct;
    return ans > 0 && tot > 0 && (earned / tot) < 0.6;
  });
  const studentSlug = a.studentSlug || slugify(a.student);
  const resultUrl = `${location.origin}/#/result/${encodeURIComponent(a.examId)}/${encodeURIComponent(studentSlug)}/${encodeURIComponent(a.id)}`;

  let reviewFilter = pendingList.length ? 'pending' : 'all';
  const editableOverride = new Set();

  box.innerHTML = `
    <div class="card">
      <div class="between">
        <div>
          <div class="chips" style="margin:0">
            <span class="chip ${a.status === 'in_progress' ? 'warn' : 'ok'}">${a.status === 'in_progress' ? 'In Progress' : 'Completed'}</span>
            ${pendCount > 0 ? `<span class="chip warn">⏳ ${pendCount} waiting for marks (${a.pendingMarks || 0} marks)</span>` : ''}
            <span class="xp-pill">⭐ ${rewards.xp || 0} XP</span>
            ${a.excludeFromLeaderboard ? '<span class="chip neutral">Hidden from Leaderboard</span>' : ''}
          </div>
          <h2 style="margin:6px 0 2px">${esc(a.student)} — ${esc(a.examTitle)} (Attempt #${a.attemptNumber || 1})</h2>
        </div>
        <div class="row">
          <button class="btn sm secondary" id="copyResultLinkBtn">🔗 Copy Student Result Link</button>
          <button class="btn sm ghost" id="toggleLbBtn">${a.excludeFromLeaderboard ? 'Show on Leaderboard' : 'Hide from Leaderboard'}</button>
          <button class="btn sm danger-soft" id="delAttemptBtn">Delete Attempt</button>
        </div>
      </div>

      ${(rewards.badges || []).length ? `
        <div class="chips" style="margin-top:8px">
          ${rewards.badges.map((b) => `<span class="badge-pill">${esc(b.icon)} ${esc(b.label)}</span>`).join('')}
        </div>` : ''}

      ${weakSections.length ? `
        <div class="warnbox" style="margin-top:12px">
          📌 <b>Weakest sections (&lt; 60%):</b> ${weakSections.map((w) => `${esc(w.title)} (${w.marksEarned ?? w.correct}/${w.marksTotal ?? w.total})`).join(', ')}
        </div>` : ''}

      <div class="kpi-grid" style="margin-top:12px">
        <div class="kpi-card"><div class="kpi-val">${a.score}/${totMarks}</div><div class="kpi-lbl">Marks (${a.percent}%) · ${a.answered}/${a.totalQuestions} answered</div></div>
        <div class="kpi-card"><div class="kpi-val" style="font-size:17px">${esc(fmtDateTime(a.startedAt))}</div><div class="kpi-lbl">Started Solving</div></div>
        <div class="kpi-card"><div class="kpi-val" style="font-size:17px">${esc(fmtDateTime(a.lastCheckedAt || a.finishedAt))}</div><div class="kpi-lbl">Last Checked / Submitted</div></div>
        <div class="kpi-card"><div class="kpi-val">${fmtDuration(a.durationSeconds)}</div><div class="kpi-lbl">Active Time</div></div>
      </div>

      <div class="grid-2">
        <div class="card" style="margin:0;background:#fffcf5;border-color:var(--warn-border)">
          <h3 style="margin-top:0">Tab / App Switches (${tabSwitches.length})</h3>
          ${tabSwitches.length ? `<ul class="small" style="margin:0;padding-left:18px">
            ${tabSwitches.map((s) => `<li><b>${esc(fmtDateTime(s.at))}</b>${s.sectionTitle ? ` (${esc(s.sectionTitle)})` : ''}${s.awaySeconds != null ? ` — away ${s.awaySeconds}s` : ''}</li>`).join('')}
          </ul>` : '<p class="muted small" style="margin:0">No tab or app switches recorded.</p>'}
        </div>

        <div class="card" style="margin:0;background:#fef8f8;border-color:var(--bad-border)">
          <h3 style="margin-top:0">Site Closes / Exits (${siteCloses.length})</h3>
          ${siteCloses.length ? `<ul class="small" style="margin:0;padding-left:18px">
            ${siteCloses.map((c) => `<li><b>${esc(fmtDateTime(c.at))}</b>${c.sectionTitle ? ` (${esc(c.sectionTitle)})` : ''} <span class="muted">(${c.source === 'pagehide' ? 'closed tab/app' : 'reopened after exit'})</span></li>`).join('')}
          </ul>` : '<p class="muted small" style="margin:0">No site closes recorded.</p>'}
        </div>
      </div>

      <h3 style="margin:18px 0 8px">Section Progress</h3>
      <div style="overflow-x:auto">
        <table class="data">
          <thead><tr><th>Section</th><th>Answered</th><th>Marks</th><th>Lesson</th></tr></thead>
          <tbody>
            ${(a.perTopic || []).map((p) => {
              const l = (a.lessons || []).find((x) => x.topicId === p.topicId || x.title === p.title);
              return `<tr>
                <td><b>${esc(p.title)}</b></td>
                <td>${p.answered ?? p.total}/${p.total}</td>
                <td><b>${p.marksEarned ?? p.correct}/${p.marksTotal ?? p.total}</b>${p.pendingCount ? ` <span class="chip warn">⏳ ${p.pendingCount} pending</span>` : ''}</td>
                <td class="small">${l ? `${l.quickCheckPassed ? '✅ Passed' : 'In progress'} · ${l.seconds}s · ${l.scrolledToEnd ? 'Scrolled' : 'Not scrolled'}` : '<span class="muted">—</span>'}</td>
              </tr>`;
            }).join('')}
          </tbody>
        </table>
      </div>

      <div class="between" style="margin:20px 0 8px;flex-wrap:wrap;gap:8px">
        <h3 style="margin:0">Questions &amp; Teacher Marking (${answers.length})</h3>
        <button class="btn ok sm" id="saveAllGradesBtn" style="display:none">Save Marks &amp; Feedback ✓</button>
      </div>
      <div class="tabs" id="adminReviewTabs" style="margin-bottom:10px">
        <button class="tab-btn ${reviewFilter === 'all' ? 'active' : ''}" data-arf="all">All (${answers.length})</button>
        ${pendingList.length ? `<button class="tab-btn ${reviewFilter === 'pending' ? 'active' : ''}" data-arf="pending">Needs Marking (${pendingList.length})</button>` : ''}
        <button class="tab-btn ${reviewFilter === 'wrong' ? 'active' : ''}" data-arf="wrong">Wrong (${wrong.length})</button>
        <button class="tab-btn ${reviewFilter === 'correct' ? 'active' : ''}" data-arf="correct">Correct (${correctList.length})</button>
      </div>
      <div id="adminGradeMsg"></div>
      <div id="adminReviewList"></div>
    </div>`;

  const draftGrades = new Map();
  answers.forEach((x) => {
    const k = `${x.topicIndex}:${x.questionIndex}`;
    draftGrades.set(k, {
      topicIndex: x.topicIndex,
      questionIndex: x.questionIndex,
      awardedMarks: x.awardedMarks != null ? x.awardedMarks : (x.needsReview ? '' : null),
      teacherComment: x.teacherComment || '',
    });
  });

  const renderAdminAnswers = () => {
    const listBox = document.getElementById('adminReviewList');
    const saveBtn = document.getElementById('saveAllGradesBtn');
    const filtered = answers.filter((x) => {
      if (reviewFilter === 'pending') return x.needsReview;
      if (reviewFilter === 'wrong') return !x.needsReview && !x.correct;
      if (reviewFilter === 'correct') return !x.needsReview && x.correct;
      return true;
    });

    const hasMarkable = filtered.some((x) => {
      const k = `${x.topicIndex}:${x.questionIndex}`;
      return x.needsReview || (x.type || 'mcq') === 'writing' || x.awardedMarks != null || editableOverride.has(k);
    });
    saveBtn.style.display = hasMarkable || [...draftGrades.values()].some((g) => g.awardedMarks !== null && g.awardedMarks !== '') ? 'inline-flex' : 'none';

    if (!filtered.length) {
      listBox.innerHTML = '<p class="muted small">No questions match this filter.</p>';
      return;
    }

    listBox.innerHTML = filtered.map((x) => {
      const k = `${x.topicIndex}:${x.questionIndex}`;
      const qType = x.type || 'mcq';
      const maxM = x.maxMarks || 1;
      const g = draftGrades.get(k) || { awardedMarks: null, teacherComment: '' };
      const rubricInfo = rubrics[k] || {};
      const showMarkControls = x.needsReview || qType === 'writing' || x.awardedMarks != null || editableOverride.has(k);
      const cls = x.needsReview ? 'pending' : (x.correct ? 'ok' : 'bad');

      let ansHtml = '';
      if (qType === 'writing') {
        const txt = (x.text || '').trim();
        const words = txt ? txt.split(/\s+/).length : 0;
        ansHtml = `
          <div style="margin:8px 0;padding:10px 12px;border:1px solid var(--line);border-radius:10px;background:#fafbff;white-space:pre-wrap">${txt ? esc(txt) : '<span class="muted">Student left this blank</span>'}</div>
          <div class="muted small">Word count: ${words}${x.seconds != null ? ` · Time on section: ${x.seconds}s` : ''}</div>`;
      } else if (qType === 'blanks') {
        const blanks = Array.isArray(x.blanks) ? x.blanks : [];
        const resArr = Array.isArray(x.blankResults) ? x.blankResults : [];
        const accArr = Array.isArray(x.acceptedBlanks) ? x.acceptedBlanks : [];
        ansHtml = `<div class="chips" style="margin:6px 0 0">${blanks.map((val, bi) => {
          const ok = resArr[bi];
          const exp = accArr[bi]?.length ? ` (expected: ${accArr[bi].join(' / ')})` : '';
          return `<span class="chip ${ok ? 'ok' : 'bad'}">Blank ${bi + 1}: ${esc(val || '—')}${ok ? ' ✓' : exp}</span>`;
        }).join('')}</div>`;
      } else if (qType === 'short') {
        ansHtml = `<div class="small" style="margin-top:4px"><span style="color:${x.correct ? 'var(--ok)' : 'var(--bad)'}">Gave: ${esc(x.text || '—')}</span> · <span style="color:var(--ok)">Expected: ${esc((x.acceptedAnswers || []).join(' / ') || '—')}</span></div>`;
      } else {
        ansHtml = `<div class="small" style="margin-top:4px"><span style="color:${x.correct ? 'var(--ok)' : 'var(--bad)'}">Gave: ${esc(x.options?.[x.choice] ?? '—')}</span> · <span style="color:var(--ok)">Correct: ${esc(x.options?.[x.correctIndex] ?? '—')}</span></div>`;
      }

      return `
        <div class="review-card ${cls}">
          <div class="between" style="gap:8px;flex-wrap:wrap">
            <div class="chips" style="margin:0">
              <span class="chip neutral">${esc(x.topicTitle)}</span>
              <span class="chip neutral">${qType.toUpperCase()}</span>
              ${x.needsReview
                ? `<span class="chip warn">⏳ Needs marking (/${maxM})</span>`
                : x.awardedMarks != null
                  ? `<span class="chip ${x.correct ? 'ok' : 'warn'}">Marked: ${x.awardedMarks}/${maxM}</span>`
                  : x.correct
                    ? `<span class="chip ok">✓ Correct (${maxM}/${maxM})</span>`
                    : `<span class="chip bad">✗ Wrong (0/${maxM})</span>`}
            </div>
            ${!showMarkControls ? `<button class="btn sm ghost" data-override-mark="${k}">✏️ Mark / Comment</button>` : ''}
          </div>
          <p style="margin:8px 0 4px;font-weight:700">${esc(x.prompt)}</p>
          ${ansHtml}
          ${(rubricInfo.rubric || rubricInfo.sampleAnswer) ? `
            <div class="muted small" style="margin-top:6px;padding:8px 10px;background:#f8fafc;border-radius:8px;border:1px solid var(--line)">
              ${rubricInfo.rubric ? `<div><b>Marking Guide:</b> ${esc(rubricInfo.rubric)}</div>` : ''}
              ${rubricInfo.sampleAnswer ? `<div><b>Model Answer:</b> ${esc(rubricInfo.sampleAnswer)}</div>` : ''}
            </div>` : ''}
          ${showMarkControls ? `
            <div class="grid-2" style="margin:10px 0 0;gap:10px">
              <div>
                <label class="field-label">Marks Awarded (0 – ${maxM})</label>
                <input type="number" min="0" max="${maxM}" step="0.5" data-grade-marks="${k}" value="${g.awardedMarks === null || g.awardedMarks === '' ? '' : Number(g.awardedMarks)}" placeholder="0 to ${maxM}" style="margin:0">
              </div>
              <div>
                <label class="field-label">Teacher Feedback (visible to student)</label>
                <input type="text" data-grade-comment="${k}" value="${esc(g.teacherComment || '')}" placeholder="e.g. Great idea, watch spelling!" style="margin:0">
              </div>
            </div>` : (x.teacherComment ? `<div class="teacher-note"><b>Teacher note:</b> ${esc(x.teacherComment)}</div>` : '')}
        </div>`;
    }).join('');

    listBox.querySelectorAll('[data-override-mark]').forEach((btn) => {
      btn.onclick = () => {
        editableOverride.add(btn.dataset.overrideMark);
        saveBtn.style.display = 'inline-flex';
        renderAdminAnswers();
      };
    });
    listBox.querySelectorAll('[data-grade-marks]').forEach((inp) => {
      inp.oninput = () => {
        const entry = draftGrades.get(inp.dataset.gradeMarks);
        if (entry) entry.awardedMarks = inp.value === '' ? '' : Number(inp.value);
      };
    });
    listBox.querySelectorAll('[data-grade-comment]').forEach((inp) => {
      inp.oninput = () => {
        const entry = draftGrades.get(inp.dataset.gradeComment);
        if (entry) entry.teacherComment = inp.value;
      };
    });
  };

  renderAdminAnswers();

  document.querySelectorAll('#adminReviewTabs .tab-btn').forEach((btn) => {
    btn.onclick = () => {
      reviewFilter = btn.dataset.arf;
      document.querySelectorAll('#adminReviewTabs .tab-btn').forEach((b) => b.classList.toggle('active', b === btn));
      renderAdminAnswers();
    };
  });

  document.getElementById('saveAllGradesBtn').onclick = async () => {
    const grades = [];
    for (const [k, entry] of draftGrades.entries()) {
      const orig = answers.find((x) => `${x.topicIndex}:${x.questionIndex}` === k);
      if (!orig) continue;
      const hasNumericMark = entry.awardedMarks !== '' && entry.awardedMarks !== null && Number.isFinite(Number(entry.awardedMarks));
      const commentChanged = (entry.teacherComment || '') !== (orig.teacherComment || '');
      const wasEditable = orig.needsReview || (orig.type || 'mcq') === 'writing' || editableOverride.has(k);
      if (!hasNumericMark && !commentChanged) continue;
      if (wasEditable || hasNumericMark || commentChanged) {
        const gObj = { topicIndex: entry.topicIndex, questionIndex: entry.questionIndex, teacherComment: entry.teacherComment };
        if (hasNumericMark) gObj.awardedMarks = Number(entry.awardedMarks);
        else if (orig.awardedMarks != null) gObj.awardedMarks = orig.awardedMarks;
        else if (!orig.needsReview) gObj.awardedMarks = orig.correct ? (orig.maxMarks || 1) : 0;
        if (gObj.awardedMarks !== undefined) grades.push(gObj);
      }
    }
    const msg = document.getElementById('adminGradeMsg');
    if (!grades.length) {
      msg.innerHTML = '<div class="feedback warn">Enter marks for at least one question before saving.</div>';
      return;
    }
    const btn = document.getElementById('saveAllGradesBtn');
    btn.disabled = true;
    msg.innerHTML = '';
    try {
      await adminPost({ action: 'gradeAttempt', key, grades });
      await showAttemptDetail(key);
      const msgAfter = document.getElementById('adminGradeMsg');
      if (msgAfter) msgAfter.innerHTML = '<div class="feedback ok">✅ Marks &amp; feedback saved! Student score updated.</div>';
    } catch (e) {
      btn.disabled = false;
      msg.innerHTML = `<div class="feedback bad">${esc(e.message)}</div>`;
    }
  };

  box.scrollIntoView({ behavior: 'smooth', block: 'nearest' });
  document.getElementById('copyResultLinkBtn').onclick = async () => {
    const btn = document.getElementById('copyResultLinkBtn');
    try { await navigator.clipboard.writeText(resultUrl); btn.textContent = '✓ Copied Result Link'; }
    catch { prompt('Copy student result link:', resultUrl); }
    setTimeout(() => { btn.textContent = '🔗 Copy Student Result Link'; }, 1800);
  };
  document.getElementById('toggleLbBtn').onclick = async () => {
    await adminPost({ action: 'toggleLeaderboardExclude', key, exclude: !a.excludeFromLeaderboard });
    showAttemptDetail(key);
  };
  document.getElementById('delAttemptBtn').onclick = async () => {
    if (!confirm(`Delete ${a.student}'s attempt? This cannot be undone.`)) return;
    await adminPost({ action: 'deleteAttempt', key });
    selectedAttemptKey = null;
    viewAdmin();
  };
}

// ---------- Tab 2: Tests & Visual Builder ----------
function renderExamsTab(exams) {
  const box = document.getElementById('tabContent');
  box.innerHTML = `
    <div class="between" style="margin-bottom:10px">
      <h2 style="margin:0">Your Tests</h2>
      <button class="btn" id="newExamBtn">+ Create New Test</button>
    </div>
    <div class="grid-2">
      ${exams.map((e) => `
        <div class="card" style="display:flex;flex-direction:column;justify-content:space-between">
          <div>
            <div class="between">
              <div class="chips" style="margin:0">
                ${e.subject ? `<span class="chip">${esc(e.subject)}</span>` : ''}
                ${e.grade !== '' ? `<span class="chip neutral">Grade ${esc(e.grade)}</span>` : ''}
                <span class="chip ${e.settings?.feedback === 'instant' ? 'mode-practice' : 'warn'}">${e.settings?.feedback === 'instant' ? 'Practice' : 'Exam'}</span>
              </div>
              <span class="muted small">${esc(e.source)}</span>
            </div>
            <h3 style="margin:10px 0 4px;font-size:18px">${esc(e.title)}</h3>
            <p class="muted small" style="margin:0 0 14px">${e.questionCount} questions · ${e.topicCount} sections</p>
          </div>
          <div>
            <button class="btn full" data-edit="${esc(e.id)}" style="margin-bottom:8px">✎ Edit Test</button>
            <div class="row" style="justify-content:space-between">
              <button class="btn sm ghost" style="flex:1" data-copy="${esc(e.id)}">🔗 Copy Link</button>
              <button class="btn sm ghost" style="flex:1" data-dup="${esc(e.id)}">❐ Duplicate</button>
              <button class="btn sm danger-soft" data-del="${esc(e.id)}">🗑 Delete</button>
            </div>
          </div>
        </div>`).join('')}
    </div>
    <div id="examEditor"></div>`;

  box.querySelectorAll('[data-copy]').forEach((b) => {
    b.onclick = async () => {
      const link = location.origin + location.pathname + '#/exam/' + b.dataset.copy;
      try { await navigator.clipboard.writeText(link); b.textContent = '✓ Copied!'; }
      catch { prompt('Copy student link:', link); }
      setTimeout(() => { b.textContent = '🔗 Copy Link'; }, 1500);
    };
  });

  box.querySelectorAll('[data-del]').forEach((b) => {
    b.onclick = async () => {
      if (!confirm(`Delete test "${b.dataset.del}"? Student attempts stay saved.`)) return;
      await adminPost({ action: 'deleteExam', id: b.dataset.del });
      viewAdmin();
    };
  });

  box.querySelectorAll('[data-edit]').forEach((b) => {
    b.onclick = async () => {
      const { exam } = await adminApi('/api/admin?action=exam&id=' + encodeURIComponent(b.dataset.edit));
      openExamBuilder(exam, false);
    };
  });

  box.querySelectorAll('[data-dup]').forEach((b) => {
    b.onclick = async () => {
      const { exam } = await adminApi('/api/admin?action=exam&id=' + encodeURIComponent(b.dataset.dup));
      const copy = structuredClone(exam);
      copy.id = exam.id + '-copy';
      copy.title = exam.title + ' (Copy)';
      openExamBuilder(copy, true);
    };
  });

  document.getElementById('newExamBtn').onclick = () => {
    openExamBuilder({
      id: '',
      title: '',
      subject: '',
      grade: '',
      description: '',
      settings: {
        feedback: 'instant',
        tabSwitchLimit: 3,
        autoSubmitOnSwitch: false,
        requireLessons: true,
        questionsPerBatch: 2,
      },
      topics: [
        {
          id: 'section-1',
          title: 'Section 1',
          lang: 'en',
          lesson: '',
          quickCheck: [],
          questions: [
            { prompt: '', options: ['', '', '', ''], correctIndex: 0, explanation: '' },
          ],
        },
      ],
    }, true);
  };
}

// ---------- Visual Exam & Question Builder ----------
function openExamBuilder(initialExam, isNew) {
  const editor = document.getElementById('examEditor');
  let draft = structuredClone(initialExam);
  if (!draft.settings) draft.settings = {};
  if (!Array.isArray(draft.topics) || !draft.topics.length) {
    draft.topics = [{ id: 'section-1', title: 'Section 1', lang: 'en', lesson: '', quickCheck: [], questions: [{ prompt: '', options: ['', '', '', ''], correctIndex: 0, explanation: '' }] }];
  }
  let mode = 'visual'; // 'visual' | 'json'
  let idTouched = !isNew && Boolean(draft.id);
  const collapsedSections = new Set();

  const normalizeForSave = (ex) => {
    const out = structuredClone(ex);
    out.id = slugify(out.id || out.title || 'new-test');
    out.title = String(out.title || '').trim();
    out.subject = String(out.subject || '').trim();
    out.description = String(out.description || '').trim();
    out.settings = {
      feedback: out.settings?.feedback || 'end',
      tabSwitchLimit: Number(out.settings?.tabSwitchLimit ?? 3),
      autoSubmitOnSwitch: Boolean(out.settings?.autoSubmitOnSwitch),
      requireLessons: out.settings?.requireLessons !== false,
      conceptFlow: out.settings?.conceptFlow === 'all-first' ? 'all-first' : 'per-section',
      allowConceptPeek: Boolean(out.settings?.allowConceptPeek),
      questionsPerBatch: Math.max(1, Number(out.settings?.questionsPerBatch || 2)),
      showLeaderboard: out.settings?.showLeaderboard !== false,
      timeLimitMinutes: Math.max(0, Number(out.settings?.timeLimitMinutes || 0)),
      dueDate: out.settings?.dueDate ? String(out.settings.dueDate).slice(0, 10) : '',
      shuffleQuestions: Boolean(out.settings?.shuffleQuestions),
      shuffleOptions: Boolean(out.settings?.shuffleOptions),
    };
    const normalizeQ = (q) => {
      const type = ['short', 'blanks', 'writing'].includes(q.type) ? q.type : 'mcq';
      const base = {
        type,
        prompt: String(q.prompt || '').trim(),
        ...(q.image ? { image: String(q.image).trim() } : {}),
        ...(q.audio ? { audio: String(q.audio).trim() } : {}),
        explanation: String(q.explanation || '').trim(),
        maxMarks: Math.max(1, Number(q.maxMarks || (type === 'writing' ? 5 : 1))),
      };
      if (type === 'short') {
        const rawAcc = Array.isArray(q.acceptedAnswers)
          ? q.acceptedAnswers
          : String(q.acceptedAnswersText || '').split(',');
        return {
          ...base,
          acceptedAnswers: rawAcc.map((a) => String(a || '').trim()).filter(Boolean),
          caseSensitive: Boolean(q.caseSensitive),
        };
      }
      if (type === 'blanks') {
        const blanks = Array.isArray(q.blanks)
          ? q.blanks.map((grp) => (Array.isArray(grp) ? grp : String(grp || '').split(',')).map((s) => String(s || '').trim()).filter(Boolean)).filter((g) => g.length)
          : String(q.blanksText || '').split('\n').map((line) => line.split(',').map((s) => s.trim()).filter(Boolean)).filter((g) => g.length);
        return {
          ...base,
          blanks,
          caseSensitive: Boolean(q.caseSensitive),
        };
      }
      if (type === 'writing') {
        return {
          ...base,
          minWords: Math.max(0, Number(q.minWords || 0)),
          rubric: String(q.rubric || '').trim(),
          sampleAnswer: String(q.sampleAnswer || '').trim(),
        };
      }
      const opts = (q.options || []).map((o) => String(o || '').trim()).filter(Boolean);
      const ci = Math.max(0, Math.min(Number(q.correctIndex || 0), Math.max(0, opts.length - 1)));
      return { ...base, options: opts.length ? opts : (q.options || []).map((o) => String(o || '').trim()), correctIndex: ci };
    };
    out.topics = (out.topics || []).map((t, ti) => {
      let lesson = String(t.lesson || '').trim();
      if (lesson && !/<[a-z][\s\S]*>/i.test(lesson)) {
        lesson = lesson.split(/\n{2,}/).map((p) => `<p>${esc(p.trim()).replace(/\n/g, '<br>')}</p>`).join('');
      }
      return {
        id: slugify(t.id || t.title || `section-${ti + 1}`),
        title: String(t.title || '').trim(),
        lang: t.lang === 'ur' ? 'ur' : 'en',
        lesson,
        quickCheck: (t.quickCheck || []).filter((q) => q.prompt?.trim()).map(normalizeQ),
        questions: (t.questions || []).map(normalizeQ),
      };
    });
    return out;
  };

  const renderBuilder = () => {
    editor.innerHTML = `
      <div class="card" style="border:2px solid var(--brand);margin-top:20px">
        <div class="between" style="margin-bottom:12px">
          <div>
            <span class="chip">${isNew ? 'New Test' : 'Editing Test'}</span>
            <h2 style="margin:6px 0 0">${esc(draft.title || 'Untitled Test')}</h2>
          </div>
          <div class="tabs" style="margin:0">
            <button class="tab-btn ${mode === 'visual' ? 'active' : ''}" id="modeVisualBtn">Visual Builder</button>
            <button class="tab-btn ${mode === 'json' ? 'active' : ''}" id="modeJsonBtn">JSON Mode</button>
          </div>
        </div>
        <div id="builderBody"></div>
        <div id="builderMsg" style="margin-top:10px"></div>
        <div class="between" style="margin-top:16px;padding-top:14px;border-top:1px solid var(--line)">
          <button class="btn ghost" id="cancelBuildBtn">Cancel</button>
          <button class="btn ok lg" id="saveBuildBtn">Save Test ✓</button>
        </div>
      </div>`;

    document.getElementById('modeVisualBtn').onclick = () => {
      if (mode === 'json') {
        try { draft = JSON.parse(document.getElementById('rawJsonArea').value); }
        catch (e) { document.getElementById('builderMsg').innerHTML = `<div class="feedback bad">Fix JSON syntax first: ${esc(e.message)}</div>`; return; }
      }
      mode = 'visual';
      renderBuilder();
    };
    document.getElementById('modeJsonBtn').onclick = () => {
      mode = 'json';
      renderBuilder();
    };
    document.getElementById('cancelBuildBtn').onclick = () => { editor.innerHTML = ''; };
    document.getElementById('saveBuildBtn').onclick = async () => {
      const msg = document.getElementById('builderMsg');
      msg.innerHTML = '';
      try {
        const toSave = mode === 'json'
          ? JSON.parse(document.getElementById('rawJsonArea').value)
          : normalizeForSave(draft);
        await adminPost({ action: 'saveExam', exam: toSave });
        msg.innerHTML = '<div class="feedback ok">✅ Test saved! Reloading…</div>';
        setTimeout(viewAdmin, 650);
      } catch (e) {
        msg.innerHTML = `<div class="feedback bad">${esc(e.message)}</div>`;
      }
    };

    if (mode === 'json') {
      document.getElementById('builderBody').innerHTML = `
        <p class="muted small">Advanced JSON view — stays synced with Visual Builder.</p>
        <textarea class="mono" id="rawJsonArea" spellcheck="false">${esc(JSON.stringify(draft, null, 2))}</textarea>`;
      return;
    }

    renderVisualForm();
  };

  const renderVisualForm = () => {
    const body = document.getElementById('builderBody');
    const letters = ['A', 'B', 'C', 'D', 'E', 'F'];

    body.innerHTML = `
      <div class="grid-3" style="margin-top:0">
        <div>
          <label class="field-label">Test Title *</label>
          <input type="text" id="exTitle" value="${esc(draft.title)}" placeholder="e.g. Grade 5 Maths — Fractions">
        </div>
        <div>
          <label class="field-label">URL ID (auto-filled from title)</label>
          <input type="text" id="exId" value="${esc(draft.id)}" placeholder="grade5-maths-fractions">
        </div>
        <div>
          <label class="field-label">Subject</label>
          <input type="text" id="exSubject" value="${esc(draft.subject || '')}" placeholder="e.g. English, Maths, Science">
        </div>
      </div>
      <div class="grid-2" style="margin-top:0">
        <div>
          <label class="field-label">Grade / Class</label>
          <input type="text" id="exGrade" value="${esc(draft.grade ?? '')}" placeholder="e.g. 5">
        </div>
        <div>
          <label class="field-label">Description (shown to students)</label>
          <input type="text" id="exDesc" value="${esc(draft.description || '')}" placeholder="Short summary of what this test covers">
        </div>
      </div>

      <div class="card" style="background:#f8fafc;margin:10px 0 16px;padding:14px">
        <h3 style="margin-top:0">Test Settings</h3>
        <div class="grid-2" style="margin:0">
          <div>
            <label class="field-label">Feedback Mode</label>
            <select id="exFeedback">
              <option value="instant" ${draft.settings.feedback === 'instant' ? 'selected' : ''}>Practice — show right/wrong every 2 questions</option>
              <option value="end" ${draft.settings.feedback !== 'instant' ? 'selected' : ''}>Exam — save every 2 questions, show answers at the end</option>
            </select>
          </div>
          <div>
            <label class="field-label">Questions per "Check questions" step</label>
            <input type="number" id="exBatchSize" min="1" max="10" value="${Number(draft.settings.questionsPerBatch || 2)}">
          </div>
          <div>
            <label class="field-label">Tab switch warning threshold</label>
            <input type="number" id="exSwitchLimit" min="1" max="20" value="${Number(draft.settings.tabSwitchLimit ?? 3)}">
          </div>
          <div>
            <label class="field-label">Time Limit (minutes, 0 = no limit)</label>
            <input type="number" id="exTimeLimit" min="0" max="300" value="${Number(draft.settings.timeLimitMinutes || 0)}">
          </div>
          <div>
            <label class="field-label">Concept Lessons Flow</label>
            <select id="exConceptFlow">
              <option value="per-section" ${draft.settings.conceptFlow !== 'all-first' ? 'selected' : ''}>Per-section — read section concept, then solve its questions</option>
              <option value="all-first" ${draft.settings.conceptFlow === 'all-first' ? 'selected' : ''}>All concepts first — learn every section concept before test unlocks</option>
            </select>
          </div>
          <div>
            <label class="field-label">Due Date (optional)</label>
            <input type="text" id="exDueDate" value="${esc(draft.settings.dueDate || '')}" placeholder="YYYY-MM-DD (e.g. 2026-12-20)">
          </div>
          <div style="display:flex;flex-direction:column;justify-content:center">
            <label class="toggle-row">
              <input type="checkbox" id="exReqLessons" ${draft.settings.requireLessons !== false ? 'checked' : ''}>
              <span>Require section lesson before questions</span>
            </label>
            <label class="toggle-row">
              <input type="checkbox" id="exConceptPeek" ${draft.settings.allowConceptPeek ? 'checked' : ''}>
              <span>Allow students to peek at concept notes during test</span>
            </label>
            <label class="toggle-row">
              <input type="checkbox" id="exAutoSubmit" ${draft.settings.autoSubmitOnSwitch ? 'checked' : ''}>
              <span>Auto-submit if switch threshold exceeded</span>
            </label>
            <label class="toggle-row">
              <input type="checkbox" id="exShowLb" ${draft.settings.showLeaderboard !== false ? 'checked' : ''}>
              <span>Show this test on Student Leaderboard</span>
            </label>
            <label class="toggle-row">
              <input type="checkbox" id="exShuffleQs" ${draft.settings.shuffleQuestions ? 'checked' : ''}>
              <span>Shuffle question order per student</span>
            </label>
            <label class="toggle-row">
              <input type="checkbox" id="exShuffleOpts" ${draft.settings.shuffleOptions ? 'checked' : ''}>
              <span>Shuffle MCQ option order per student</span>
            </label>
          </div>
        </div>
      </div>

      <div class="between" style="margin:14px 0 8px">
        <h3 style="margin:0">Sections (${draft.topics.length})</h3>
        <button class="btn sm" id="addSectionBtn">+ Add Section</button>
      </div>

      <div id="sectionsContainer">
        ${draft.topics.map((t, ti) => {
          const isCollapsed = collapsedSections.has(ti);
          return `
            <div class="builder-sec" data-ti="${ti}">
              <div class="builder-sec-head">
                <div class="row" style="gap:8px">
                  <button class="btn sm ghost" data-toggle-sec="${ti}">${isCollapsed ? '▸ Expand' : '▾ Collapse'}</button>
                  <strong>Section ${ti + 1}: ${esc(t.title || 'Untitled')}</strong>
                  <span class="chip neutral">${(t.questions || []).length} questions</span>
                </div>
                <div class="row">
                  ${ti > 0 ? `<button class="btn sm ghost" data-move-sec="${ti}:-1" title="Move up">↑</button>` : ''}
                  ${ti < draft.topics.length - 1 ? `<button class="btn sm ghost" data-move-sec="${ti}:1" title="Move down">↓</button>` : ''}
                  ${draft.topics.length > 1 ? `<button class="btn sm danger-soft" data-del-sec="${ti}">Remove Section</button>` : ''}
                </div>
              </div>
              ${isCollapsed ? '' : `
                <div class="builder-sec-body">
                  <div class="grid-2" style="margin-top:0">
                    <div>
                      <label class="field-label">Section Title *</label>
                      <input type="text" data-sec-field="${ti}:title" value="${esc(t.title || '')}" placeholder="e.g. Fractions Basics">
                    </div>
                    <div>
                      <label class="field-label">Language & Direction</label>
                      <select data-sec-field="${ti}:lang">
                        <option value="en" ${t.lang !== 'ur' ? 'selected' : ''}>English (Left-to-Right)</option>
                        <option value="ur" ${t.lang === 'ur' ? 'selected' : ''}>Urdu / Arabic (Right-to-Left)</option>
                      </select>
                    </div>
                  </div>

                  <label class="field-label">Lesson Notes (optional — plain text or HTML)</label>
                  <div class="toolbar">
                    <button type="button" data-fmt="${ti}:b"><b>Bold</b></button>
                    <button type="button" data-fmt="${ti}:ul">• Bullet List</button>
                    <button type="button" data-fmt="${ti}:quote">Example Box</button>
                    <button type="button" data-preview-lesson="${ti}">👁 Preview Lesson</button>
                  </div>
                  <textarea style="min-height:95px" data-sec-field="${ti}:lesson" placeholder="Write lesson explanation or leave blank if no lesson is needed…">${esc(t.lesson || '')}</textarea>
                  <div id="lessonPreview_${ti}"></div>

                  <div class="between" style="margin:10px 0 6px">
                    <label class="field-label" style="margin:0">Quick Check Questions (${(t.quickCheck || []).length})</label>
                    <button class="btn sm ghost" data-add-qc="${ti}">+ Add Quick Check Q</button>
                  </div>
                  ${(t.quickCheck || []).map((q, qi) => renderBuilderQuestion(ti, qi, q, true, letters, (t.quickCheck || []).length)).join('')}

                  <div class="between" style="margin:16px 0 8px">
                    <label class="field-label" style="margin:0">Test Questions (${(t.questions || []).length}) *</label>
                    <div class="row">
                      <button type="button" class="btn sm ghost" data-pick-bank="${ti}">📚 From Question Bank</button>
                      <button type="button" class="btn sm secondary" data-paste-mcqs="${ti}">📋 Quick Paste MCQs</button>
                      <button type="button" class="btn sm" data-add-q="${ti}">+ Add Question</button>
                    </div>
                  </div>
                  ${(t.questions || []).map((q, qi) => renderBuilderQuestion(ti, qi, q, false, letters, (t.questions || []).length)).join('')}
                  <div style="margin-top:10px">
                    <button class="btn sm secondary" data-add-q="${ti}">+ Add Question to Section ${ti + 1}</button>
                  </div>
                </div>`}
            </div>`;
        }).join('')}
      </div>`;

    // Bind Top Exam Fields
    document.getElementById('exTitle').oninput = (e) => {
      draft.title = e.target.value;
      if (!idTouched) {
        draft.id = slugify(draft.title);
        document.getElementById('exId').value = draft.id;
      }
    };
    document.getElementById('exId').oninput = (e) => { idTouched = true; draft.id = e.target.value; };
    document.getElementById('exSubject').oninput = (e) => { draft.subject = e.target.value; };
    document.getElementById('exGrade').oninput = (e) => {
      const v = e.target.value.trim();
      draft.grade = v === '' ? '' : (/^\d+$/.test(v) ? Number(v) : v);
    };
    document.getElementById('exDesc').oninput = (e) => { draft.description = e.target.value; };
    document.getElementById('exFeedback').onchange = (e) => { draft.settings.feedback = e.target.value; };
    document.getElementById('exBatchSize').oninput = (e) => { draft.settings.questionsPerBatch = Math.max(1, Number(e.target.value) || 2); };
    document.getElementById('exSwitchLimit').oninput = (e) => { draft.settings.tabSwitchLimit = Math.max(1, Number(e.target.value) || 3); };
    document.getElementById('exTimeLimit').oninput = (e) => { draft.settings.timeLimitMinutes = Math.max(0, Number(e.target.value) || 0); };
    document.getElementById('exConceptFlow').onchange = (e) => { draft.settings.conceptFlow = e.target.value; };
    document.getElementById('exDueDate').oninput = (e) => { draft.settings.dueDate = e.target.value.trim(); };
    document.getElementById('exReqLessons').onchange = (e) => { draft.settings.requireLessons = e.target.checked; };
    document.getElementById('exConceptPeek').onchange = (e) => { draft.settings.allowConceptPeek = e.target.checked; };
    document.getElementById('exAutoSubmit').onchange = (e) => { draft.settings.autoSubmitOnSwitch = e.target.checked; };
    document.getElementById('exShowLb').onchange = (e) => { draft.settings.showLeaderboard = e.target.checked; };
    document.getElementById('exShuffleQs').onchange = (e) => { draft.settings.shuffleQuestions = e.target.checked; };
    document.getElementById('exShuffleOpts').onchange = (e) => { draft.settings.shuffleOptions = e.target.checked; };

    // Section actions
    document.getElementById('addSectionBtn').onclick = () => {
      const n = draft.topics.length + 1;
      draft.topics.push({
        id: `section-${n}`, title: `Section ${n}`, lang: 'en', lesson: '', quickCheck: [],
        questions: [{ prompt: '', options: ['', '', '', ''], correctIndex: 0, explanation: '' }],
      });
      renderVisualForm();
    };
    body.querySelectorAll('[data-toggle-sec]').forEach((b) => {
      b.onclick = () => {
        const ti = Number(b.dataset.toggleSec);
        if (collapsedSections.has(ti)) collapsedSections.delete(ti);
        else collapsedSections.add(ti);
        renderVisualForm();
      };
    });
    body.querySelectorAll('[data-move-sec]').forEach((b) => {
      b.onclick = () => {
        const [ti, dir] = b.dataset.moveSec.split(':').map(Number);
        const target = ti + dir;
        [draft.topics[ti], draft.topics[target]] = [draft.topics[target], draft.topics[ti]];
        renderVisualForm();
      };
    });
    body.querySelectorAll('[data-del-sec]').forEach((b) => {
      b.onclick = () => {
        const ti = Number(b.dataset.delSec);
        if (!confirm(`Delete Section ${ti + 1}?`)) return;
        draft.topics.splice(ti, 1);
        renderVisualForm();
      };
    });

    // Section fields
    body.querySelectorAll('[data-sec-field]').forEach((el) => {
      const [tiStr, field] = el.dataset.secField.split(':');
      const ti = Number(tiStr);
      el.oninput = () => {
        draft.topics[ti][field] = el.value;
        if (field === 'title') draft.topics[ti].id = slugify(el.value || `section-${ti + 1}`);
      };
      el.onchange = el.oninput;
    });

    // Lesson formatting & preview
    body.querySelectorAll('[data-fmt]').forEach((b) => {
      b.onclick = () => {
        const [tiStr, kind] = b.dataset.fmt.split(':');
        const ti = Number(tiStr);
        const ta = body.querySelector(`[data-sec-field="${ti}:lesson"]`);
        const snippet = kind === 'b' ? '<b>bold text</b>'
          : kind === 'ul' ? '<ul>\n  <li>Point 1</li>\n  <li>Point 2</li>\n</ul>'
            : '<blockquote>Example: ...</blockquote>';
        const pos = ta.selectionStart ?? ta.value.length;
        ta.value = ta.value.slice(0, pos) + snippet + ta.value.slice(ta.selectionEnd ?? pos);
        draft.topics[ti].lesson = ta.value;
        ta.focus();
      };
    });
    body.querySelectorAll('[data-preview-lesson]').forEach((b) => {
      b.onclick = () => {
        const ti = Number(b.dataset.previewLesson);
        const prevBox = document.getElementById('lessonPreview_' + ti);
        if (prevBox.innerHTML) { prevBox.innerHTML = ''; return; }
        let html = draft.topics[ti].lesson || '';
        if (html && !/<[a-z][\s\S]*>/i.test(html)) {
          html = html.split(/\n{2,}/).map((p) => `<p>${esc(p.trim()).replace(/\n/g, '<br>')}</p>`).join('');
        }
        prevBox.innerHTML = `<div class="card lesson" style="margin:6px 0" ${draft.topics[ti].lang === 'ur' ? 'dir="rtl" lang="ur"' : ''}>${html || '<span class="muted">Empty lesson</span>'}</div>`;
      };
    });

    // Question actions
    body.querySelectorAll('[data-add-q]').forEach((b) => {
      b.onclick = () => {
        const ti = Number(b.dataset.addQ);
        draft.topics[ti].questions.push({ prompt: '', options: ['', '', '', ''], correctIndex: 0, explanation: '' });
        renderVisualForm();
      };
    });
    body.querySelectorAll('[data-add-qc]').forEach((b) => {
      b.onclick = () => {
        const ti = Number(b.dataset.addQc);
        if (!draft.topics[ti].quickCheck) draft.topics[ti].quickCheck = [];
        draft.topics[ti].quickCheck.push({ prompt: '', options: ['', '', '', ''], correctIndex: 0, explanation: '' });
        renderVisualForm();
      };
    });

    body.querySelectorAll('[data-paste-mcqs]').forEach((b) => {
      b.onclick = () => openQuickPasteModal(Number(b.dataset.pasteMcqs), () => renderVisualForm());
    });
    body.querySelectorAll('[data-pick-bank]').forEach((b) => {
      b.onclick = () => openBankPickerModal(Number(b.dataset.pickBank), () => renderVisualForm());
    });

    // Question inputs & option controls
    body.querySelectorAll('[data-q-type]').forEach((el) => {
      const [ti, kind, qi] = el.dataset.qType.split(':');
      const list = kind === 'qc' ? draft.topics[ti].quickCheck : draft.topics[ti].questions;
      el.onchange = () => {
        const q = list[qi];
        q.type = el.value;
        if (q.type === 'short' && !Array.isArray(q.acceptedAnswers)) q.acceptedAnswers = [''];
        if (q.type === 'blanks' && !Array.isArray(q.blanks)) q.blanks = [['']];
        if (q.type === 'writing' && (!q.maxMarks || q.maxMarks < 2)) q.maxMarks = 5;
        if (q.type === 'mcq' && (!Array.isArray(q.options) || q.options.length < 2)) {
          q.options = ['', '', '', ''];
          q.correctIndex = 0;
        }
        renderVisualForm();
      };
    });
    body.querySelectorAll('[data-q-marks]').forEach((el) => {
      const [ti, kind, qi] = el.dataset.qMarks.split(':');
      const list = kind === 'qc' ? draft.topics[ti].quickCheck : draft.topics[ti].questions;
      el.oninput = () => { list[qi].maxMarks = Math.max(1, Number(el.value) || 1); };
    });
    body.querySelectorAll('[data-q-blanks]').forEach((el) => {
      const [ti, kind, qi] = el.dataset.qBlanks.split(':');
      const list = kind === 'qc' ? draft.topics[ti].quickCheck : draft.topics[ti].questions;
      el.oninput = () => {
        list[qi].blanks = el.value.split('\n').map((ln) => ln.split(',').map((s) => s.trim()));
      };
    });
    body.querySelectorAll('[data-q-minwords]').forEach((el) => {
      const [ti, kind, qi] = el.dataset.qMinwords.split(':');
      const list = kind === 'qc' ? draft.topics[ti].quickCheck : draft.topics[ti].questions;
      el.oninput = () => { list[qi].minWords = Math.max(0, Number(el.value) || 0); };
    });
    body.querySelectorAll('[data-q-rubric]').forEach((el) => {
      const [ti, kind, qi] = el.dataset.qRubric.split(':');
      const list = kind === 'qc' ? draft.topics[ti].quickCheck : draft.topics[ti].questions;
      el.oninput = () => { list[qi].rubric = el.value; };
    });
    body.querySelectorAll('[data-q-sample]').forEach((el) => {
      const [ti, kind, qi] = el.dataset.qSample.split(':');
      const list = kind === 'qc' ? draft.topics[ti].quickCheck : draft.topics[ti].questions;
      el.oninput = () => { list[qi].sampleAnswer = el.value; };
    });
    body.querySelectorAll('[data-q-prompt]').forEach((el) => {
      const [ti, kind, qi] = el.dataset.qPrompt.split(':');
      const list = kind === 'qc' ? draft.topics[ti].quickCheck : draft.topics[ti].questions;
      el.oninput = () => { list[qi].prompt = el.value; };
    });
    body.querySelectorAll('[data-q-image]').forEach((el) => {
      const [ti, kind, qi] = el.dataset.qImage.split(':');
      const list = kind === 'qc' ? draft.topics[ti].quickCheck : draft.topics[ti].questions;
      el.oninput = () => { list[qi].image = el.value; };
    });
    body.querySelectorAll('[data-q-audio]').forEach((el) => {
      const [ti, kind, qi] = el.dataset.qAudio.split(':');
      const list = kind === 'qc' ? draft.topics[ti].quickCheck : draft.topics[ti].questions;
      el.oninput = () => { list[qi].audio = el.value; };
    });
    body.querySelectorAll('[data-q-accepted]').forEach((el) => {
      const [ti, kind, qi] = el.dataset.qAccepted.split(':');
      const list = kind === 'qc' ? draft.topics[ti].quickCheck : draft.topics[ti].questions;
      el.oninput = () => { list[qi].acceptedAnswers = el.value.split(',').map((s) => s.trim()); };
    });
    body.querySelectorAll('[data-q-case]').forEach((el) => {
      const [ti, kind, qi] = el.dataset.qCase.split(':');
      const list = kind === 'qc' ? draft.topics[ti].quickCheck : draft.topics[ti].questions;
      el.onchange = () => { list[qi].caseSensitive = el.checked; };
    });
    body.querySelectorAll('[data-save-bank]').forEach((el) => {
      el.onclick = async () => {
        const [ti, kind, qi] = el.dataset.saveBank.split(':');
        const list = kind === 'qc' ? draft.topics[ti].quickCheck : draft.topics[ti].questions;
        const q = list[qi];
        if (!q?.prompt?.trim()) { alert('Enter a question prompt first.'); return; }
        el.disabled = true;
        try {
          await adminApi('/api/bank', {
            method: 'POST',
            body: JSON.stringify({
              action: 'add',
              question: { ...q, subject: draft.subject || 'General', tag: draft.topics[ti].title, lang: draft.topics[ti].lang },
            }),
          });
          cachedBankQuestions = null;
          el.textContent = '✓ Saved to Bank';
          setTimeout(() => { el.textContent = '📚 Save to Bank'; el.disabled = false; }, 1400);
        } catch (err) {
          el.disabled = false;
          alert(err.message);
        }
      };
    });
    body.querySelectorAll('[data-q-exp]').forEach((el) => {
      const [ti, kind, qi] = el.dataset.qExp.split(':');
      const list = kind === 'qc' ? draft.topics[ti].quickCheck : draft.topics[ti].questions;
      el.oninput = () => { list[qi].explanation = el.value; };
    });
    body.querySelectorAll('[data-q-opt]').forEach((el) => {
      const [ti, kind, qi, oi] = el.dataset.qOpt.split(':');
      const list = kind === 'qc' ? draft.topics[ti].quickCheck : draft.topics[ti].questions;
      el.oninput = () => { list[qi].options[oi] = el.value; };
    });
    body.querySelectorAll('[data-set-correct]').forEach((el) => {
      el.onclick = () => {
        const [ti, kind, qi, oi] = el.dataset.setCorrect.split(':');
        const list = kind === 'qc' ? draft.topics[ti].quickCheck : draft.topics[ti].questions;
        list[qi].correctIndex = Number(oi);
        renderVisualForm();
      };
    });
    body.querySelectorAll('[data-add-opt]').forEach((el) => {
      el.onclick = () => {
        const [ti, kind, qi] = el.dataset.addOpt.split(':');
        const list = kind === 'qc' ? draft.topics[ti].quickCheck : draft.topics[ti].questions;
        if (list[qi].options.length < 6) list[qi].options.push('');
        renderVisualForm();
      };
    });
    body.querySelectorAll('[data-del-opt]').forEach((el) => {
      el.onclick = () => {
        const [ti, kind, qi, oi] = el.dataset.delOpt.split(':');
        const list = kind === 'qc' ? draft.topics[ti].quickCheck : draft.topics[ti].questions;
        const q = list[qi];
        if (q.options.length <= 2) return;
        q.options.splice(Number(oi), 1);
        if (q.correctIndex >= q.options.length) q.correctIndex = q.options.length - 1;
        renderVisualForm();
      };
    });
    body.querySelectorAll('[data-del-q]').forEach((el) => {
      el.onclick = () => {
        const [ti, kind, qi] = el.dataset.delQ.split(':');
        const list = kind === 'qc' ? draft.topics[ti].quickCheck : draft.topics[ti].questions;
        if (kind === 'q' && list.length <= 1) { alert('Each section needs at least 1 test question.'); return; }
        list.splice(Number(qi), 1);
        renderVisualForm();
      };
    });
    body.querySelectorAll('[data-dup-q]').forEach((el) => {
      el.onclick = () => {
        const [ti, kind, qi] = el.dataset.dupQ.split(':');
        const list = kind === 'qc' ? draft.topics[ti].quickCheck : draft.topics[ti].questions;
        list.splice(Number(qi) + 1, 0, structuredClone(list[qi]));
        renderVisualForm();
      };
    });
    body.querySelectorAll('[data-move-q]').forEach((el) => {
      el.onclick = () => {
        const [ti, kind, qi, dir] = el.dataset.moveQ.split(':');
        const list = kind === 'qc' ? draft.topics[ti].quickCheck : draft.topics[ti].questions;
        const idx = Number(qi), target = idx + Number(dir);
        if (target < 0 || target >= list.length) return;
        [list[idx], list[target]] = [list[target], list[idx]];
        renderVisualForm();
      };
    });
  };

  const openQuickPasteModal = (ti, onDone) => {
    const m = document.createElement('div');
    m.className = 'modal';
    m.innerHTML = `
      <div class="card" style="max-width:620px">
        <h2 style="margin-top:0">Quick Paste MCQs into Section ${ti + 1}</h2>
        <p class="muted small">Paste questions in plain text. Mark the correct option with <code>*</code> at the end, or add <code>Answer: B</code> on the next line.</p>
        <textarea id="pasteMcqInput" style="min-height:200px" placeholder="1. What is 3/4 + 1/4?
A) 1/2
B) 1 *
C) 3/8
D) 2
Explanation: Numerators add up to 4/4 = 1.

2. Which planet is closest to the Sun?
A) Mercury
B) Venus
C) Earth
D) Mars
Answer: A"></textarea>
        <div id="pastePreview" class="small muted"></div>
        <div class="between" style="margin-top:12px">
          <button class="btn ghost" id="cancelPasteBtn">Cancel</button>
          <button class="btn" id="applyPasteBtn">Add Questions to Section</button>
        </div>
      </div>`;
    document.body.appendChild(m);
    m.querySelector('#cancelPasteBtn').onclick = () => m.remove();

    const ta = m.querySelector('#pasteMcqInput');
    const prev = m.querySelector('#pastePreview');
    const updatePrev = () => {
      const parsed = parseBulkMcqs(ta.value);
      prev.textContent = parsed.length ? `Detected ${parsed.length} question(s) ready to import.` : 'Type or paste questions above to preview count.';
    };
    ta.oninput = updatePrev;

    m.querySelector('#applyPasteBtn').onclick = () => {
      const parsed = parseBulkMcqs(ta.value);
      if (!parsed.length) { alert('Could not detect any MCQs. Check the format.'); return; }
      const target = draft.topics[ti].questions;
      // Remove initial empty placeholder question if untouched
      if (target.length === 1 && !target[0].prompt.trim() && target[0].options.every((o) => !o.trim())) {
        target.length = 0;
      }
      target.push(...parsed);
      m.remove();
      onDone();
    };
  };

  const openBankPickerModal = async (ti, onDone) => {
    const m = document.createElement('div');
    m.className = 'modal';
    m.innerHTML = `<div class="card" style="max-width:640px"><h2 style="margin-top:0">Question Bank</h2><p class="muted">Loading saved questions…</p></div>`;
    document.body.appendChild(m);
    let questions = [];
    try {
      questions = (await adminApi('/api/bank')).questions || [];
    } catch (err) {
      m.innerHTML = `<div class="card"><p class="feedback bad">${esc(err.message)}</p><button class="btn" id="closeBankErr">Close</button></div>`;
      m.querySelector('#closeBankErr').onclick = () => m.remove();
      return;
    }

    const pickedIds = new Set();
    const renderModal = (qFilter = '') => {
      const filtered = questions.filter((q) => {
        const hay = `${q.subject} ${q.tag} ${q.prompt}`.toLowerCase();
        return !qFilter || hay.includes(qFilter.toLowerCase());
      });
      m.innerHTML = `
        <div class="card" style="max-width:660px">
          <div class="between" style="margin-bottom:10px">
            <h2 style="margin:0">Add from Question Bank (${questions.length})</h2>
            <button class="btn sm ghost" id="closeBankBtn">✕</button>
          </div>
          <input type="text" id="bankPickerSearch" value="${esc(qFilter)}" placeholder="Filter by subject, tag, or prompt…">
          <div style="max-height:320px;overflow-y:auto;margin-bottom:12px">
            ${filtered.length ? filtered.map((q) => `
              <label class="toggle-row" style="padding:8px;border:1px solid var(--line);border-radius:10px;margin:6px 0;align-items:flex-start">
                <input type="checkbox" data-bank-pick="${esc(q.id)}" ${pickedIds.has(q.id) ? 'checked' : ''} style="margin-top:3px">
                <div style="flex:1">
                  <div><b>${esc(q.prompt)}</b></div>
                  <div class="muted small">${esc(q.subject)}${q.tag ? ' · ' + esc(q.tag) : ''} · ${q.type === 'short' ? 'Short Answer' : q.type === 'blanks' ? 'Fill in Blanks' : q.type === 'writing' ? 'Written Q/A' : 'MCQ'}</div>
                </div>
              </label>`).join('') : '<p class="muted small">No matching questions in bank yet.</p>'}
          </div>
          <div class="between">
            <button class="btn ghost" id="cancelBankPick">Cancel</button>
            <button class="btn" id="insertBankBtn" ${pickedIds.size ? '' : 'disabled'}>Insert Selected (${pickedIds.size})</button>
          </div>
        </div>`;

      m.querySelector('#closeBankBtn').onclick = () => m.remove();
      m.querySelector('#cancelBankPick').onclick = () => m.remove();
      const searchEl = m.querySelector('#bankPickerSearch');
      searchEl.oninput = () => renderModal(searchEl.value);
      searchEl.focus();
      searchEl.setSelectionRange(searchEl.value.length, searchEl.value.length);

      m.querySelectorAll('[data-bank-pick]').forEach((cb) => {
        cb.onchange = () => {
          if (cb.checked) pickedIds.add(cb.dataset.bankPick);
          else pickedIds.delete(cb.dataset.bankPick);
          const btn = m.querySelector('#insertBankBtn');
          btn.disabled = pickedIds.size === 0;
          btn.textContent = `Insert Selected (${pickedIds.size})`;
        };
      });
      m.querySelector('#insertBankBtn').onclick = () => {
        const chosen = questions.filter((q) => pickedIds.has(q.id)).map((q) => {
          const copy = structuredClone(q);
          delete copy.id; delete copy.subject; delete copy.tag; delete copy.lang; delete copy.createdAt;
          return copy;
        });
        const target = draft.topics[ti].questions;
        if (target.length === 1 && !target[0].prompt.trim() && (target[0].options || []).every((o) => !o.trim())) {
          target.length = 0;
        }
        target.push(...chosen);
        m.remove();
        onDone();
      };
    };
    renderModal();
  };

  renderBuilder();
  editor.scrollIntoView({ behavior: 'smooth' });
}

function renderBuilderQuestion(ti, qi, q, isQuick, letters, totalLen) {
  const kind = isQuick ? 'qc' : 'q';
  const label = isQuick ? `Quick Check ${qi + 1}` : `Question ${qi + 1}`;
  const qType = ['short', 'blanks', 'writing'].includes(q.type) ? q.type : 'mcq';
  const acceptedText = Array.isArray(q.acceptedAnswers) ? q.acceptedAnswers.join(', ') : '';
  const blanksText = Array.isArray(q.blanks) ? q.blanks.map((g) => (Array.isArray(g) ? g.join(', ') : String(g || ''))).join('\n') : '';
  const blankMarkerCount = (String(q.prompt || '').match(/_{3,}/g) || []).length;
  const maxMarks = Math.max(1, Number(q.maxMarks || (qType === 'writing' ? 5 : 1)));

  return `
    <div class="builder-q">
      <div class="between" style="margin-bottom:8px;flex-wrap:wrap;gap:8px">
        <div class="row">
          <span class="q-badge">${label}</span>
          <select data-q-type="${ti}:${kind}:${qi}" style="width:auto;margin:0;padding:5px 10px;font-size:12.5px">
            <option value="mcq" ${qType === 'mcq' ? 'selected' : ''}>Multiple Choice</option>
            <option value="blanks" ${qType === 'blanks' ? 'selected' : ''}>Fill in the Blanks (inline ___)</option>
            <option value="short" ${qType === 'short' ? 'selected' : ''}>Short Answer (1 exact box)</option>
            ${!isQuick ? `<option value="writing" ${qType === 'writing' ? 'selected' : ''}>Short Q/A or Creative Writing (Teacher Marked)</option>` : ''}
          </select>
          ${!isQuick ? `<label class="small muted" style="display:flex;align-items:center;gap:4px">Marks:<input type="number" min="1" max="50" data-q-marks="${ti}:${kind}:${qi}" value="${maxMarks}" style="width:64px;margin:0;padding:4px 8px;font-size:12.5px"></label>` : ''}
        </div>
        <div class="row">
          ${qi > 0 ? `<button type="button" class="btn sm ghost" data-move-q="${ti}:${kind}:${qi}:-1">↑</button>` : ''}
          ${qi < totalLen - 1 ? `<button type="button" class="btn sm ghost" data-move-q="${ti}:${kind}:${qi}:1">↓</button>` : ''}
          <button type="button" class="btn sm ghost" data-save-bank="${ti}:${kind}:${qi}">📚 Save to Bank</button>
          <button type="button" class="btn sm ghost" data-dup-q="${ti}:${kind}:${qi}">Duplicate</button>
          <button type="button" class="btn sm danger-soft" data-del-q="${ti}:${kind}:${qi}">Delete</button>
        </div>
      </div>
      <input type="text" data-q-prompt="${ti}:${kind}:${qi}" value="${esc(q.prompt || '')}" placeholder="${qType === 'blanks' ? 'Example: The sun ___ in the ___ (use ___ for each blank)' : qType === 'writing' ? 'Write short Q/A question or creative writing prompt…' : 'Enter question prompt…'}">
      <div class="grid-2" style="margin:0 0 8px">
        <input type="text" data-q-image="${ti}:${kind}:${qi}" value="${esc(q.image || '')}" placeholder="Image URL (optional)" style="margin:0">
        <input type="text" data-q-audio="${ti}:${kind}:${qi}" value="${esc(q.audio || '')}" placeholder="Audio URL (optional)" style="margin:0">
      </div>
      ${qType === 'blanks' ? `
        <label class="field-label">Accepted answers for each <code>___</code> (one line per blank, comma-separated synonyms) — detected ${blankMarkerCount} blank(s) in prompt</label>
        <textarea style="min-height:76px" data-q-blanks="${ti}:${kind}:${qi}" placeholder="Line 1 for Blank 1: rises, comes up&#10;Line 2 for Blank 2: east">${esc(blanksText)}</textarea>
        <label class="toggle-row">
          <input type="checkbox" data-q-case="${ti}:${kind}:${qi}" ${q.caseSensitive ? 'checked' : ''}>
          <span>Case-sensitive match</span>
        </label>
      ` : qType === 'writing' ? `
        <div class="feedback info small" style="margin:6px 0">Not auto-graded during the test — saved for teacher marking later.</div>
        <div class="grid-2" style="margin:0 0 8px">
          <div>
            <label class="field-label">Suggested min words (0 = none)</label>
            <input type="number" min="0" max="1000" data-q-minwords="${ti}:${kind}:${qi}" value="${Number(q.minWords || 0)}" style="margin:0">
          </div>
          <div>
            <label class="field-label">Marking Guide / Rubric (only shown to teacher)</label>
            <input type="text" data-q-rubric="${ti}:${kind}:${qi}" value="${esc(q.rubric || '')}" placeholder="e.g. 2 marks grammar, 3 marks creativity" style="margin:0">
          </div>
        </div>
        <input type="text" data-q-sample="${ti}:${kind}:${qi}" value="${esc(q.sampleAnswer || '')}" placeholder="Model / sample answer (optional, for teacher reference)" style="margin-bottom:4px">
      ` : qType === 'short' ? `
        <label class="field-label">Accepted answers (comma-separated, e.g. photosynthesis, photo synthesis)</label>
        <input type="text" data-q-accepted="${ti}:${kind}:${qi}" value="${esc(acceptedText)}" placeholder="answer1, answer2">
        <label class="toggle-row">
          <input type="checkbox" data-q-case="${ti}:${kind}:${qi}" ${q.caseSensitive ? 'checked' : ''}>
          <span>Case-sensitive match</span>
        </label>
      ` : `
        ${(q.options || []).map((opt, oi) => `
          <div class="opt-row">
            <span class="opt-letter">${letters[oi] || oi + 1}</span>
            <input type="text" data-q-opt="${ti}:${kind}:${qi}:${oi}" value="${esc(opt || '')}" placeholder="Option ${letters[oi] || oi + 1}">
            <button type="button" class="correct-pill ${q.correctIndex === oi ? 'is-correct' : ''}" data-set-correct="${ti}:${kind}:${qi}:${oi}">
              ${q.correctIndex === oi ? '✓ Correct' : 'Mark correct'}
            </button>
            ${(q.options || []).length > 2 ? `<button type="button" class="btn sm ghost" data-del-opt="${ti}:${kind}:${qi}:${oi}" title="Remove option">×</button>` : ''}
          </div>`).join('')}
        <div class="between" style="margin-top:4px">
          ${(q.options || []).length < 6 ? `<button type="button" class="btn sm ghost" data-add-opt="${ti}:${kind}:${qi}">+ Add option</button>` : '<span></span>'}
        </div>
      `}
      <input type="text" data-q-exp="${ti}:${kind}:${qi}" value="${esc(q.explanation || '')}" placeholder="Explanation (optional, shown after checking)" style="margin-top:8px;margin-bottom:0">
    </div>`;
}

// ---------- Tab 3: Question Bank ----------
async function renderBankTab(forceReload = false) {
  const box = document.getElementById('tabContent');
  let questions = cachedBankQuestions;
  if (!Array.isArray(questions) || forceReload) {
    box.innerHTML = '<div class="card muted">Loading Question Bank…</div>';
    try {
      questions = (await adminApi('/api/bank')).questions || [];
      cachedBankQuestions = questions;
    } catch (e) {
      if (!handleAuthFailure(e)) {
        box.innerHTML = `<div class="card feedback bad">Could not load Question Bank: ${esc(e.message)} <button class="btn sm ghost" id="retryBankBtn" style="margin-left:8px">Retry</button></div>`;
        document.getElementById('retryBankBtn')?.addEventListener('click', () => renderBankTab(true));
      }
      return;
    }
  }

  let search = '';
  let subjFilter = '';
  const subjects = [...new Set(questions.map((q) => q.subject).filter(Boolean))];

  const draw = () => {
    const filtered = questions.filter((q) =>
      (!subjFilter || q.subject === subjFilter) &&
      (!search || `${q.prompt} ${q.tag} ${q.subject}`.toLowerCase().includes(search.toLowerCase()))
    );

    box.innerHTML = `
      <div class="card">
        <div class="between" style="margin-bottom:12px">
          <div>
            <h2 style="margin:0">Question Bank (${questions.length})</h2>
            <p class="muted small" style="margin:2px 0 0">Save reusable questions once and insert them into any test section.</p>
          </div>
          <button class="btn sm" id="newBankQBtn">+ Add to Question Bank</button>
        </div>

        <div id="newBankForm"></div>

        <div class="row row-grow" style="margin:10px 0 14px">
          <select id="bankSubjSel" style="margin:0">
            <option value="">All subjects</option>
            ${subjects.map((s) => `<option value="${esc(s)}" ${subjFilter === s ? 'selected' : ''}>${esc(s)}</option>`).join('')}
          </select>
          <input type="text" id="bankSearchInp" value="${esc(search)}" placeholder="Search questions…" style="margin:0">
        </div>

        ${filtered.length ? filtered.map((q) => `
          <div class="builder-q" style="margin:10px 0">
            <div class="between">
              <div class="chips" style="margin:0">
                <span class="chip">${esc(q.subject || 'General')}</span>
                ${q.tag ? `<span class="chip neutral">${esc(q.tag)}</span>` : ''}
                <span class="chip ${q.type === 'writing' ? 'warn' : q.type === 'blanks' ? 'ok' : q.type === 'short' ? 'purple' : 'neutral'}">${q.type === 'writing' ? 'Written Q/A' : q.type === 'blanks' ? 'Fill in Blanks' : q.type === 'short' ? 'Short Answer' : 'MCQ'}</span>
              </div>
              <button class="btn sm danger-soft" data-del-bank="${esc(q.id)}">Delete</button>
            </div>
            <p style="font-weight:700;margin:8px 0 4px">${esc(q.prompt)}</p>
            ${q.type === 'short'
              ? `<div class="small muted">Accepted: <b>${esc((q.acceptedAnswers || []).join(', '))}</b></div>`
              : q.type === 'blanks'
                ? `<div class="small muted">Blanks: <b>${(q.blanks || []).map((g, i) => `#${i + 1}: ${esc((g || []).join('/'))}`).join(' | ')}</b></div>`
                : q.type === 'writing'
                  ? `<div class="small muted">Max marks: <b>${q.maxMarks || 5}</b>${q.rubric ? ` · Rubric: ${esc(q.rubric)}` : ''}</div>`
                  : `<div class="small muted">${(q.options || []).map((o, i) => i === q.correctIndex ? `<b style="color:var(--ok)">✓ ${esc(o)}</b>` : esc(o)).join(' · ')}</div>`}
          </div>`).join('') : '<p class="muted small">No saved questions yet. Add one above or click "Save to Bank" while editing any test.</p>'}
      </div>`;

    document.getElementById('bankSubjSel').onchange = (e) => { subjFilter = e.target.value; draw(); };
    const sInp = document.getElementById('bankSearchInp');
    sInp.oninput = (e) => { search = e.target.value; draw(); };

    box.querySelectorAll('[data-del-bank]').forEach((b) => {
      b.onclick = async () => {
        if (!confirm('Remove this question from the Question Bank?')) return;
        try {
          questions = (await adminApi('/api/bank', { method: 'POST', body: JSON.stringify({ action: 'delete', id: b.dataset.delBank }) })).questions;
          cachedBankQuestions = questions;
          draw();
        } catch (e) {
          if (!handleAuthFailure(e)) alert(e.message);
        }
      };
    });

    document.getElementById('newBankQBtn').onclick = () => {
      const f = document.getElementById('newBankForm');
      f.innerHTML = `
        <div class="card" style="background:#f8fafc;margin:10px 0 14px">
          <h3 style="margin-top:0">New Bank Question</h3>
          <div class="grid-3" style="margin:0">
            <div><label class="field-label">Subject</label><input type="text" id="bqSubj" placeholder="English / Maths"></div>
            <div><label class="field-label">Topic Tag</label><input type="text" id="bqTag" placeholder="Fractions"></div>
            <div><label class="field-label">Type</label>
              <select id="bqType">
                <option value="mcq">Multiple Choice</option>
                <option value="blanks">Fill in the Blanks (inline ___)</option>
                <option value="short">Short Answer (exact)</option>
                <option value="writing">Short Q/A or Writing (Teacher Marked)</option>
              </select>
            </div>
          </div>
          <label class="field-label">Prompt *</label>
          <input type="text" id="bqPrompt" placeholder="Question prompt (use ___ for blanks)…">
          <div id="bqBody"></div>
          <label class="field-label">Explanation (optional)</label>
          <input type="text" id="bqExp" placeholder="Why is this the right answer?">
          <div class="row">
            <button class="btn sm" id="bqSaveBtn">Save to Bank</button>
            <button class="btn sm ghost" id="bqCancelBtn">Cancel</button>
          </div>
        </div>`;

      const renderTypeInputs = () => {
        const t = document.getElementById('bqType').value;
        document.getElementById('bqBody').innerHTML = t === 'short'
          ? `<label class="field-label">Accepted answers (comma-separated)</label><input type="text" id="bqAcc" placeholder="answer1, answer2">`
          : t === 'blanks'
            ? `<label class="field-label">Accepted answers per <code>___</code> (one line per blank, comma-separated)</label><textarea id="bqBlanks" style="min-height:70px" placeholder="Line 1: rises, comes up&#10;Line 2: east"></textarea>`
            : t === 'writing'
              ? `<div class="grid-2" style="margin:0"><input type="number" id="bqMaxMarks" min="1" max="50" value="5" placeholder="Max marks"><input type="text" id="bqRubric" placeholder="Marking guide / rubric"></div>`
              : `<div class="grid-2" style="margin:0">
              <input type="text" id="bqO0" placeholder="Option A">
              <input type="text" id="bqO1" placeholder="Option B">
              <input type="text" id="bqO2" placeholder="Option C">
              <input type="text" id="bqO3" placeholder="Option D">
            </div>
            <label class="field-label">Correct Option</label>
            <select id="bqCorr"><option value="0">A</option><option value="1">B</option><option value="2">C</option><option value="3">D</option></select>`;
      };
      renderTypeInputs();
      document.getElementById('bqType').onchange = renderTypeInputs;
      document.getElementById('bqCancelBtn').onclick = () => { f.innerHTML = ''; };
      document.getElementById('bqSaveBtn').onclick = async () => {
        const type = document.getElementById('bqType').value;
        const prompt = document.getElementById('bqPrompt').value.trim();
        if (!prompt) { alert('Prompt is required.'); return; }
        const q = {
          subject: document.getElementById('bqSubj').value.trim() || 'General',
          tag: document.getElementById('bqTag').value.trim(),
          type,
          prompt,
          explanation: document.getElementById('bqExp').value.trim(),
        };
        if (type === 'short') {
          q.acceptedAnswers = document.getElementById('bqAcc').value.split(',').map((s) => s.trim()).filter(Boolean);
          if (!q.acceptedAnswers.length) { alert('Enter at least 1 accepted answer.'); return; }
        } else if (type === 'blanks') {
          q.blanks = document.getElementById('bqBlanks').value.split('\n').map((l) => l.split(',').map((s) => s.trim()).filter(Boolean)).filter((g) => g.length);
          if (!q.blanks.length) { alert('Enter accepted answers for at least 1 blank.'); return; }
        } else if (type === 'writing') {
          q.maxMarks = Math.max(1, Number(document.getElementById('bqMaxMarks').value || 5));
          q.rubric = document.getElementById('bqRubric').value.trim();
        } else {
          q.options = [0, 1, 2, 3].map((i) => document.getElementById('bqO' + i).value.trim()).filter(Boolean);
          if (q.options.length < 2) { alert('Enter at least 2 options.'); return; }
          q.correctIndex = Math.min(Number(document.getElementById('bqCorr').value || 0), q.options.length - 1);
        }
        try {
          questions = (await adminApi('/api/bank', { method: 'POST', body: JSON.stringify({ action: 'add', question: q }) })).questions;
          cachedBankQuestions = questions;
          draw();
        } catch (e) {
          if (!handleAuthFailure(e)) alert(e.message);
        }
      };
    };
  };

  draw();
}

function parseBulkMcqs(text) {
  const blocks = String(text || '').trim().split(/\n\s*\n+/);
  const results = [];
  for (const block of blocks) {
    const lines = block.split('\n').map((l) => l.trim()).filter(Boolean);
    if (lines.length < 3) continue;
    let prompt = lines[0].replace(/^\d+[\).\s]+/, '').trim();
    const options = [];
    let correctIndex = 0;
    let explanation = '';
    for (let i = 1; i < lines.length; i++) {
      const line = lines[i];
      const optMatch = line.match(/^([A-Fa-f])[\)\].:\-]\s*(.+)$/);
      if (optMatch) {
        let optText = optMatch[2].trim();
        if (/\*$/.test(optText) || /\(correct\)$/i.test(optText)) {
          correctIndex = options.length;
          optText = optText.replace(/(\*|\(correct\))$/i, '').trim();
        }
        options.push(optText);
        continue;
      }
      const ansMatch = line.match(/^(?:Answer|Ans|Correct)\s*[:\-]\s*([A-Fa-f])/i);
      if (ansMatch) {
        const idx = ansMatch[1].toUpperCase().charCodeAt(0) - 65;
        if (idx >= 0) correctIndex = idx;
        continue;
      }
      const expMatch = line.match(/^(?:Explanation|Exp|Reason)\s*[:\-]\s*(.+)$/i);
      if (expMatch) {
        explanation = expMatch[1].trim();
        continue;
      }
      if (!options.length) prompt += ' ' + line;
    }
    if (prompt && options.length >= 2) {
      if (correctIndex >= options.length) correctIndex = 0;
      results.push({ prompt, options, correctIndex, explanation });
    }
  }
  return results;
}

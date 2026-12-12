import { app, esc, api, slugify, fmtDateTime, fmtTime, fmtDuration } from './app.js';

const adminPw = () => sessionStorage.getItem('adminPw') || '';
const adminApi = (path, opts = {}) => api(path, { ...opts, headers: { 'x-admin-password': adminPw() } });
const adminPost = (body) => adminApi('/api/admin', { method: 'POST', body: JSON.stringify(body) });

let activeTab = 'attempts'; // 'attempts' | 'exams'
let selectedAttemptKey = null;

export async function viewAdmin() {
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

  app.innerHTML = '<div class="card muted">Loading teacher dashboard…</div>';
  let exams, attempts, storageWarning;
  try {
    const [exRes, atRes] = await Promise.all([
      adminApi('/api/admin?action=exams'),
      adminApi('/api/admin?action=attempts'),
    ]);
    exams = exRes.exams;
    attempts = atRes.attempts;
    storageWarning = atRes.storageWarning || exRes.storageWarning;
  } catch (e) {
    sessionStorage.removeItem('adminPw');
    app.innerHTML = `<div class="card"><h2>Session expired</h2><p class="muted">${esc(e.message)}</p><button class="btn" onclick="location.reload()">Log in again</button></div>`;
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
        <button class="btn sm secondary" id="refreshDashBtn">↻ Refresh</button>
        <button class="btn sm ghost" id="logoutBtn">Log out</button>
      </div>
    </div>

    ${storageWarning ? `<div class="feedback bad" style="margin-top:12px">⚠️ ${esc(storageWarning)}</div>` : ''}

    <div class="kpi-grid">
      <div class="kpi-card"><div class="kpi-val">${attempts.length}</div><div class="kpi-lbl">Total Attempts</div></div>
      <div class="kpi-card"><div class="kpi-val" style="color:var(--warn)">${inProgressCount}</div><div class="kpi-lbl">In Progress Now</div></div>
      <div class="kpi-card"><div class="kpi-val" style="color:var(--ok)">${completedAttempts.length}</div><div class="kpi-lbl">Completed</div></div>
      <div class="kpi-card"><div class="kpi-val">${avgPct != null ? avgPct + '%' : '—'}</div><div class="kpi-lbl">Avg Completed Score</div></div>
    </div>

    <div class="tabs">
      <button class="tab-btn ${activeTab === 'attempts' ? 'active' : ''}" id="tabAttempts">Student Progress (${attempts.length})</button>
      <button class="tab-btn ${activeTab === 'exams' ? 'active' : ''}" id="tabExams">Tests & Questions (${exams.length})</button>
    </div>

    <div id="tabContent"></div>`;

  document.getElementById('refreshDashBtn').onclick = () => viewAdmin();
  document.getElementById('logoutBtn').onclick = () => { sessionStorage.removeItem('adminPw'); viewAdmin(); };
  document.getElementById('tabAttempts').onclick = () => { activeTab = 'attempts'; viewAdmin(); };
  document.getElementById('tabExams').onclick = () => { activeTab = 'exams'; viewAdmin(); };

  if (activeTab === 'attempts') {
    renderAttemptsTab(exams, attempts);
  } else {
    renderExamsTab(exams);
  }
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
      (!fst || a.status === fst) &&
      (!fs || a.student.toLowerCase().includes(fs))
    );

    document.getElementById('attemptRows').innerHTML = rows.length ? rows.map((a) => {
      const isLive = a.status === 'in_progress';
      const swCount = (a.tabSwitches || []).length;
      const clCount = (a.siteCloses || []).length;
      const lastTs = a.lastCheckedAt || a.finishedAt;
      const sel = selectedAttemptKey === a.key ? 'selected' : '';
      return `
        <tr class="clickable ${sel}" data-key="${esc(a.key)}">
          <td><b>${esc(a.student)}</b> <span class="muted small">#${a.attemptNumber || 1}</span></td>
          <td>${esc(a.examTitle)}</td>
          <td>${isLive ? '<span class="chip warn">In Progress</span>' : '<span class="chip ok">Completed</span>'}</td>
          <td>
            <b>${a.score}/${a.totalQuestions}</b> (${a.percent}%)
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
  try {
    a = (await adminApi('/api/admin?action=attempt&key=' + encodeURIComponent(key))).attempt;
  } catch (e) {
    box.innerHTML = `<div class="card feedback bad">${esc(e.message)}</div>`;
    return;
  }

  const wrong = (a.answers || []).filter((x) => !x.correct);
  const tabSwitches = a.tabSwitches || [];
  const siteCloses = a.siteCloses || [];

  box.innerHTML = `
    <div class="card">
      <div class="between">
        <div>
          <span class="chip ${a.status === 'in_progress' ? 'warn' : 'ok'}">${a.status === 'in_progress' ? 'In Progress' : 'Completed'}</span>
          <h2 style="margin:6px 0 2px">${esc(a.student)} — ${esc(a.examTitle)} (Attempt #${a.attemptNumber || 1})</h2>
        </div>
        <button class="btn sm danger-soft" id="delAttemptBtn">Delete Attempt</button>
      </div>

      <div class="kpi-grid" style="margin-top:12px">
        <div class="kpi-card"><div class="kpi-val">${a.score}/${a.totalQuestions}</div><div class="kpi-lbl">Score (${a.percent}%) · ${a.answered}/${a.totalQuestions} answered</div></div>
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
          <thead><tr><th>Section</th><th>Answered</th><th>Score</th><th>Lesson</th></tr></thead>
          <tbody>
            ${(a.perTopic || []).map((p) => {
              const l = (a.lessons || []).find((x) => x.topicId === p.topicId || x.title === p.title);
              return `<tr>
                <td><b>${esc(p.title)}</b></td>
                <td>${p.answered ?? p.total}/${p.total}</td>
                <td><b>${p.correct}/${p.total}</b></td>
                <td class="small">${l ? `${l.quickCheckPassed ? '✅ Passed' : 'In progress'} · ${l.seconds}s · ${l.scrolledToEnd ? 'Scrolled' : 'Not scrolled'}` : '<span class="muted">—</span>'}</td>
              </tr>`;
            }).join('')}
          </tbody>
        </table>
      </div>

      <h3 style="margin:18px 0 8px">Wrong Answers (${wrong.length})</h3>
      ${wrong.length ? wrong.map((x) => `
        <div style="padding:10px 0;border-bottom:1px solid var(--line)">
          <div><b>${esc(x.prompt)}</b> <span class="muted small">(${esc(x.topicTitle)}${x.seconds != null ? `, ${x.seconds}s` : ''})</span></div>
          <div class="small"><span style="color:var(--bad)">Gave: ${esc(x.options?.[x.choice] ?? '—')}</span> · <span style="color:var(--ok)">Correct: ${esc(x.options?.[x.correctIndex])}</span></div>
        </div>`).join('') : '<p class="muted small">No wrong answers recorded yet.</p>'}
    </div>`;

  box.scrollIntoView({ behavior: 'smooth', block: 'nearest' });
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
        <div class="card">
          <div class="between">
            <div class="chips" style="margin:0">
              ${e.subject ? `<span class="chip">${esc(e.subject)}</span>` : ''}
              ${e.grade !== '' ? `<span class="chip neutral">Grade ${esc(e.grade)}</span>` : ''}
              <span class="chip ${e.settings?.feedback === 'instant' ? 'ok' : 'neutral'}">${e.settings?.feedback === 'instant' ? 'Practice' : 'Exam'}</span>
            </div>
            <span class="muted small">${esc(e.source)}</span>
          </div>
          <h3 style="margin:8px 0 4px">${esc(e.title)}</h3>
          <p class="muted small" style="margin:0 0 10px">${e.topicCount} sections · ${e.questionCount} questions</p>
          <div class="row">
            <button class="btn sm secondary" data-copy="${esc(e.id)}">Copy link</button>
            <button class="btn sm" data-edit="${esc(e.id)}">Edit test</button>
            <button class="btn sm ghost" data-dup="${esc(e.id)}">Duplicate</button>
            <button class="btn sm danger-soft" data-del="${esc(e.id)}">Delete</button>
          </div>
        </div>`).join('')}
    </div>
    <div id="examEditor"></div>`;

  box.querySelectorAll('[data-copy]').forEach((b) => {
    b.onclick = async () => {
      const link = location.origin + location.pathname + '#/exam/' + b.dataset.copy;
      try { await navigator.clipboard.writeText(link); b.textContent = 'Copied!'; }
      catch { prompt('Copy student link:', link); }
      setTimeout(() => { b.textContent = 'Copy link'; }, 1500);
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
      questionsPerBatch: Math.max(1, Number(out.settings?.questionsPerBatch || 2)),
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
        quickCheck: (t.quickCheck || []).filter((q) => q.prompt?.trim()).map((q) => {
          const opts = (q.options || []).map((o) => String(o || '').trim()).filter(Boolean);
          const ci = Math.max(0, Math.min(Number(q.correctIndex || 0), Math.max(0, opts.length - 1)));
          return {
            prompt: q.prompt.trim(),
            options: opts,
            correctIndex: ci,
            explanation: String(q.explanation || '').trim(),
          };
        }),
        questions: (t.questions || []).map((q) => ({
          prompt: String(q.prompt || '').trim(),
          options: (q.options || []).map((o) => String(o || '').trim()),
          correctIndex: Number(q.correctIndex || 0),
          explanation: String(q.explanation || '').trim(),
        })),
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
      <div class="grid-2" style="margin-top:0">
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
        <div>
          <label class="field-label">Grade / Class</label>
          <input type="text" id="exGrade" value="${esc(draft.grade ?? '')}" placeholder="e.g. 5">
        </div>
      </div>

      <label class="field-label">Description (shown to students)</label>
      <input type="text" id="exDesc" value="${esc(draft.description || '')}" placeholder="Short summary of what this test covers">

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
          <div style="display:flex;flex-direction:column;justify-content:center">
            <label class="toggle-row">
              <input type="checkbox" id="exReqLessons" ${draft.settings.requireLessons !== false ? 'checked' : ''}>
              <span>Require section lesson before questions</span>
            </label>
            <label class="toggle-row">
              <input type="checkbox" id="exAutoSubmit" ${draft.settings.autoSubmitOnSwitch ? 'checked' : ''}>
              <span>Auto-submit if switch threshold exceeded</span>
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
                      <button class="btn sm secondary" data-paste-mcqs="${ti}">📋 Quick Paste MCQs</button>
                      <button class="btn sm" data-add-q="${ti}">+ Add Question</button>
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
    document.getElementById('exReqLessons').onchange = (e) => { draft.settings.requireLessons = e.target.checked; };
    document.getElementById('exAutoSubmit').onchange = (e) => { draft.settings.autoSubmitOnSwitch = e.target.checked; };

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

    // Question inputs & option controls
    body.querySelectorAll('[data-q-prompt]').forEach((el) => {
      const [ti, kind, qi] = el.dataset.qPrompt.split(':');
      const list = kind === 'qc' ? draft.topics[ti].quickCheck : draft.topics[ti].questions;
      el.oninput = () => { list[qi].prompt = el.value; };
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

  renderBuilder();
  editor.scrollIntoView({ behavior: 'smooth' });
}

function renderBuilderQuestion(ti, qi, q, isQuick, letters, totalLen) {
  const kind = isQuick ? 'qc' : 'q';
  const label = isQuick ? `Quick Check ${qi + 1}` : `Question ${qi + 1}`;
  return `
    <div class="builder-q">
      <div class="between" style="margin-bottom:8px">
        <span class="q-badge">${label}</span>
        <div class="row">
          ${qi > 0 ? `<button type="button" class="btn sm ghost" data-move-q="${ti}:${kind}:${qi}:-1">↑</button>` : ''}
          ${qi < totalLen - 1 ? `<button type="button" class="btn sm ghost" data-move-q="${ti}:${kind}:${qi}:1">↓</button>` : ''}
          <button type="button" class="btn sm ghost" data-dup-q="${ti}:${kind}:${qi}">Duplicate</button>
          <button type="button" class="btn sm danger-soft" data-del-q="${ti}:${kind}:${qi}">Delete</button>
        </div>
      </div>
      <input type="text" data-q-prompt="${ti}:${kind}:${qi}" value="${esc(q.prompt || '')}" placeholder="Enter question prompt…">
      ${(q.options || []).map((opt, oi) => `
        <div class="opt-row">
          <span class="opt-letter">${letters[oi] || oi + 1}</span>
          <input type="text" data-q-opt="${ti}:${kind}:${qi}:${oi}" value="${esc(opt || '')}" placeholder="Option ${letters[oi] || oi + 1}">
          <button type="button" class="correct-pill ${q.correctIndex === oi ? 'is-correct' : ''}" data-set-correct="${ti}:${kind}:${qi}:${oi}">
            ${q.correctIndex === oi ? '✓ Correct' : 'Mark correct'}
          </button>
          ${q.options.length > 2 ? `<button type="button" class="btn sm ghost" data-del-opt="${ti}:${kind}:${qi}:${oi}" title="Remove option">×</button>` : ''}
        </div>`).join('')}
      <div class="between" style="margin-top:4px">
        ${q.options.length < 6 ? `<button type="button" class="btn sm ghost" data-add-opt="${ti}:${kind}:${qi}">+ Add option</button>` : '<span></span>'}
      </div>
      <input type="text" data-q-exp="${ti}:${kind}:${qi}" value="${esc(q.explanation || '')}" placeholder="Explanation (optional, shown after checking)" style="margin-top:8px;margin-bottom:0">
    </div>`;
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

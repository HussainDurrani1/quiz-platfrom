// Multi-Teacher Portal: Auth, Classes, Private Student Roster, Visual Test Builder,
// Grading & Immediate Image Cleanup, Activity Timeline, and Question Bank.
import {
  app, esc, api, fmtDateTime, fmtDuration, updateNavBar,
  setWideLayout, renderProgressLoader, renderSidebarSkeleton, renderInlineSkeletonCard,
} from './app.js';

const LS_TEACHER_SESSION = 'qp_teacher_session_v1';

function readSession() {
  try {
    const raw = localStorage.getItem(LS_TEACHER_SESSION);
    return raw ? JSON.parse(raw) : null;
  } catch { return null; }
}
function writeSession(sess) {
  try {
    if (sess) localStorage.setItem(LS_TEACHER_SESSION, JSON.stringify(sess));
    else localStorage.removeItem(LS_TEACHER_SESSION);
  } catch { /* ignore */ }
}

async function getValidAccessToken() {
  const s = readSession();
  if (!s?.accessToken) return null;
  const nowSec = Math.floor(Date.now() / 1000);
  if (s.expiresAt && s.expiresAt - nowSec < 90 && s.refreshToken) {
    try {
      const r = await api('/api/auth', { method: 'POST', body: JSON.stringify({ action: 'refresh', refreshToken: s.refreshToken }) });
      if (r?.session?.accessToken) {
        writeSession(r.session);
        return r.session.accessToken;
      }
    } catch {
      writeSession(null);
      return null;
    }
  }
  return s.accessToken;
}

async function teacherApi(path, opts = {}) {
  let token = await getValidAccessToken();
  if (!token) {
    const err = new Error('Please log in as a teacher.');
    err.status = 401;
    throw err;
  }
  try {
    return await api(path, {
      ...opts,
      headers: { Authorization: `Bearer ${token}`, ...(opts.headers || {}) },
    });
  } catch (e) {
    const s = readSession();
    if (e?.status === 401 && s?.refreshToken) {
      try {
        const r = await api('/api/auth', { method: 'POST', body: JSON.stringify({ action: 'refresh', refreshToken: s.refreshToken }) });
        if (r?.session?.accessToken) {
          writeSession(r.session);
          token = r.session.accessToken;
          return await api(path, {
            ...opts,
            headers: { Authorization: `Bearer ${token}`, ...(opts.headers || {}) },
          });
        }
      } catch { /* fall through */ }
    }
    throw e;
  }
}

const teacherPost = (path, body) => teacherApi(path, { method: 'POST', body: JSON.stringify(body) });

export async function fetchAuthorizedAttachment(attachmentId) {
  return teacherApi(`/api/attachments?id=${encodeURIComponent(attachmentId)}`);
}

export function openImageLightbox(src, caption = '') {
  const m = document.createElement('div');
  m.className = 'modal';
  m.innerHTML = `
    <div class="card" style="max-width:96vw;padding:14px;text-align:center">
      <div class="between" style="margin-bottom:8px">
        <span class="small muted">${esc(caption)}</span>
        <button class="btn sm ghost" id="closeImgLightbox">✕ Close</button>
      </div>
      <img src="${esc(src)}" class="modal-img" alt="Student work">
    </div>`;
  document.body.appendChild(m);
  m.onclick = (ev) => { if (ev.target === m || ev.target.id === 'closeImgLightbox') m.remove(); };
}

export function renderAttachmentPlaceholderHtml(att) {
  if (!att) return '';
  if (att.status !== 'active') {
    const label = att.deleteReason === 'expired_incomplete'
      ? '⏳ Attachment expired after 15 days of incomplete test'
      : '🗑️ Image deleted after grading';
    return `<div class="attach-deleted">${label}${att.deletedAt ? ` · <span class="muted">${esc(fmtDateTime(att.deletedAt))}</span>` : ''}</div>`;
  }
  return `<div class="attach-box" data-att-slot="${esc(att.id)}"><span class="muted small">📎 Student attached work photo — loading preview…</span></div>`;
}

export async function hydrateAttachmentSlots(container, fetcher) {
  const slots = [...container.querySelectorAll('[data-att-slot]')];
  await Promise.all(slots.map(async (el) => {
    const id = el.dataset.attSlot;
    try {
      const info = await fetcher(id);
      if (info.deleted) {
        const label = info.deleteReason === 'expired_incomplete'
          ? '⏳ Attachment expired after 15 days of incomplete test'
          : '🗑️ Image deleted after grading';
        el.outerHTML = `<div class="attach-deleted">${label}</div>`;
        return;
      }
      const src = info.dataUrl || info.url;
      el.innerHTML = `
        <div class="between"><span class="small"><b>📎 Attached Student Work</b></span><span class="muted small">Click photo to zoom</span></div>
        <img src="${esc(src)}" class="attach-thumb" alt="Student attached work">`;
      el.querySelector('img').onclick = () => openImageLightbox(src, 'Attached student work');
    } catch (e) {
      el.innerHTML = `<span class="small muted">Could not load image (${esc(e.message)})</span>`;
    }
  }));
}

let activeTab = 'classes'; // 'classes' | 'attempts' | 'tests' | 'bank' | 'account'
let selectedClassFilter = '';
let selectedAttemptId = null;
let viewGen = 0;

export async function viewAdmin() { return viewTeacher(); }

export async function viewTeacher(fromAuth = false) {
  updateNavBar('#/teacher');
  const token = await getValidAccessToken();
  if (!token) {
    renderTeacherAuthScreen();
    return;
  }

  const gen = ++viewGen;
  const teacherNav = [
    { key: 'classes', icon: 'groups', label: 'Classes & Students' },
    { key: 'attempts', icon: 'fact_check', label: 'Progress & Marking' },
    { key: 'tests', icon: 'edit_note', label: 'Tests' },
    { key: 'bank', icon: 'library_books', label: 'Question Bank' },
    { key: 'account', icon: 'manage_accounts', label: 'Account' },
  ];
  const tabHeadlines = {
    classes: ['Loading your classes…', 'Fetching active rosters, invite codes, and class assignments.'],
    attempts: ['Loading student progress…', 'Fetching live solving status, timestamps, and pending marking queue.'],
    tests: ['Loading your tests…', 'Fetching custom exams, timers, and class assignments.'],
    bank: ['Loading Question Bank…', 'Fetching saved reusable questions across subjects.'],
    account: ['Loading account settings…', 'Checking teacher profile and attachment storage mode.'],
  };
  const [hl, subl] = tabHeadlines[activeTab] || ['Loading your workspace…', 'Fetching active rosters, quizzes, and pending reviews.'];

  if (fromAuth) {
    setWideLayout(false);
    app.innerHTML = renderProgressLoader({
      title: 'Opening your workspace',
      subtitle: 'Private Classroom Assessment Platform',
      label: 'Loading classes, tests & student submissions…',
      percent: 65,
      steps: [
        { state: 'done', text: 'Teacher account verified' },
        { state: 'active', text: 'Syncing private classes & Question Bank…' },
        { state: 'pending', text: 'Preparing Teacher Workspace' },
      ],
    });
  } else {
    setWideLayout(true);
    app.innerHTML = renderSidebarSkeleton({
      kicker: 'Teacher Panel',
      sidebarTitle: 'Teacher Workspace',
      sidebarSub: 'Private classes & tests',
      navItems: teacherNav,
      activeKey: activeTab,
      headline: hl,
      subline: subl,
      showKpis: true,
      kpiCount: 4,
      cardRows: 5,
    });
  }

  let meRes, clsRes, tstRes, attRes;
  try {
    [meRes, clsRes, tstRes, attRes] = await Promise.all([
      teacherApi('/api/auth?action=me'),
      teacherApi('/api/classes?action=list'),
      teacherApi('/api/tests?action=list'),
      teacherApi('/api/attempts?action=list'),
    ]);
    if (gen !== viewGen) return;
  } catch (e) {
    if (gen !== viewGen) return;
    setWideLayout(false);
    if (e?.status === 401) {
      writeSession(null);
      renderTeacherAuthScreen('Session expired. Please log in again.');
      return;
    }
    app.innerHTML = `
      <div class="card">
        <h2>Could not load Teacher Workspace</h2>
        <p class="muted">${esc(e?.message || 'Network error')}</p>
        <div class="row">
          <button class="btn" id="retryTeacherBtn">Retry</button>
          <button class="btn ghost" id="logoutErrBtn">Log out</button>
        </div>
      </div>`;
    document.getElementById('retryTeacherBtn').onclick = () => viewTeacher();
    document.getElementById('logoutErrBtn').onclick = () => { writeSession(null); viewTeacher(); };
    return;
  }

  setWideLayout(true);
  const teacher = meRes.teacher;
  const attachMode = meRes.attachmentMode;
  const classes = clsRes.classes || [];
  const tests = tstRes.tests || [];
  const bankCount = tstRes.bankCount || 0;
  const attempts = attRes.attempts || [];

  const inProgressCount = attempts.filter((a) => a.status === 'in_progress').length;
  const needsMarkingCount = attempts.filter((a) => (a.pendingReviewCount || 0) > 0).length;

  app.innerHTML = `
    <div class="app-shell">
      <aside class="app-sidebar">
        <div class="app-sidebar-head">
          <div class="app-sidebar-kicker">Teacher Panel</div>
          <div class="app-sidebar-title">${esc(teacher.display_name)}</div>
          ${teacher.school_name ? `<div class="app-sidebar-sub">${esc(teacher.school_name)}</div>` : '<div class="app-sidebar-sub">Private Workspace</div>'}
        </div>

        <nav class="app-sidebar-nav" aria-label="Teacher workspace navigation">
          <button type="button" class="app-sidebar-link ${activeTab === 'classes' ? 'active' : ''}" data-t-tab="classes">
            <span class="app-sidebar-link-main">
              <span class="material-symbols-outlined" aria-hidden="true">groups</span>
              <span>Classes &amp; Students</span>
            </span>
            <span class="app-sidebar-badge">${classes.length}</span>
          </button>
          <button type="button" class="app-sidebar-link ${activeTab === 'attempts' ? 'active' : ''}" data-t-tab="attempts">
            <span class="app-sidebar-link-main">
              <span class="material-symbols-outlined" aria-hidden="true">fact_check</span>
              <span>Progress &amp; Marking</span>
            </span>
            <span class="app-sidebar-badge">${needsMarkingCount > 0 ? `${needsMarkingCount} to mark` : attempts.length}</span>
          </button>
          <button type="button" class="app-sidebar-link ${activeTab === 'tests' ? 'active' : ''}" data-t-tab="tests">
            <span class="app-sidebar-link-main">
              <span class="material-symbols-outlined" aria-hidden="true">edit_note</span>
              <span>Tests</span>
            </span>
            <span class="app-sidebar-badge">${tests.length}</span>
          </button>
          <button type="button" class="app-sidebar-link ${activeTab === 'bank' ? 'active' : ''}" data-t-tab="bank">
            <span class="app-sidebar-link-main">
              <span class="material-symbols-outlined" aria-hidden="true">library_books</span>
              <span>Question Bank</span>
            </span>
            <span class="app-sidebar-badge">${bankCount}</span>
          </button>
          <button type="button" class="app-sidebar-link ${activeTab === 'account' ? 'active' : ''}" data-t-tab="account">
            <span class="app-sidebar-link-main">
              <span class="material-symbols-outlined" aria-hidden="true">manage_accounts</span>
              <span>Account</span>
            </span>
          </button>
        </nav>

        <div class="app-sidebar-foot">
          <label class="field-label" for="globalClassFilter" style="margin:0;font-size:11px;text-transform:uppercase;letter-spacing:0.06em;color:var(--muted)">Class Filter</label>
          <select id="globalClassFilter" style="margin:0;padding:8px 10px;font-size:13px">
            <option value="">All Classes (${classes.length})</option>
            ${classes.map((c) => `<option value="${esc(c.id)}" ${selectedClassFilter === c.id ? 'selected' : ''}>${esc(c.name)} (${esc(c.class_code)})</option>`).join('')}
          </select>
          <button type="button" class="btn sm full" id="topNewTestBtn">+ New Test</button>
          <div class="row" style="gap:6px">
            <button type="button" class="btn sm ghost" id="refreshDashBtn" style="flex:1">↻ Refresh</button>
            <button type="button" class="btn sm ghost" id="logoutBtn" style="flex:1">Log out</button>
          </div>
        </div>
      </aside>

      <div class="app-main">
        <div class="between" style="flex-wrap:wrap;gap:10px;margin-bottom:4px">
          <div>
            <h1 style="margin:0">Teacher Workspace</h1>
            <p class="muted small" style="margin:2px 0 0">Manage private classes, student progress, quizzes, and marking.</p>
          </div>
        </div>

        ${meRes.seededCount ? `<div class="feedback ok" style="margin-top:12px">🎉 Welcome! Imported ${meRes.seededCount} sample tests into your private class workspace.</div>` : ''}

        <div class="kpi-grid">
          <div class="kpi-card">
            <div class="kpi-val">${classes.length}</div>
            <div class="kpi-lbl">Private Classes</div>
            <div class="kpi-sub">Isolated class workspaces</div>
          </div>
          <div class="kpi-card">
            <div class="kpi-val">${tests.length}</div>
            <div class="kpi-lbl">Your Tests</div>
            <div class="kpi-sub">${bankCount} in Question Bank</div>
          </div>
          <div class="kpi-card">
            <div class="kpi-val">${inProgressCount}</div>
            <div class="kpi-lbl">Active Now</div>
            <div class="kpi-sub">Students solving</div>
          </div>
          <div class="kpi-card">
            <div class="kpi-val">${needsMarkingCount}</div>
            <div class="kpi-lbl">Needs Marking</div>
            <div class="kpi-sub">Written / photo reviews</div>
          </div>
        </div>

        <div id="tabContent"></div>
      </div>
    </div>`;

  const switchTab = (tab) => {
    activeTab = tab;
    document.querySelectorAll('[data-t-tab]').forEach((b) => b.classList.toggle('active', b.dataset.tTab === tab));
    if (tab === 'classes') renderClassesTab(classes, tests);
    else if (tab === 'attempts') renderAttemptsTab(classes, attempts);
    else if (tab === 'tests') renderTestsTab(classes, tests, attachMode);
    else if (tab === 'bank') renderBankTab(attachMode);
    else renderAccountTab(teacher, attachMode);
  };

  document.getElementById('globalClassFilter').onchange = (e) => {
    selectedClassFilter = e.target.value;
    switchTab(activeTab);
  };
  document.getElementById('refreshDashBtn').onclick = () => viewTeacher();
  document.getElementById('logoutBtn').onclick = () => { writeSession(null); viewTeacher(); };
  document.getElementById('topNewTestBtn').onclick = () => {
    switchTab('tests');
    document.getElementById('newTestBtn')?.click();
  };
  document.querySelectorAll('[data-t-tab]').forEach((b) => {
    b.onclick = () => switchTab(b.dataset.tTab);
  });

  switchTab(activeTab);
}

// ---------- Teacher Login / Signup ----------
function renderTeacherAuthScreen(initialMsg = '') {
  setWideLayout(false);
  let mode = 'login'; // 'login' | 'signup' | 'reset'
  const draw = (msg = initialMsg, isOk = false) => {
    app.innerHTML = `
      <div class="card" style="max-width:460px;margin:26px auto">
        <div class="tabs" style="margin-top:0">
          <button class="tab-btn ${mode === 'login' ? 'active' : ''}" id="tAuthLoginTab">Teacher Log In</button>
          <button class="tab-btn ${mode === 'signup' ? 'active' : ''}" id="tAuthSignupTab">Create Account</button>
        </div>
        ${mode === 'signup' ? `
          <h2 style="margin-top:6px">Create Teacher Account</h2>
          <p class="muted small">Get your own private classes, student rosters, tests, and leaderboards.</p>
          <label class="field-label">Your Name *</label>
          <input type="text" id="tName" placeholder="e.g. Amina Ali">
          <label class="field-label">Academy / School (optional)</label>
          <input type="text" id="tSchool" placeholder="e.g. Bright Future Tuition">
          <label class="field-label">Email *</label>
          <input type="email" id="tEmail" placeholder="you@example.com">
          <label class="field-label">Password * (min 6 chars)</label>
          <input type="password" id="tPw" placeholder="Create password">
          <button class="btn lg full" id="tSubmitBtn">Create Teacher Account →</button>
        ` : mode === 'reset' ? `
          <h2 style="margin-top:6px">Reset Password</h2>
          <p class="muted small">Enter your teacher email to receive a password reset link.</p>
          <label class="field-label">Email *</label>
          <input type="email" id="tEmail" placeholder="you@example.com">
          <div class="row">
            <button class="btn lg" id="tSubmitBtn">Send Reset Email</button>
            <button class="btn ghost" id="backToLoginBtn">Back</button>
          </div>
        ` : `
          <h2 style="margin-top:6px">Teacher Log In</h2>
          <p class="muted small">Access your private classes, student submissions, and tests.</p>
          <label class="field-label">Email *</label>
          <input type="email" id="tEmail" placeholder="teacher@example.com">
          <label class="field-label">Password *</label>
          <input type="password" id="tPw" placeholder="Your password">
          <button class="btn lg full" id="tSubmitBtn">Log in to Workspace →</button>
          <div style="margin-top:10px;text-align:right">
            <button class="btn sm ghost" id="forgotPwBtn">Forgot password?</button>
          </div>
        `}
        <div id="tAuthMsg" style="margin-top:10px">${msg ? `<div class="feedback ${isOk ? 'ok' : 'bad'}">${esc(msg)}</div>` : ''}</div>
      </div>`;

    document.getElementById('tAuthLoginTab').onclick = () => { mode = 'login'; draw(''); };
    document.getElementById('tAuthSignupTab').onclick = () => { mode = 'signup'; draw(''); };
    document.getElementById('forgotPwBtn')?.addEventListener('click', () => { mode = 'reset'; draw(''); });
    document.getElementById('backToLoginBtn')?.addEventListener('click', () => { mode = 'login'; draw(''); });

    const submit = async () => {
      const msgBox = document.getElementById('tAuthMsg');
      const btn = document.getElementById('tSubmitBtn');
      btn.disabled = true;
      msgBox.innerHTML = '';
      try {
        if (mode === 'reset') {
          await api('/api/auth', { method: 'POST', body: JSON.stringify({ action: 'resetPassword', email: document.getElementById('tEmail').value }) });
          draw('Password reset link sent if an account exists for that email.', true);
          return;
        }
        const payload = {
          action: mode,
          email: document.getElementById('tEmail').value,
          password: document.getElementById('tPw').value,
        };
        if (mode === 'signup') {
          payload.displayName = document.getElementById('tName').value;
          payload.schoolName = document.getElementById('tSchool').value;
        }
        const res = await api('/api/auth', { method: 'POST', body: JSON.stringify(payload) });
        if (res.needsEmailConfirm) {
          mode = 'login';
          draw(res.message, true);
          return;
        }
        writeSession(res.session);
        viewTeacher(true);
      } catch (e) {
        btn.disabled = false;
        msgBox.innerHTML = `<div class="feedback bad">${esc(e.message)}</div>`;
      }
    };
    document.getElementById('tSubmitBtn').onclick = submit;
    document.getElementById('tPw')?.addEventListener('keydown', (ev) => { if (ev.key === 'Enter') submit(); });
  };
  draw();
}

// ---------- Tab 1: Classes & Private Student Management ----------
function renderClassesTab(classes, tests) {
  const box = document.getElementById('tabContent');
  const shown = selectedClassFilter ? classes.filter((c) => c.id === selectedClassFilter) : classes;

  box.innerHTML = `
    <div class="between" style="margin-bottom:12px">
      <h2 style="margin:0">Your Classes</h2>
      <button class="btn" id="newClassBtn">+ Create Class</button>
    </div>
    <div id="newClassForm"></div>
    ${shown.length ? `
      <div class="grid-2">
        ${shown.map((c) => `
          <div class="card" style="display:flex;flex-direction:column;justify-content:space-between">
            <div>
              <div class="between" style="gap:8px">
                <span class="code-pill" title="Student class access code">${esc(c.class_code)}</span>
                <div class="chips" style="margin:0">
                  ${c.subject ? `<span class="chip">${esc(c.subject)}</span>` : ''}
                  ${c.grade ? `<span class="chip neutral">${esc(c.grade)}</span>` : ''}
                </div>
              </div>
              <h3 style="margin:10px 0 4px">${esc(c.name)}</h3>
              <p class="muted small" style="margin:0 0 12px">${c.studentCount} student(s) · ${c.assignmentCount} assigned test(s)</p>
            </div>
            <div>
              <button class="btn full" data-open-class="${esc(c.id)}" style="margin-bottom:8px">Open Class, Students &amp; Tests →</button>
              <div class="row">
                <button class="btn sm ghost" style="flex:1" data-copy-code="${esc(c.class_code)}">🔗 Copy Invite Link</button>
                <button class="btn sm ghost" data-rotate-code="${esc(c.id)}">↻ New Code</button>
              </div>
            </div>
          </div>`).join('')}
      </div>
    ` : '<div class="card muted">No classes yet. Click <b>+ Create Class</b> to add your first class!</div>'}
    <div id="classDetailPanel"></div>`;

  document.getElementById('newClassBtn').onclick = () => {
    const f = document.getElementById('newClassForm');
    f.innerHTML = `
      <div class="card" style="border:2px solid var(--brand);margin-bottom:14px">
        <h3 style="margin-top:0">Create New Private Class</h3>
        <div class="grid-3" style="margin:0">
          <div><label class="field-label">Class Name *</label><input type="text" id="ncName" placeholder="e.g. BSCS Semester 1"></div>
          <div><label class="field-label">Subject</label><input type="text" id="ncSubj" placeholder="e.g. Mathematics"></div>
          <div><label class="field-label">Grade / Semester</label><input type="text" id="ncGrade" placeholder="e.g. Grade 10"></div>
        </div>
        <label class="toggle-row">
          <input type="checkbox" id="ncLb" checked>
          <span>Enable private leaderboard inside this class</span>
        </label>
        <div id="ncMsg"></div>
        <div class="row" style="margin-top:10px">
          <button class="btn" id="ncSaveBtn">Create Class ✓</button>
          <button class="btn ghost" id="ncCancelBtn">Cancel</button>
        </div>
      </div>`;
    document.getElementById('ncCancelBtn').onclick = () => { f.innerHTML = ''; };
    document.getElementById('ncSaveBtn').onclick = async () => {
      try {
        await teacherPost('/api/classes', {
          action: 'createClass',
          name: document.getElementById('ncName').value,
          subject: document.getElementById('ncSubj').value,
          grade: document.getElementById('ncGrade').value,
          showLeaderboard: document.getElementById('ncLb').checked,
        });
        viewTeacher();
      } catch (e) {
        document.getElementById('ncMsg').innerHTML = `<div class="feedback bad">${esc(e.message)}</div>`;
      }
    };
  };

  box.querySelectorAll('[data-copy-code]').forEach((b) => {
    b.onclick = async () => {
      const url = `${location.origin}/#/c/${b.dataset.copyCode}`;
      try { await navigator.clipboard.writeText(url); b.textContent = '✓ Link Copied!'; }
      catch { prompt('Share this private class link:', url); }
      setTimeout(() => { b.textContent = '🔗 Copy Invite Link'; }, 1600);
    };
  });

  box.querySelectorAll('[data-rotate-code]').forEach((b) => {
    b.onclick = async () => {
      if (!confirm('Generate a new Class Code? Students will need the new code or invite link to log in next time.')) return;
      await teacherPost('/api/classes', { action: 'rotateCode', classId: b.dataset.rotateCode });
      viewTeacher();
    };
  });

  box.querySelectorAll('[data-open-class]').forEach((b) => {
    b.onclick = () => openClassDetail(b.dataset.openClass, tests);
  });

  if (selectedClassFilter) {
    openClassDetail(selectedClassFilter, tests);
  }
}

async function openClassDetail(classId, allTests) {
  const panel = document.getElementById('classDetailPanel');
  panel.innerHTML = renderInlineSkeletonCard('Loading class roster & assigned tests…', 4);
  let detail;
  try {
    detail = await teacherApi(`/api/classes?action=detail&classId=${encodeURIComponent(classId)}`);
  } catch (e) {
    panel.innerHTML = `<div class="card feedback bad">${esc(e.message)}</div>`;
    return;
  }

  const cls = detail.class;
  const students = detail.students || [];
  const assignments = detail.assignments || [];
  const lb = detail.leaderboard || [];
  const unassignedTests = allTests.filter((t) => !assignments.some((a) => a.testId === t.id));

  panel.innerHTML = `
    <div class="card" style="border:2px solid var(--brand);margin-top:16px">
      <div class="between" style="flex-wrap:wrap;gap:8px">
        <div>
          <span class="code-pill">${esc(cls.class_code)}</span>
          <h2 style="margin:6px 0 2px">${esc(cls.name)}</h2>
          <p class="muted small" style="margin:0">Invite link: <code>${esc(location.origin)}/#/c/${esc(cls.class_code)}</code></p>
        </div>
        <div class="row">
          <label class="toggle-row" style="margin:0">
            <input type="checkbox" id="clsLbToggle" ${cls.show_leaderboard ? 'checked' : ''}>
            <span class="small">Class Leaderboard</span>
          </label>
          <button class="btn sm danger-soft" id="delClassBtn">Delete Class</button>
        </div>
      </div>

      <hr style="border:none;border-top:1px solid var(--line);margin:16px 0">

      <div class="between" style="flex-wrap:wrap;gap:8px;margin-bottom:8px">
        <h3 style="margin:0">Students (${students.length})</h3>
        <div class="row">
          <button class="btn sm secondary" id="bulkAddStuBtn">📋 Bulk Add</button>
          <button class="btn sm" id="addStuBtn">+ Add Student</button>
        </div>
      </div>
      <p class="muted small" style="margin-top:0">Students stay hidden publicly — they log in using Class Code <b>${esc(cls.class_code)}</b>, their Name or Roll No, and their Password.</p>
      <div id="stuFormArea"></div>

      ${students.length ? `
        <div style="overflow-x:auto">
          <table class="data">
            <thead><tr><th>Name</th><th>Roll No</th><th>Status</th><th>Actions</th></tr></thead>
            <tbody>
              ${students.map((s) => `
                <tr>
                  <td><b>${esc(s.name)}</b></td>
                  <td>${s.rollNo ? `<code>${esc(s.rollNo)}</code>` : '<span class="muted">—</span>'}</td>
                  <td><span class="chip ${s.active ? 'ok' : 'neutral'}">${s.active ? 'Active' : 'Disabled'}</span></td>
                  <td>
                    <div class="row">
                      <button class="btn sm ghost" data-reset-stu="${esc(s.membershipId)}:${esc(s.name)}">🔑 Reset Password</button>
                      <button class="btn sm danger-soft" data-rm-stu="${esc(s.membershipId)}:${esc(s.name)}">Remove</button>
                    </div>
                  </td>
                </tr>`).join('')}
            </tbody>
          </table>
        </div>` : '<p class="muted small">No students in this class yet.</p>'}

      <hr style="border:none;border-top:1px solid var(--line);margin:18px 0">

      <div class="between" style="flex-wrap:wrap;gap:8px;margin-bottom:10px">
        <h3 style="margin:0">Assigned Tests &amp; Image Retention (${assignments.length})</h3>
        ${unassignedTests.length ? `
          <div class="row">
            <select id="assignTestSel" style="width:auto;margin:0;padding:6px 10px">
              ${unassignedTests.map((t) => `<option value="${esc(t.id)}">${esc(t.title)}</option>`).join('')}
            </select>
            <button class="btn sm" id="assignTestBtn">+ Assign Test</button>
          </div>` : ''}
      </div>

      ${assignments.length ? `
        <div style="overflow-x:auto">
          <table class="data">
            <thead><tr><th>Test</th><th>Marking &amp; Images</th><th>Actions</th></tr></thead>
            <tbody>
              ${assignments.map((a) => `
                <tr>
                  <td><b>${esc(a.title)}</b><div class="muted small">${esc(a.subject)}${a.grade ? ' · ' + esc(a.grade) : ''}</div></td>
                  <td>
                    ${a.markingStatus === 'graded_complete'
                      ? '<span class="chip ok">✓ Graded Complete (Images deleted)</span>'
                      : a.markingStatus === 'grading_in_progress'
                        ? '<span class="chip warn">Marking in progress</span>'
                        : '<span class="chip neutral">Open</span>'}
                  </td>
                  <td>
                    <div class="row">
                      ${a.markingStatus !== 'graded_complete'
                        ? `<button class="btn sm ok" data-finalize-assign="${esc(a.id)}">✓ Mark Graded Complete (Delete Photos)</button>`
                        : `<button class="btn sm ghost" data-reopen-assign="${esc(a.id)}">Reopen Marking</button>`}
                      <button class="btn sm danger-soft" data-unassign="${esc(a.testId)}">Unassign</button>
                    </div>
                  </td>
                </tr>`).join('')}
            </tbody>
          </table>
        </div>` : '<p class="muted small">No tests assigned to this class yet.</p>'}

      ${lb.length ? `
        <h3 style="margin:18px 0 8px">Class Leaderboard (Top ${Math.min(10, lb.length)})</h3>
        <table class="data">
          <thead><tr><th>Rank</th><th>Student</th><th>Score</th><th>XP</th></tr></thead>
          <tbody>
            ${lb.slice(0, 10).map((r) => `
              <tr>
                <td><b>#${r.rank}</b></td>
                <td><b>${esc(r.student)}</b> ${r.rollNo ? `<span class="muted small">(${esc(r.rollNo)})</span>` : ''}</td>
                <td><b>${r.percent}%</b> <span class="muted small">(${r.score}/${r.totalMarks})</span></td>
                <td><span class="xp-pill">⭐ ${r.xp}</span></td>
              </tr>`).join('')}
          </tbody>
        </table>` : ''}
    </div>`;

  panel.scrollIntoView({ behavior: 'smooth', block: 'nearest' });

  document.getElementById('clsLbToggle').onchange = async (e) => {
    await teacherPost('/api/classes', { action: 'updateClass', classId, showLeaderboard: e.target.checked });
  };
  document.getElementById('delClassBtn').onclick = async () => {
    if (!confirm(`Delete class "${cls.name}" and all its attempts?`)) return;
    await teacherPost('/api/classes', { action: 'deleteClass', classId });
    selectedClassFilter = '';
    viewTeacher();
  };

  document.getElementById('addStuBtn').onclick = () => {
    const area = document.getElementById('stuFormArea');
    area.innerHTML = `
      <div class="card surface-low" style="margin-bottom:12px">
        <h4 style="margin:0 0 8px">Add Student to ${esc(cls.name)}</h4>
        <div class="grid-3" style="margin:0">
          <div><label class="field-label">Student Name *</label><input type="text" id="stName" placeholder="e.g. Ayesha Khan"></div>
          <div><label class="field-label">Roll No (optional)</label><input type="text" id="stRoll" placeholder="e.g. 104"></div>
          <div><label class="field-label">Password * (min 3 chars)</label><input type="text" id="stPw" placeholder="e.g. star42"></div>
        </div>
        <div id="stMsg"></div>
        <div class="row">
          <button class="btn sm" id="stSaveBtn">Add Student ✓</button>
          <button class="btn sm ghost" id="stCancelBtn">Cancel</button>
        </div>
      </div>`;
    document.getElementById('stCancelBtn').onclick = () => { area.innerHTML = ''; };
    document.getElementById('stSaveBtn').onclick = async () => {
      try {
        await teacherPost('/api/classes', {
          action: 'addStudent',
          classId,
          name: document.getElementById('stName').value,
          rollNo: document.getElementById('stRoll').value,
          password: document.getElementById('stPw').value,
        });
        openClassDetail(classId, allTests);
      } catch (e) {
        document.getElementById('stMsg').innerHTML = `<div class="feedback bad">${esc(e.message)}</div>`;
      }
    };
  };

  document.getElementById('bulkAddStuBtn').onclick = () => {
    const area = document.getElementById('stuFormArea');
    area.innerHTML = `
      <div class="card surface-low" style="margin-bottom:12px">
        <h4 style="margin:0 0 6px">Bulk Add Students</h4>
        <p class="muted small" style="margin-top:0">One student per line: <code>Name, Roll No (optional), Password</code></p>
        <textarea id="bulkStuTxt" style="min-height:110px" placeholder="Ayesha Khan, 101, pass123&#10;Bilal Ahmed, 102, pass456&#10;Zara Tariq, , sun789"></textarea>
        <div id="stMsg"></div>
        <div class="row">
          <button class="btn sm" id="bulkSaveBtn">Import Students ✓</button>
          <button class="btn sm ghost" id="stCancelBtn">Cancel</button>
        </div>
      </div>`;
    document.getElementById('stCancelBtn').onclick = () => { area.innerHTML = ''; };
    document.getElementById('bulkSaveBtn').onclick = async () => {
      const lines = document.getElementById('bulkStuTxt').value.split('\n').map((l) => l.trim()).filter(Boolean);
      const list = lines.map((ln) => {
        const parts = ln.split(',').map((p) => p.trim());
        return parts.length >= 3
          ? { name: parts[0], rollNo: parts[1], password: parts[2] }
          : { name: parts[0], rollNo: '', password: parts[1] || '' };
      });
      const res = await teacherPost('/api/classes', { action: 'bulkAddStudents', classId, students: list });
      if (res.errors?.length) {
        document.getElementById('stMsg').innerHTML = `<div class="feedback warn">Added ${res.created.length}. Errors:<br>${res.errors.map(esc).join('<br>')}</div>`;
      } else {
        openClassDetail(classId, allTests);
      }
    };
  };

  panel.querySelectorAll('[data-reset-stu]').forEach((b) => {
    b.onclick = async () => {
      const [membershipId, name] = b.dataset.resetStu.split(':');
      const pw = prompt(`Enter new password (min 3 chars) for ${name}:`);
      if (!pw) return;
      try {
        await teacherPost('/api/classes', { action: 'updateStudent', membershipId, newPassword: pw });
        alert(`Password updated for ${name}.`);
      } catch (e) { alert(e.message); }
    };
  });

  panel.querySelectorAll('[data-rm-stu]').forEach((b) => {
    b.onclick = async () => {
      const [membershipId, name] = b.dataset.rmStu.split(':');
      if (!confirm(`Remove ${name} from ${cls.name}?`)) return;
      await teacherPost('/api/classes', { action: 'removeStudent', membershipId });
      openClassDetail(classId, allTests);
    };
  });

  document.getElementById('assignTestBtn')?.addEventListener('click', async () => {
    const testId = document.getElementById('assignTestSel').value;
    await teacherPost('/api/tests', { action: 'assign', testId, classId });
    openClassDetail(classId, allTests);
  });

  panel.querySelectorAll('[data-unassign]').forEach((b) => {
    b.onclick = async () => {
      if (!confirm('Remove this test from the class?')) return;
      await teacherPost('/api/tests', { action: 'assign', testId: b.dataset.unassign, classId, remove: true });
      openClassDetail(classId, allTests);
    };
  });

  panel.querySelectorAll('[data-finalize-assign]').forEach((b) => {
    b.onclick = async () => {
      if (!confirm('Mark this test as Graded Complete? All student uploaded work images for this test will be permanently deleted right now and replaced with "Deleted after grading".')) return;
      b.disabled = true;
      try {
        const res = await teacherPost('/api/tests', { action: 'finalizeGrading', assignmentId: b.dataset.finalizeAssign });
        alert(`Marked graded complete. Deleted ${res.deletedCount} attached image(s).`);
        openClassDetail(classId, allTests);
      } catch (e) { b.disabled = false; alert(e.message); }
    };
  });

  panel.querySelectorAll('[data-reopen-assign]').forEach((b) => {
    b.onclick = async () => {
      await teacherPost('/api/tests', { action: 'reopenGrading', assignmentId: b.dataset.reopenAssign });
      openClassDetail(classId, allTests);
    };
  });
}

// ---------- Tab 2: Student Progress & Teacher Marking ----------
function renderAttemptsTab(classes, attempts) {
  const box = document.getElementById('tabContent');
  box.innerHTML = `
    <div class="card">
      <div class="row row-grow">
        <select id="filterClass" style="margin-bottom:0">
          <option value="">All classes</option>
          ${classes.map((c) => `<option value="${esc(c.id)}" ${selectedClassFilter === c.id ? 'selected' : ''}>${esc(c.name)}</option>`).join('')}
        </select>
        <select id="filterStatus" style="margin-bottom:0">
          <option value="">All statuses</option>
          <option value="in_progress">In Progress</option>
          <option value="completed">Completed</option>
          <option value="pending_review">Needs Marking</option>
        </select>
        <input type="text" id="filterStudent" placeholder="Search student name or roll no…" style="margin-bottom:0">
      </div>
      <div style="overflow-x:auto;margin-top:14px">
        <table class="data">
          <thead>
            <tr>
              <th>Student</th>
              <th>Class &amp; Test</th>
              <th>Status</th>
              <th>Marks</th>
              <th>Last Activity</th>
              <th>Tab / Close</th>
            </tr>
          </thead>
          <tbody id="attemptRows"></tbody>
        </table>
      </div>
    </div>
    <div id="attemptDetail"></div>`;

  const renderRows = () => {
    const fc = document.getElementById('filterClass').value;
    const fst = document.getElementById('filterStatus').value;
    const fs = document.getElementById('filterStudent').value.toLowerCase();
    const rows = attempts.filter((a) =>
      (!fc || a.classId === fc) &&
      (!fst || (fst === 'pending_review' ? (a.pendingReviewCount || 0) > 0 : a.status === fst)) &&
      (!fs || `${a.student} ${a.rollNo}`.toLowerCase().includes(fs))
    );

    document.getElementById('attemptRows').innerHTML = rows.length ? rows.map((a) => {
      const isLive = a.status === 'in_progress';
      const pend = a.pendingReviewCount || 0;
      const sel = selectedAttemptId === a.id ? 'selected' : '';
      return `
        <tr class="clickable ${sel}" data-att-id="${esc(a.id)}">
          <td>
            <b>${esc(a.student)}</b> ${a.rollNo ? `<span class="muted small">(${esc(a.rollNo)})</span>` : ''}
            <div class="muted small">Attempt #${a.attemptNumber || 1}</div>
          </td>
          <td><b>${esc(a.examTitle)}</b><div class="muted small">${esc(a.className)}</div></td>
          <td>
            ${isLive ? '<span class="chip warn"><span class="live-dot"></span> Solving</span>' : '<span class="chip ok">Submitted</span>'}
            ${pend > 0 ? `<div style="margin-top:4px"><span class="chip warn">⏳ ${pend} to mark</span></div>` : ''}
          </td>
          <td>
            <b>${a.score}/${a.totalMarks || a.totalQuestions}</b> (${a.percent}%)
            <div class="muted small">${a.answered}/${a.totalQuestions} answered</div>
          </td>
          <td class="small">
            ${esc(fmtDateTime(a.lastHeartbeatAt || a.lastActivityAt || a.startedAt))}
            <div class="muted small">Started ${esc(fmtDateTime(a.startedAt))}</div>
          </td>
          <td>
            <span class="chip ${a.tabSwitchCount > 0 ? 'warn' : 'neutral'}">Tab: ${a.tabSwitchCount}</span>
            <span class="chip ${a.siteCloseCount > 0 ? 'bad' : 'neutral'}">Close: ${a.siteCloseCount}</span>
          </td>
        </tr>`;
    }).join('') : '<tr><td colspan="6" class="muted" style="text-align:center;padding:20px">No student attempts match your filter.</td></tr>';

    box.querySelectorAll('tr.clickable').forEach((tr) => {
      tr.onclick = () => {
        selectedAttemptId = tr.dataset.attId;
        renderRows();
        showAttemptDetail(selectedAttemptId);
      };
    });
  };

  document.getElementById('filterClass').onchange = renderRows;
  document.getElementById('filterStatus').onchange = renderRows;
  document.getElementById('filterStudent').oninput = renderRows;
  renderRows();
  if (selectedAttemptId && attempts.some((a) => a.id === selectedAttemptId)) {
    showAttemptDetail(selectedAttemptId);
  }
}

async function showAttemptDetail(attemptId) {
  const box = document.getElementById('attemptDetail');
  box.innerHTML = renderInlineSkeletonCard('Loading attempt details, uploaded work & activity timeline…', 4);
  let a, rubrics = {};
  try {
    const res = await teacherApi(`/api/attempts?action=detail&attemptId=${encodeURIComponent(attemptId)}`);
    a = res.attempt;
    rubrics = res.rubrics || {};
  } catch (e) {
    box.innerHTML = `<div class="card feedback bad">${esc(e.message)}</div>`;
    return;
  }

  const answers = a.answers || [];
  const pendingList = answers.filter((x) => x.needsReview);
  const wrong = answers.filter((x) => !x.needsReview && !x.correct);
  const correctList = answers.filter((x) => !x.needsReview && x.correct);
  const logs = a.activityLogs || [];
  const rewards = a.rewards || { xp: 0, badges: [] };

  let reviewFilter = pendingList.length ? 'pending' : 'all';
  const editableOverride = new Set();

  box.innerHTML = `
    <div class="card" style="margin-top:14px">
      <div class="between" style="flex-wrap:wrap;gap:8px">
        <div>
          <div class="chips" style="margin:0">
            <span class="chip ${a.status === 'in_progress' ? 'warn' : 'ok'}">${a.status === 'in_progress' ? 'In Progress' : 'Completed'}</span>
            ${a.markingStatus === 'graded_complete' ? '<span class="chip ok">✓ Test Graded Complete (Images deleted)</span>' : ''}
            ${a.pendingReviewCount > 0 ? `<span class="chip warn">⏳ ${a.pendingReviewCount} to mark</span>` : ''}
            <span class="xp-pill">⭐ ${rewards.xp || 0} XP</span>
          </div>
          <h2 style="margin:6px 0 2px">${esc(a.student)}${a.rollNo ? ` (${esc(a.rollNo)})` : ''} — ${esc(a.examTitle)}</h2>
          <p class="muted small" style="margin:0">${esc(a.className)} · Attempt #${a.attemptNumber}</p>
        </div>
        <div class="row">
          ${a.markingStatus !== 'graded_complete' ? `<button class="btn sm ok" id="finalizeFromAttemptBtn">✓ Mark Test Graded Complete</button>` : ''}
          <button class="btn sm ghost" id="toggleLbBtn">${a.excludeFromLeaderboard ? 'Show on Leaderboard' : 'Hide from Leaderboard'}</button>
          <button class="btn sm danger-soft" id="delAttemptBtn">Delete Attempt</button>
        </div>
      </div>

      <div class="kpi-grid" style="margin-top:12px">
        <div class="kpi-card"><div class="kpi-val">${a.score}/${a.totalMarks}</div><div class="kpi-lbl">Marks (${a.percent}%) · ${a.answered}/${a.totalQuestions} answered</div></div>
        <div class="kpi-card"><div class="kpi-val" style="font-size:17px">${esc(fmtDateTime(a.startedAt))}</div><div class="kpi-lbl">Started Solving</div></div>
        <div class="kpi-card"><div class="kpi-val" style="font-size:17px">${esc(fmtDateTime(a.lastHeartbeatAt || a.lastActivityAt))}</div><div class="kpi-lbl">Last Active Heartbeat</div></div>
        <div class="kpi-card"><div class="kpi-val">${fmtDuration(a.durationSeconds)}</div><div class="kpi-lbl">Active Time</div></div>
      </div>

      <div class="card" style="background:var(--warn-bg);color:var(--warn-text);border-color:var(--warn-border);margin:0">
        <div class="between" style="flex-wrap:wrap;gap:6px">
          <h3 style="margin:0">Browser Activity Timeline (Tabs: ${a.tabSwitchCount} · Closes: ${a.siteCloseCount})</h3>
          <span class="muted small">Monitors tab/window focus &amp; exits while open + 25s heartbeats</span>
        </div>
        ${logs.length ? `<ul class="small" style="margin:8px 0 0;padding-left:18px">
          ${logs.map((l) => `<li>
            <b>${esc(fmtDateTime(l.serverTs || l.clientTs))}</b> — <code>${esc(l.type)}</code>
            ${l.sectionTitle ? `(${esc(l.sectionTitle)})` : ''}
            ${l.awaySeconds != null ? ` · <b>away ${l.awaySeconds}s</b>` : ''}
            ${l.syncedFromOffline ? ' <span class="chip warn">offline synced</span>' : ''}
          </li>`).join('')}
        </ul>` : '<p class="muted small" style="margin:8px 0 0">No tab switches or exits recorded.</p>'}
      </div>

      <div class="between" style="margin:18px 0 8px;flex-wrap:wrap;gap:8px">
        <h3 style="margin:0">Questions, Attached Photos &amp; Marking (${answers.length})</h3>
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

  const renderAnswers = () => {
    const listBox = document.getElementById('adminReviewList');
    const saveBtn = document.getElementById('saveAllGradesBtn');
    const filtered = answers.filter((x) => {
      if (reviewFilter === 'pending') return x.needsReview;
      if (reviewFilter === 'wrong') return !x.needsReview && !x.correct;
      if (reviewFilter === 'correct') return !x.needsReview && x.correct;
      return true;
    });

    const hasEditable = filtered.some((x) => {
      const k = `${x.topicIndex}:${x.questionIndex}`;
      return x.needsReview || x.type === 'writing' || x.awardedMarks != null || editableOverride.has(k);
    });
    saveBtn.style.display = hasEditable || [...draftGrades.values()].some((g) => g.awardedMarks !== null && g.awardedMarks !== '') ? 'inline-flex' : 'none';

    if (!filtered.length) {
      listBox.innerHTML = '<p class="muted small">No questions match this filter.</p>';
      return;
    }

    listBox.innerHTML = filtered.map((x) => {
      const k = `${x.topicIndex}:${x.questionIndex}`;
      const maxM = x.maxMarks || 1;
      const g = draftGrades.get(k) || { awardedMarks: null, teacherComment: '' };
      const rubricInfo = rubrics[k] || {};
      const showMarkControls = x.needsReview || x.type === 'writing' || x.awardedMarks != null || editableOverride.has(k);
      const cls = x.needsReview ? 'pending' : (x.correct ? 'ok' : 'bad');

      let ansHtml = '';
      if (x.type === 'writing') {
        const txt = (x.text || '').trim();
        ansHtml = `<div style="margin:8px 0;padding:10px 12px;border:1px solid var(--line-soft);border-radius:8px;background:var(--surface-low);white-space:pre-wrap">${txt ? esc(txt) : '<span class="muted">Blank response</span>'}</div>`;
      } else if (x.type === 'blanks') {
        const blanks = Array.isArray(x.blanks) ? x.blanks : [];
        const resArr = Array.isArray(x.blankResults) ? x.blankResults : [];
        const accArr = Array.isArray(x.acceptedBlanks) ? x.acceptedBlanks : [];
        ansHtml = `<div class="chips" style="margin:6px 0 0">${blanks.map((v, bi) => `<span class="chip ${resArr[bi] ? 'ok' : 'bad'}">Blank ${bi + 1}: ${esc(v || '—')}${resArr[bi] ? ' ✓' : ` (expected: ${(accArr[bi] || []).join(' / ')})`}</span>`).join('')}</div>`;
      } else if (x.type === 'short') {
        ansHtml = `<div class="small" style="margin-top:4px"><span style="color:${x.correct ? 'var(--ok)' : 'var(--bad)'}">Gave: ${esc(x.text || '—')}</span> · <span style="color:var(--ok)">Expected: ${esc((x.acceptedAnswers || []).join(' / ') || '—')}</span></div>`;
      } else {
        ansHtml = `<div class="small" style="margin-top:4px"><span style="color:${x.correct ? 'var(--ok)' : 'var(--bad)'}">Gave: ${esc(x.options?.[x.choice] ?? '—')}</span> · <span style="color:var(--ok)">Correct: ${esc(x.options?.[x.correctIndex] ?? '—')}</span></div>`;
      }

      return `
        <div class="review-card ${cls}">
          <div class="between" style="gap:8px;flex-wrap:wrap">
            <div class="chips" style="margin:0">
              <span class="chip neutral">${esc(x.topicTitle)}</span>
              <span class="chip neutral">${esc((x.type || 'mcq').toUpperCase())}</span>
              ${x.needsReview
                ? `<span class="chip warn">⏳ Needs marking (/${maxM})</span>`
                : x.awardedMarks != null
                  ? `<span class="chip ${x.correct ? 'ok' : 'warn'}">Marked: ${x.awardedMarks}/${maxM}</span>`
                  : x.correct ? `<span class="chip ok">✓ Correct (${maxM}/${maxM})</span>` : `<span class="chip bad">✗ Wrong (0/${maxM})</span>`}
            </div>
            ${!showMarkControls ? `<button class="btn sm ghost" data-override-mark="${k}">✏️ Mark / Comment</button>` : ''}
          </div>
          <p style="margin:8px 0 4px;font-weight:700">${esc(x.prompt)}</p>
          ${ansHtml}
          ${renderAttachmentPlaceholderHtml(x.attachment)}
          ${(rubricInfo.rubric || rubricInfo.sampleAnswer) ? `
            <div class="muted small surface-low" style="margin-top:6px;padding:8px 10px;border-radius:8px">
              ${rubricInfo.rubric ? `<div><b>Rubric:</b> ${esc(rubricInfo.rubric)}</div>` : ''}
              ${rubricInfo.sampleAnswer ? `<div><b>Model Answer:</b> ${esc(rubricInfo.sampleAnswer)}</div>` : ''}
            </div>` : ''}
          ${showMarkControls ? `
            <div class="grid-2" style="margin:10px 0 0;gap:10px">
              <div>
                <label class="field-label">Marks Awarded (0 – ${maxM})</label>
                <input type="number" min="0" max="${maxM}" step="0.5" data-grade-marks="${k}" value="${g.awardedMarks === null || g.awardedMarks === '' ? '' : Number(g.awardedMarks)}" style="margin:0">
              </div>
              <div>
                <label class="field-label">Teacher Feedback</label>
                <input type="text" data-grade-comment="${k}" value="${esc(g.teacherComment || '')}" placeholder="Visible to student" style="margin:0">
              </div>
            </div>` : (x.teacherComment ? `<div class="teacher-note"><b>Teacher note:</b> ${esc(x.teacherComment)}</div>` : '')}
        </div>`;
    }).join('');

    listBox.querySelectorAll('[data-override-mark]').forEach((btn) => {
      btn.onclick = () => { editableOverride.add(btn.dataset.overrideMark); saveBtn.style.display = 'inline-flex'; renderAnswers(); };
    });
    listBox.querySelectorAll('[data-grade-marks]').forEach((inp) => {
      inp.oninput = () => { const e = draftGrades.get(inp.dataset.gradeMarks); if (e) e.awardedMarks = inp.value === '' ? '' : Number(inp.value); };
    });
    listBox.querySelectorAll('[data-grade-comment]').forEach((inp) => {
      inp.oninput = () => { const e = draftGrades.get(inp.dataset.gradeComment); if (e) e.teacherComment = inp.value; };
    });

    hydrateAttachmentSlots(listBox, fetchAuthorizedAttachment);
  };

  renderAnswers();
  box.scrollIntoView({ behavior: 'smooth', block: 'nearest' });

  document.querySelectorAll('#adminReviewTabs .tab-btn').forEach((btn) => {
    btn.onclick = () => {
      reviewFilter = btn.dataset.arf;
      document.querySelectorAll('#adminReviewTabs .tab-btn').forEach((b) => b.classList.toggle('active', b === btn));
      renderAnswers();
    };
  });

  document.getElementById('saveAllGradesBtn').onclick = async () => {
    const grades = [];
    for (const [k, entry] of draftGrades.entries()) {
      const orig = answers.find((x) => `${x.topicIndex}:${x.questionIndex}` === k);
      if (!orig) continue;
      const hasMark = entry.awardedMarks !== '' && entry.awardedMarks !== null && Number.isFinite(Number(entry.awardedMarks));
      const cChanged = (entry.teacherComment || '') !== (orig.teacherComment || '');
      if (!hasMark && !cChanged) continue;
      const obj = { topicIndex: entry.topicIndex, questionIndex: entry.questionIndex, teacherComment: entry.teacherComment };
      if (hasMark) obj.awardedMarks = Number(entry.awardedMarks);
      else if (orig.awardedMarks != null) obj.awardedMarks = orig.awardedMarks;
      else if (!orig.needsReview) obj.awardedMarks = orig.correct ? (orig.maxMarks || 1) : 0;
      if (obj.awardedMarks !== undefined) grades.push(obj);
    }
    const msg = document.getElementById('adminGradeMsg');
    if (!grades.length) { msg.innerHTML = '<div class="feedback warn">Enter marks before saving.</div>'; return; }
    try {
      await teacherPost('/api/attempts', { action: 'gradeAttempt', attemptId, grades });
      await showAttemptDetail(attemptId);
      const after = document.getElementById('adminGradeMsg');
      if (after) after.innerHTML = '<div class="feedback ok">✅ Marks &amp; feedback saved!</div>';
    } catch (e) {
      msg.innerHTML = `<div class="feedback bad">${esc(e.message)}</div>`;
    }
  };

  document.getElementById('finalizeFromAttemptBtn')?.addEventListener('click', async () => {
    if (!confirm('Mark this entire test as Graded Complete? All uploaded student photos for this test will be permanently deleted right now!')) return;
    const res = await teacherPost('/api/tests', { action: 'finalizeGrading', assignmentId: a.assignmentId });
    alert(`Test marked graded complete. ${res.deletedCount} image(s) deleted.`);
    showAttemptDetail(attemptId);
  });

  document.getElementById('toggleLbBtn').onclick = async () => {
    await teacherPost('/api/attempts', { action: 'toggleLeaderboard', attemptId, exclude: !a.excludeFromLeaderboard });
    showAttemptDetail(attemptId);
  };
  document.getElementById('delAttemptBtn').onclick = async () => {
    if (!confirm(`Delete ${a.student}'s attempt?`)) return;
    await teacherPost('/api/attempts', { action: 'deleteAttempt', attemptId });
    selectedAttemptId = null;
    viewTeacher();
  };
}

// ---------- Tab 3: Tests & Visual Builder ----------
function renderTestsTab(classes, tests, attachMode) {
  const box = document.getElementById('tabContent');
  box.innerHTML = `
    <div class="between" style="margin-bottom:10px">
      <div>
        <h2 style="margin:0">Your Private Tests</h2>
        <p class="muted small" style="margin:2px 0 0">Attach mode: ${attachMode === 'r2' ? '☁️ Cloudflare R2 Active' : attachMode === 'local' ? '💻 Localhost File Uploads' : '⏳ Pending R2 Keys on Production (toggleable per question)'}</p>
      </div>
      <button class="btn" id="newTestBtn">+ Create New Test</button>
    </div>
    <div id="testsMsg"></div>
    <div class="grid-2">
      ${tests.map((t) => `
        <div class="card" style="display:flex;flex-direction:column;justify-content:space-between">
          <div>
            <div class="between">
              <div class="chips" style="margin:0">
                ${t.subject ? `<span class="chip">${esc(t.subject)}</span>` : ''}
                ${t.grade ? `<span class="chip neutral">${esc(t.grade)}</span>` : ''}
                <span class="chip ${t.settings?.feedback === 'instant' ? 'mode-practice' : 'warn'}">${t.settings?.feedback === 'instant' ? 'Practice' : 'Exam'}</span>
              </div>
              <span class="muted small">${t.totalMarks} marks</span>
            </div>
            <h3 style="margin:10px 0 4px">${esc(t.title)}</h3>
            <p class="muted small" style="margin:0 0 8px">${t.questionCount} questions · ${t.topicCount} sections</p>
            <div class="chips" style="margin:0 0 10px">
              ${t.assignments.length ? t.assignments.map((a) => `<span class="chip neutral">📌 ${esc(a.className)}</span>`).join('') : '<span class="muted small">Not assigned to a class yet</span>'}
            </div>
          </div>
          <div class="row">
            <button class="btn sm" style="flex:1" data-edit-test="${esc(t.id)}">✎ Edit Test</button>
            <button class="btn sm ghost" data-dup-test="${esc(t.id)}">❐ Duplicate</button>
            <button class="btn sm danger-soft" data-del-test="${esc(t.id)}">🗑</button>
          </div>
        </div>`).join('')}
    </div>
    <div id="testEditor"></div>`;

  box.querySelectorAll('[data-edit-test]').forEach((b) => {
    b.onclick = async () => {
      const ed = document.getElementById('testEditor');
      ed.innerHTML = renderInlineSkeletonCard('Loading test sections, questions & timer settings…', 3);
      ed.scrollIntoView({ behavior: 'smooth' });
      const { test } = await teacherApi(`/api/tests?action=detail&testId=${encodeURIComponent(b.dataset.editTest)}`);
      openTestBuilder(test, classes, false, attachMode);
    };
  });
  box.querySelectorAll('[data-dup-test]').forEach((b) => {
    b.onclick = async () => {
      const ed = document.getElementById('testEditor');
      ed.innerHTML = renderInlineSkeletonCard('Duplicating test structure & questions…', 3);
      ed.scrollIntoView({ behavior: 'smooth' });
      const { test } = await teacherApi(`/api/tests?action=detail&testId=${encodeURIComponent(b.dataset.dupTest)}`);
      const copy = structuredClone(test);
      delete copy.id;
      copy.title = copy.title + ' (Copy)';
      openTestBuilder(copy, classes, true, attachMode);
    };
  });
  box.querySelectorAll('[data-del-test]').forEach((b) => {
    let armed = false;
    let armTimer = null;
    b.onclick = async () => {
      if (!armed) {
        armed = true;
        b.textContent = 'Confirm Delete';
        b.classList.remove('danger-soft');
        b.classList.add('danger');
        armTimer = setTimeout(() => {
          armed = false;
          b.textContent = '🗑';
          b.classList.remove('danger');
          b.classList.add('danger-soft');
        }, 4000);
        return;
      }
      clearTimeout(armTimer);
      b.disabled = true;
      b.textContent = 'Deleting…';
      const msgBox = document.getElementById('testsMsg');
      if (msgBox) msgBox.innerHTML = '';
      try {
        await teacherPost('/api/tests', { action: 'deleteTest', testId: b.dataset.delTest });
        viewTeacher();
      } catch (e) {
        b.disabled = false;
        b.textContent = '🗑';
        b.classList.remove('danger');
        b.classList.add('danger-soft');
        armed = false;
        if (msgBox) msgBox.innerHTML = `<div class="feedback bad">Could not delete test: ${esc(e.message)}</div>`;
      }
    };
  });

  document.getElementById('newTestBtn').onclick = () => {
    openTestBuilder({
      title: '', subject: '', grade: '', description: '',
      settings: { feedback: 'instant', tabSwitchLimit: 3, autoSubmitOnSwitch: false, requireLessons: true, conceptFlow: 'all-first', allowConceptPeek: true, questionsPerBatch: 5, batchTimerSeconds: 0, batchAlarmMode: 'auto', showLeaderboard: true },
      topics: [{ id: 'section-1', title: 'Section 1', lang: 'en', lesson: '', quickCheck: [], questions: [{ type: 'mcq', prompt: '', options: ['', '', '', ''], correctIndex: 0, maxMarks: 1, allowAttachment: false, explanation: '' }] }],
    }, classes, true, attachMode);
  };
}

function openTestBuilder(initialTest, classes, isNew, attachMode) {
  const editor = document.getElementById('testEditor');
  let draft = structuredClone(initialTest);
  if (!draft.settings) draft.settings = {};
  if (!Array.isArray(draft.topics) || !draft.topics.length) {
    draft.topics = [{ id: 'section-1', title: 'Section 1', lang: 'en', lesson: '', quickCheck: [], questions: [{ type: 'mcq', prompt: '', options: ['', '', '', ''], correctIndex: 0, maxMarks: 1, allowAttachment: false, explanation: '' }] }];
  }
  const assignSet = new Set(selectedClassFilter ? [selectedClassFilter] : []);
  const letters = ['A', 'B', 'C', 'D', 'E', 'F'];

  const renderQ = (ti, qi, q, isQuick, totalLen) => {
    const kind = isQuick ? 'qc' : 'q';
    const qType = ['short', 'blanks', 'writing'].includes(q.type) ? q.type : 'mcq';
    const accText = Array.isArray(q.acceptedAnswers) ? q.acceptedAnswers.join(', ') : '';
    const blanksText = Array.isArray(q.blanks) ? q.blanks.map((g) => (Array.isArray(g) ? g.join(', ') : String(g || ''))).join('\n') : '';
    const maxM = Math.max(1, Number(q.maxMarks || (qType === 'writing' ? 5 : 1)));

    return `
      <div class="builder-q">
        <div class="between" style="margin-bottom:8px;flex-wrap:wrap;gap:6px">
          <div class="row">
            <span class="q-badge">${isQuick ? `Quick Check ${qi + 1}` : `Q${qi + 1}`}</span>
            <select data-qt="${ti}:${kind}:${qi}" style="width:auto;margin:0;padding:4px 8px;font-size:12.5px">
              <option value="mcq" ${qType === 'mcq' ? 'selected' : ''}>MCQ</option>
              <option value="blanks" ${qType === 'blanks' ? 'selected' : ''}>Fill in Blanks (___)</option>
              <option value="short" ${qType === 'short' ? 'selected' : ''}>Short Answer (exact)</option>
              ${!isQuick ? `<option value="writing" ${qType === 'writing' ? 'selected' : ''}>Short Q/A or Creative Writing (Teacher Marked)</option>` : ''}
            </select>
            ${!isQuick ? `<label class="small muted">Marks <input type="number" min="1" max="50" data-qm="${ti}:${kind}:${qi}" value="${maxM}" style="width:58px;margin:0;padding:3px 6px"></label>` : ''}
          </div>
          <div class="row">
            ${!isQuick ? `<button type="button" class="btn sm ghost" data-q-bank="${ti}:${qi}">📚 Save to Bank</button>` : ''}
            <button type="button" class="btn sm danger-soft" data-q-del="${ti}:${kind}:${qi}">Delete</button>
          </div>
        </div>
        <input type="text" data-qp="${ti}:${kind}:${qi}" value="${esc(q.prompt || '')}" placeholder="${qType === 'blanks' ? 'Use ___ for each blank...' : 'Enter question prompt...'}">
        ${!isQuick ? `
          <label class="toggle-row" style="margin:2px 0 8px">
            <input type="checkbox" data-q-att="${ti}:${qi}" ${q.allowAttachment ? 'checked' : ''}>
            <span class="small"><b>📷 Allow student image attachment</b> (handwritten work / diagrams${attachMode === 'disabled_prod' ? ' — active once R2 configured' : ''})</span>
          </label>` : ''}
        ${qType === 'blanks' ? `
          <label class="field-label">Accepted answers per <code>___</code> (1 line per blank, comma-separated)</label>
          <textarea style="min-height:66px" data-qb="${ti}:${kind}:${qi}">${esc(blanksText)}</textarea>
        ` : qType === 'writing' ? `
          <div class="grid-2" style="margin:0 0 6px">
            <input type="number" min="0" data-qmw="${ti}:${kind}:${qi}" value="${Number(q.minWords || 0)}" placeholder="Min words (0=none)" style="margin:0">
            <input type="text" data-qrub="${ti}:${kind}:${qi}" value="${esc(q.rubric || '')}" placeholder="Marking guide / rubric" style="margin:0">
          </div>
          <input type="text" data-qsamp="${ti}:${kind}:${qi}" value="${esc(q.sampleAnswer || '')}" placeholder="Model answer (teacher reference)">
        ` : qType === 'short' ? `
          <input type="text" data-qacc="${ti}:${kind}:${qi}" value="${esc(accText)}" placeholder="Accepted answers (comma-separated)">
        ` : `
          ${(q.options || []).map((opt, oi) => `
            <div class="opt-row">
              <span class="opt-letter">${letters[oi] || oi + 1}</span>
              <input type="text" data-qo="${ti}:${kind}:${qi}:${oi}" value="${esc(opt || '')}" placeholder="Option ${letters[oi] || oi + 1}">
              <button type="button" class="correct-pill ${q.correctIndex === oi ? 'is-correct' : ''}" data-qok="${ti}:${kind}:${qi}:${oi}">${q.correctIndex === oi ? '✓ Correct' : 'Mark'}</button>
            </div>`).join('')}
        `}
        <input type="text" data-qexp="${ti}:${kind}:${qi}" value="${esc(q.explanation || '')}" placeholder="Explanation (optional)" style="margin-top:6px;margin-bottom:0">
      </div>`;
  };

  const draw = () => {
    editor.innerHTML = `
      <div class="card" style="border:2px solid var(--brand);margin-top:16px">
        <div class="between"><h2 style="margin:0">${isNew ? 'Create Test' : 'Edit Test'}</h2><button class="btn sm ghost" id="closeTestBuild">Cancel</button></div>
        <div class="grid-3">
          <div><label class="field-label">Title *</label><input type="text" id="tbTitle" value="${esc(draft.title)}"></div>
          <div><label class="field-label">Subject</label><input type="text" id="tbSubj" value="${esc(draft.subject || '')}"></div>
          <div><label class="field-label">Grade</label><input type="text" id="tbGrade" value="${esc(draft.grade || '')}"></div>
        </div>
        <label class="field-label">Description</label>
        <input type="text" id="tbDesc" value="${esc(draft.description || '')}">

        <div class="card surface-low" style="padding:12px">
          <div class="grid-3" style="margin:0">
            <div><label class="field-label">Feedback</label>
              <select id="tbFb">
                <option value="instant" ${draft.settings.feedback === 'instant' ? 'selected' : ''}>Practice (instant check)</option>
                <option value="end" ${draft.settings.feedback !== 'instant' ? 'selected' : ''}>Exam (answers at end)</option>
              </select>
            </div>
            <div><label class="field-label">Concept Flow</label>
              <select id="tbFlow">
                <option value="all-first" ${draft.settings.conceptFlow === 'all-first' ? 'selected' : ''}>All concepts first</option>
                <option value="per-section" ${draft.settings.conceptFlow !== 'all-first' ? 'selected' : ''}>Per section</option>
              </select>
            </div>
            <div><label class="field-label">Questions shown &amp; checked per step</label><input type="number" min="1" max="20" id="tbBatch" value="${Number(draft.settings.questionsPerBatch || 5)}"></div>
          </div>
          <div class="grid-2" style="margin:0">
            <div>
              <label class="field-label">Optional timer per question set (seconds, 0 = off)</label>
              <input type="number" min="0" max="3600" id="tbBatchTimer" value="${Number(draft.settings.batchTimerSeconds || 0)}" placeholder="e.g. 60, 120, or 0 for untimed">
            </div>
            <div>
              <label class="field-label">Alarm sound warning window</label>
              <select id="tbAlarmMode">
                <option value="auto" ${(draft.settings.batchAlarmMode || 'auto') === 'auto' ? 'selected' : ''}>Auto (last 10s for ≤1m, last 30s for &gt;1m)</option>
                <option value="10" ${String(draft.settings.batchAlarmMode) === '10' ? 'selected' : ''}>Last 10 seconds</option>
                <option value="30" ${String(draft.settings.batchAlarmMode) === '30' ? 'selected' : ''}>Last 30 seconds</option>
              </select>
            </div>
          </div>
          <div class="row" style="margin-top:6px">
            <label class="toggle-row"><input type="checkbox" id="tbReqL" ${draft.settings.requireLessons !== false ? 'checked' : ''}><span class="small">Require lessons</span></label>
            <label class="toggle-row"><input type="checkbox" id="tbPeek" ${draft.settings.allowConceptPeek ? 'checked' : ''}><span class="small">Concept peek in test</span></label>
            <label class="toggle-row"><input type="checkbox" id="tbLb" ${draft.settings.showLeaderboard !== false ? 'checked' : ''}><span class="small">Leaderboard</span></label>
          </div>
        </div>

        ${isNew && classes.length ? `
          <div style="margin:10px 0">
            <label class="field-label">Assign to Classes upon saving:</label>
            <div class="row">
              ${classes.map((c) => `<label class="toggle-row"><input type="checkbox" data-assign-c="${esc(c.id)}" ${assignSet.has(c.id) ? 'checked' : ''}><span class="small">${esc(c.name)}</span></label>`).join('')}
            </div>
          </div>` : ''}

        <div class="between" style="margin:12px 0 8px">
          <h3 style="margin:0">Sections (${draft.topics.length})</h3>
          <button type="button" class="btn sm" id="tbAddSec">+ Add Section</button>
        </div>
        ${draft.topics.map((t, ti) => `
          <div class="builder-sec">
            <div class="builder-sec-head">
              <strong>Section ${ti + 1}: ${esc(t.title)}</strong>
              ${draft.topics.length > 1 ? `<button type="button" class="btn sm danger-soft" data-del-sec="${ti}">Remove</button>` : ''}
            </div>
            <div class="builder-sec-body">
              <div class="grid-2" style="margin-top:0">
                <input type="text" data-st="${ti}" value="${esc(t.title || '')}" placeholder="Section title *">
                <select data-sl="${ti}">
                  <option value="en" ${t.lang !== 'ur' ? 'selected' : ''}>English (LTR)</option>
                  <option value="ur" ${t.lang === 'ur' ? 'selected' : ''}>Urdu (RTL)</option>
                </select>
              </div>
              <label class="field-label">Concept Lesson Notes (HTML or plain text)</label>
              <textarea style="min-height:80px" data-sless="${ti}">${esc(t.lesson || '')}</textarea>
              <div class="between" style="margin:10px 0 6px">
                <b class="small">Quick Check (${(t.quickCheck || []).length})</b>
                <button type="button" class="btn sm ghost" data-add-qc="${ti}">+ Quick Check Q</button>
              </div>
              ${(t.quickCheck || []).map((q, qi) => renderQ(ti, qi, q, true, (t.quickCheck || []).length)).join('')}
              <div class="between" style="margin:12px 0 6px">
                <b class="small">Questions (${(t.questions || []).length})</b>
                <div class="row">
                  <button type="button" class="btn sm ghost" data-pick-bank="${ti}">📚 From Bank</button>
                  <button type="button" class="btn sm" data-add-q="${ti}">+ Add Question</button>
                </div>
              </div>
              ${(t.questions || []).map((q, qi) => renderQ(ti, qi, q, false, (t.questions || []).length)).join('')}
            </div>
          </div>`).join('')}

        <div id="tbMsg"></div>
        <div class="between" style="margin-top:14px">
          <button class="btn ghost" id="tbCancel">Cancel</button>
          <button class="btn ok lg" id="tbSave">Save Test ✓</button>
        </div>
      </div>`;

    document.getElementById('closeTestBuild').onclick = () => { editor.innerHTML = ''; };
    document.getElementById('tbCancel').onclick = () => { editor.innerHTML = ''; };
    document.getElementById('tbTitle').oninput = (e) => { draft.title = e.target.value; };
    document.getElementById('tbSubj').oninput = (e) => { draft.subject = e.target.value; };
    document.getElementById('tbGrade').oninput = (e) => { draft.grade = e.target.value; };
    document.getElementById('tbDesc').oninput = (e) => { draft.description = e.target.value; };
    document.getElementById('tbFb').onchange = (e) => { draft.settings.feedback = e.target.value; };
    document.getElementById('tbFlow').onchange = (e) => { draft.settings.conceptFlow = e.target.value; };
    document.getElementById('tbBatch').oninput = (e) => { draft.settings.questionsPerBatch = Math.max(1, Number(e.target.value) || 5); };
    document.getElementById('tbBatchTimer').oninput = (e) => { draft.settings.batchTimerSeconds = Math.max(0, Number(e.target.value) || 0); };
    document.getElementById('tbAlarmMode').onchange = (e) => { draft.settings.batchAlarmMode = e.target.value; };
    document.getElementById('tbReqL').onchange = (e) => { draft.settings.requireLessons = e.target.checked; };
    document.getElementById('tbPeek').onchange = (e) => { draft.settings.allowConceptPeek = e.target.checked; };
    document.getElementById('tbLb').onchange = (e) => { draft.settings.showLeaderboard = e.target.checked; };

    editor.querySelectorAll('[data-assign-c]').forEach((cb) => {
      cb.onchange = () => { if (cb.checked) assignSet.add(cb.dataset.assignC); else assignSet.delete(cb.dataset.assignC); };
    });
    document.getElementById('tbAddSec').onclick = () => {
      const n = draft.topics.length + 1;
      draft.topics.push({ id: `section-${n}`, title: `Section ${n}`, lang: 'en', lesson: '', quickCheck: [], questions: [{ type: 'mcq', prompt: '', options: ['', '', '', ''], correctIndex: 0, maxMarks: 1, allowAttachment: false }] });
      draw();
    };
    editor.querySelectorAll('[data-del-sec]').forEach((b) => { b.onclick = () => { draft.topics.splice(Number(b.dataset.delSec), 1); draw(); }; });
    editor.querySelectorAll('[data-st]').forEach((el) => { el.oninput = () => { draft.topics[el.dataset.st].title = el.value; }; });
    editor.querySelectorAll('[data-sl]').forEach((el) => { el.onchange = () => { draft.topics[el.dataset.sl].lang = el.value; }; });
    editor.querySelectorAll('[data-sless]').forEach((el) => { el.oninput = () => { draft.topics[el.dataset.sless].lesson = el.value; }; });
    editor.querySelectorAll('[data-add-qc]').forEach((b) => { b.onclick = () => { draft.topics[b.dataset.addQc].quickCheck.push({ type: 'mcq', prompt: '', options: ['', '', '', ''], correctIndex: 0 }); draw(); }; });
    editor.querySelectorAll('[data-add-q]').forEach((b) => { b.onclick = () => { draft.topics[b.dataset.addQ].questions.push({ type: 'mcq', prompt: '', options: ['', '', '', ''], correctIndex: 0, maxMarks: 1, allowAttachment: false }); draw(); }; });

    editor.querySelectorAll('[data-qt]').forEach((el) => {
      const [ti, kind, qi] = el.dataset.qt.split(':');
      const list = kind === 'qc' ? draft.topics[ti].quickCheck : draft.topics[ti].questions;
      el.onchange = () => {
        const q = list[qi];
        q.type = el.value;
        if (q.type === 'short' && !Array.isArray(q.acceptedAnswers)) q.acceptedAnswers = [''];
        if (q.type === 'blanks' && !Array.isArray(q.blanks)) q.blanks = [['']];
        if (q.type === 'writing' && (!q.maxMarks || q.maxMarks < 2)) q.maxMarks = 5;
        if (q.type === 'mcq' && (!Array.isArray(q.options) || q.options.length < 2)) { q.options = ['', '', '', '']; q.correctIndex = 0; }
        draw();
      };
    });
    const getList = (ti, kind) => (kind === 'qc' ? draft.topics[ti].quickCheck : draft.topics[ti].questions);
    editor.querySelectorAll('[data-qm]').forEach((el) => { const [ti, k, qi] = el.dataset.qm.split(':'); el.oninput = () => { getList(ti, k)[qi].maxMarks = Math.max(1, Number(el.value) || 1); }; });
    editor.querySelectorAll('[data-qp]').forEach((el) => { const [ti, k, qi] = el.dataset.qp.split(':'); el.oninput = () => { getList(ti, k)[qi].prompt = el.value; }; });
    editor.querySelectorAll('[data-q-att]').forEach((el) => { const [ti, qi] = el.dataset.qAtt.split(':'); el.onchange = () => { draft.topics[ti].questions[qi].allowAttachment = el.checked; }; });
    editor.querySelectorAll('[data-qb]').forEach((el) => { const [ti, k, qi] = el.dataset.qb.split(':'); el.oninput = () => { getList(ti, k)[qi].blanks = el.value.split('\n').map((l) => l.split(',').map((s) => s.trim()).filter(Boolean)).filter((g) => g.length); }; });
    editor.querySelectorAll('[data-qacc]').forEach((el) => { const [ti, k, qi] = el.dataset.qacc.split(':'); el.oninput = () => { getList(ti, k)[qi].acceptedAnswers = el.value.split(',').map((s) => s.trim()).filter(Boolean); }; });
    editor.querySelectorAll('[data-qmw]').forEach((el) => { const [ti, k, qi] = el.dataset.qmw.split(':'); el.oninput = () => { getList(ti, k)[qi].minWords = Math.max(0, Number(el.value) || 0); }; });
    editor.querySelectorAll('[data-qrub]').forEach((el) => { const [ti, k, qi] = el.dataset.qrub.split(':'); el.oninput = () => { getList(ti, k)[qi].rubric = el.value; }; });
    editor.querySelectorAll('[data-qsamp]').forEach((el) => { const [ti, k, qi] = el.dataset.qsamp.split(':'); el.oninput = () => { getList(ti, k)[qi].sampleAnswer = el.value; }; });
    editor.querySelectorAll('[data-qexp]').forEach((el) => { const [ti, k, qi] = el.dataset.qexp.split(':'); el.oninput = () => { getList(ti, k)[qi].explanation = el.value; }; });
    editor.querySelectorAll('[data-qo]').forEach((el) => { const [ti, k, qi, oi] = el.dataset.qo.split(':'); el.oninput = () => { getList(ti, k)[qi].options[oi] = el.value; }; });
    editor.querySelectorAll('[data-qok]').forEach((el) => { const [ti, k, qi, oi] = el.dataset.qok.split(':'); el.onclick = () => { getList(ti, k)[qi].correctIndex = Number(oi); draw(); }; });
    editor.querySelectorAll('[data-q-del]').forEach((el) => { const [ti, k, qi] = el.dataset.qDel.split(':'); el.onclick = () => { const l = getList(ti, k); if (k === 'q' && l.length <= 1) return; l.splice(Number(qi), 1); draw(); }; });
    editor.querySelectorAll('[data-q-bank]').forEach((el) => {
      el.onclick = async () => {
        const [ti, qi] = el.dataset.qBank.split(':');
        const q = draft.topics[ti].questions[qi];
        if (!q?.prompt?.trim()) return;
        await teacherPost('/api/tests', { action: 'addBank', question: { ...q, subject: draft.subject || 'General', tag: draft.topics[ti].title, lang: draft.topics[ti].lang } });
        el.textContent = '✓ Saved';
        setTimeout(() => { el.textContent = '📚 Save to Bank'; }, 1300);
      };
    });

    editor.querySelectorAll('[data-pick-bank]').forEach((b) => {
      b.onclick = async () => {
        const ti = Number(b.dataset.pickBank);
        const { questions } = await teacherApi('/api/tests?action=bank');
        const m = document.createElement('div');
        m.className = 'modal';
        const picked = new Set();
        m.innerHTML = `
          <div class="card" style="max-width:600px">
            <h3 style="margin-top:0">Insert from Your Private Question Bank (${questions.length})</h3>
            <div style="max-height:300px;overflow-y:auto">
              ${questions.length ? questions.map((q) => `
                <label class="toggle-row" style="padding:8px;border:1px solid var(--line);border-radius:10px;margin:6px 0">
                  <input type="checkbox" data-pb="${esc(q.id)}">
                  <div><b>${esc(q.prompt)}</b><div class="muted small">${esc(q.subject)} · ${esc(q.type.toUpperCase())}</div></div>
                </label>`).join('') : '<p class="muted small">Your Question Bank is empty.</p>'}
            </div>
            <div class="between" style="margin-top:12px">
              <button class="btn ghost" id="pbCancel">Cancel</button>
              <button class="btn" id="pbAdd">Insert Selected</button>
            </div>
          </div>`;
        document.body.appendChild(m);
        m.querySelector('#pbCancel').onclick = () => m.remove();
        m.querySelectorAll('[data-pb]').forEach((cb) => { cb.onchange = () => { if (cb.checked) picked.add(cb.dataset.pb); else picked.delete(cb.dataset.pb); }; });
        m.querySelector('#pbAdd').onclick = () => {
          const chosen = questions.filter((q) => picked.has(q.id)).map((q) => { const c = structuredClone(q); delete c.id; return c; });
          if (chosen.length) {
            const tgt = draft.topics[ti].questions;
            if (tgt.length === 1 && !tgt[0].prompt?.trim()) tgt.length = 0;
            tgt.push(...chosen);
          }
          m.remove();
          draw();
        };
      };
    });

    document.getElementById('tbSave').onclick = async () => {
      const msg = document.getElementById('tbMsg');
      msg.innerHTML = '';
      try {
        await teacherPost('/api/tests', { action: 'saveTest', test: draft, assignClassIds: isNew ? [...assignSet] : [] });
        viewTeacher();
      } catch (e) {
        msg.innerHTML = `<div class="feedback bad">${esc(e.message)}</div>`;
      }
    };
  };

  draw();
  editor.scrollIntoView({ behavior: 'smooth' });
}

// ---------- Tab 4: Private Question Bank ----------
async function renderBankTab(attachMode) {
  const box = document.getElementById('tabContent');
  box.innerHTML = renderInlineSkeletonCard('Loading your private Question Bank…', 4);
  let questions = [];
  try {
    questions = (await teacherApi('/api/tests?action=bank')).questions || [];
  } catch (e) {
    box.innerHTML = `<div class="card feedback bad">${esc(e.message)}</div>`;
    return;
  }

  box.innerHTML = `
    <div class="card">
      <div class="between" style="margin-bottom:12px">
        <div>
          <h2 style="margin:0">Private Question Bank (${questions.length})</h2>
          <p class="muted small" style="margin:2px 0 0">Visible only to your teacher account.</p>
        </div>
        <button class="btn sm" id="newBankQBtn">+ Add Question</button>
      </div>
      <div id="newBankForm"></div>
      ${questions.length ? questions.map((q) => `
        <div class="builder-q">
          <div class="between">
            <div class="chips" style="margin:0">
              <span class="chip">${esc(q.subject || 'General')}</span>
              <span class="chip neutral">${esc(q.type.toUpperCase())}</span>
              ${q.allowAttachment ? '<span class="chip ok">📷 Photo</span>' : ''}
            </div>
            <button class="btn sm danger-soft" data-del-bq="${esc(q.id)}">Delete</button>
          </div>
          <p style="font-weight:700;margin:8px 0 4px">${esc(q.prompt)}</p>
        </div>`).join('') : '<p class="muted small">No saved bank questions yet.</p>'}
    </div>`;

  box.querySelectorAll('[data-del-bq]').forEach((b) => {
    b.onclick = async () => {
      if (!confirm('Delete from Question Bank?')) return;
      await teacherPost('/api/tests', { action: 'deleteBank', id: b.dataset.delBq });
      renderBankTab(attachMode);
    };
  });

  document.getElementById('newBankQBtn').onclick = () => {
    const f = document.getElementById('newBankForm');
    f.innerHTML = `
      <div class="card surface-low" style="margin-bottom:12px">
        <div class="grid-3" style="margin:0">
          <input type="text" id="bqSubj" placeholder="Subject (e.g. Maths)">
          <input type="text" id="bqTag" placeholder="Topic tag">
          <select id="bqType"><option value="mcq">MCQ</option><option value="blanks">Fill in Blanks</option><option value="short">Short Answer</option><option value="writing">Writing / Q&amp;A</option></select>
        </div>
        <input type="text" id="bqPrompt" placeholder="Question prompt (use ___ for blanks)...">
        <label class="toggle-row"><input type="checkbox" id="bqAtt"><span class="small">Allow student image attachment</span></label>
        <textarea id="bqData" style="min-height:60px" placeholder="MCQ: 1 option per line (* on correct) | Blanks: 1 line per blank, comma-separated | Short: comma-separated | Writing: rubric"></textarea>
        <div class="row"><button class="btn sm" id="bqSave">Save ✓</button><button class="btn sm ghost" id="bqCancel">Cancel</button></div>
      </div>`;
    document.getElementById('bqCancel').onclick = () => { f.innerHTML = ''; };
    document.getElementById('bqSave').onclick = async () => {
      const type = document.getElementById('bqType').value;
      const raw = document.getElementById('bqData').value;
      const q = { subject: document.getElementById('bqSubj').value || 'General', tag: document.getElementById('bqTag').value, type, prompt: document.getElementById('bqPrompt').value, allowAttachment: document.getElementById('bqAtt').checked };
      if (type === 'short') q.acceptedAnswers = raw.split(',').map((s) => s.trim()).filter(Boolean);
      else if (type === 'blanks') q.blanks = raw.split('\n').map((l) => l.split(',').map((s) => s.trim()).filter(Boolean)).filter((g) => g.length);
      else if (type === 'writing') { q.maxMarks = 5; q.rubric = raw.trim(); }
      else {
        const lines = raw.split('\n').map((l) => l.trim()).filter(Boolean);
        let ci = 0;
        q.options = lines.map((l, idx) => { if (l.endsWith('*')) { ci = idx; return l.slice(0, -1).trim(); } return l; });
        q.correctIndex = ci;
      }
      await teacherPost('/api/tests', { action: 'addBank', question: q });
      renderBankTab(attachMode);
    };
  };
}

// ---------- Tab 5: Account & Legacy Blob Migration ----------
function renderAccountTab(teacher, attachMode) {
  const box = document.getElementById('tabContent');
  box.innerHTML = `
    <div class="card">
      <h2 style="margin-top:0">Teacher Profile</h2>
      <div class="grid-2">
        <div><label class="field-label">Display Name</label><input type="text" id="accName" value="${esc(teacher.display_name)}"></div>
        <div><label class="field-label">School / Tuition Name</label><input type="text" id="accSchool" value="${esc(teacher.school_name || '')}"></div>
      </div>
      <div id="accMsg"></div>
      <button class="btn" id="accSaveBtn">Save Profile ✓</button>
    </div>

    <div class="card">
      <h3 style="margin-top:0">Image Attachment Storage Status</h3>
      <p class="small">Current mode: <b>${esc(attachMode)}</b></p>
      <p class="muted small">Localhost automatically stores compressed student images under <code>.data/attachments/</code>. On Vercel production, add your free Cloudflare R2 keys (<code>R2_ACCOUNT_ID</code>, <code>R2_BUCKET_NAME</code>, <code>R2_ACCESS_KEY_ID</code>, <code>R2_SECRET_ACCESS_KEY</code>) to turn on R2 uploads &amp; 15-day/post-grading deletions.</p>
    </div>

    ${teacher.is_founding ? `
      <div class="card">
        <h3 style="margin-top:0">Founding Account: Import Historical Vercel Blob Data</h3>
        <p class="muted small">Imports any older custom exams, question bank items, and student attempts from Vercel Blob privately into your first class.</p>
        <div id="impMsg"></div>
        <button class="btn secondary" id="impBlobBtn">📦 Import Old Vercel Blob Data</button>
      </div>` : ''}`;

  document.getElementById('accSaveBtn').onclick = async () => {
    await teacherPost('/api/auth', { action: 'updateProfile', displayName: document.getElementById('accName').value, schoolName: document.getElementById('accSchool').value });
    document.getElementById('accMsg').innerHTML = '<div class="feedback ok">Profile updated!</div>';
  };

  document.getElementById('impBlobBtn')?.addEventListener('click', async () => {
    const btn = document.getElementById('impBlobBtn');
    const msg = document.getElementById('impMsg');
    btn.disabled = true;
    try {
      const r = await teacherPost('/api/auth', { action: 'importLegacyBlob' });
      msg.innerHTML = `<div class="feedback ok">Imported ${r.examsImported} exam(s), ${r.bankImported} bank question(s), and ${r.attemptsImported} attempt(s)!</div>`;
    } catch (e) {
      btn.disabled = false;
      msg.innerHTML = `<div class="feedback bad">${esc(e.message)}</div>`;
    }
  });
}

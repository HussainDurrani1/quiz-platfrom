const app = document.getElementById('app');
const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
async function api(path, opts = {}) {
  const { headers, ...rest } = opts;
  const res = await fetch(path, { ...rest, headers: { 'content-type': 'application/json', ...(headers || {}) } });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(data.error || ('Request failed: ' + res.status));
  return data;
}
const post = (path, body, headers) => api(path, { method: 'POST', body: JSON.stringify(body), headers });

// ---------- Home ----------
async function viewHome() {
  app.innerHTML = '<p class="muted">Loading exams…</p>';
  const { exams } = await api('/api/exams');
  app.innerHTML = `<h1>Choose your exam</h1>` + (exams.length ? exams.map((e) => `
    <a class="card exam-card" href="#/exam/${esc(e.id)}">
      <h2 style="margin:4px 0">${esc(e.title)}</h2>
      <p class="muted" style="margin:4px 0">${esc(e.description)}</p>
      <span class="chip">${esc(e.subject)}</span><span class="chip">Grade ${esc(e.grade)}</span>
      <span class="chip">${e.topicCount} topics</span><span class="chip">${e.questionCount} questions</span>
    </a>`).join('') : '<p>No exams yet.</p>');
}

// ---------- Student flow ----------
let S = null; // session state

async function viewExam(id) {
  app.innerHTML = '<p class="muted">Loading exam…</p>';
  let exam;
  try { exam = (await api('/api/exam?id=' + encodeURIComponent(id))).exam; }
  catch (e) { app.innerHTML = `<div class="card"><h2>Exam not found</h2><p>${esc(e.message)}</p><a class="btn" href="#/">Back to exams</a></div>`; return; }
  S = { exam, student: '', lessonIdx: 0, lessons: [], answers: [], tabSwitches: [],
        startedAt: null, testStartedAt: null, autoSubmitted: false, away: false, awaySince: null };
  app.innerHTML = `
    <div class="card">
      <h1 style="margin-top:0">${esc(exam.title)}</h1>
      <p class="muted">${esc(exam.description)}</p>
      <p><span class="chip">${exam.topics.length} topics</span>
      <span class="chip">${exam.topics.reduce((n, t) => n + t.questions.length, 0)} questions</span></p>
      <div class="warnbox">How it works: read each lesson, pass its 2-question quick check, then take the test.
      During the test, switching tabs or apps is <b>recorded</b> and shown to your teacher.
      After ${exam.settings.tabSwitchLimit ?? 3} switches the test submits itself.</div>
      <label><b>Your name</b></label>
      <input type="text" id="studentName" placeholder="Write your full name" autocomplete="name">
      <button class="btn" id="startBtn">Start lessons →</button>
    </div>`;
  document.getElementById('startBtn').onclick = () => {
    const name = document.getElementById('studentName').value.trim();
    if (!name) { alert('Please write your name first.'); return; }
    S.student = name; S.startedAt = new Date().toISOString();
    if (exam.settings.requireLessons === false) startTest(); else showLesson(0);
  };
}

function showLesson(idx) {
  const { exam } = S;
  if (idx >= exam.topics.length) return startTest();
  S.lessonIdx = idx;
  const t = exam.topics[idx];
  const stat = { topicId: t.id, title: t.title, seconds: 0, scrolledToEnd: false, quickCheckAttempts: 0, quickCheckPassed: false };
  S.lessons[idx] = stat;
  const t0 = Date.now();
  let visibleSince = document.visibilityState === 'visible' ? Date.now() : null;
  const onVis = () => {
    if (document.visibilityState === 'hidden' && visibleSince) { stat.seconds += (Date.now() - visibleSince) / 1000; visibleSince = null; }
    if (document.visibilityState === 'visible') visibleSince = Date.now();
  };
  document.addEventListener('visibilitychange', onVis);
  const finishTiming = () => {
    if (visibleSince) stat.seconds += (Date.now() - visibleSince) / 1000;
    stat.seconds = Math.round(stat.seconds);
    document.removeEventListener('visibilitychange', onVis);
  };
  app.innerHTML = `
    <p class="muted">Lesson ${idx + 1} of ${exam.topics.length}</p>
    <div class="progress"><div style="width:${(idx / exam.topics.length) * 100}%"></div></div>
    <div class="card lesson" ${t.lang === 'ur' ? 'dir="rtl" lang="ur"' : ''}>
      <h2 style="margin-top:0">${esc(t.title)}</h2>
      ${t.lesson}
      <div id="lessonEnd"></div>
    </div>
    <div class="card" id="quickCard">
      <h3 style="margin-top:0">Quick check — answer both to continue</h3>
      <div id="quickQs"></div>
      <div id="quickFeedback"></div>
      <button class="btn" id="quickBtn">Check answers</button>
    </div>`;
  window.scrollTo(0, 0);
  const io = new IntersectionObserver((es) => { if (es[0].isIntersecting) { stat.scrolledToEnd = true; io.disconnect(); } }, { threshold: 0.6 });
  io.observe(document.getElementById('lessonEnd'));
  const picks = new Array(t.quickCheck.length).fill(null);
  document.getElementById('quickQs').innerHTML = t.quickCheck.map((q, qi) => `
    <div ${t.lang === 'ur' ? 'dir="rtl" lang="ur"' : ''}><p><b>${qi + 1}. ${esc(q.prompt)}</b></p>
    ${q.options.map((o, oi) => `<button class="opt" data-q="${qi}" data-o="${oi}">${esc(o)}</button>`).join('')}</div>`).join('');
  app.querySelectorAll('.opt').forEach((b) => b.onclick = () => {
    picks[+b.dataset.q] = +b.dataset.o;
    app.querySelectorAll(`.opt[data-q="${b.dataset.q}"]`).forEach((x) => x.classList.toggle('picked', x === b));
  });
  document.getElementById('quickBtn').onclick = async () => {
    if (picks.some((p) => p === null)) { alert('Answer both questions first.'); return; }
    stat.quickCheckAttempts++;
    const results = [];
    try {
      for (let qi = 0; qi < t.quickCheck.length; qi++) {
        results.push(await post('/api/check', { examId: exam.id, topicIndex: idx, kind: 'quick', questionIndex: qi, choice: picks[qi] }));
      }
    } catch (e) {
      document.getElementById('quickFeedback').innerHTML = `<div class="feedback bad">Could not check answers: ${esc(e.message)}. Check your connection and tap again.</div>`;
      return;
    }
    const fb = document.getElementById('quickFeedback');
    if (results.every((r) => r.correct)) {
      stat.quickCheckPassed = true; finishTiming();
      fb.innerHTML = `<div class="feedback ok">✅ Correct! ${idx + 1 < exam.topics.length ? 'Next lesson…' : 'Now the test…'}</div>`;
      document.getElementById('quickBtn').disabled = true;
      setTimeout(() => showLesson(idx + 1), 900);
    } else {
      fb.innerHTML = results.map((r, qi) => r.correct
        ? `<div class="feedback ok">Q${qi + 1}: ✅ ${esc(r.explanation)}</div>`
        : `<div class="feedback bad">Q${qi + 1}: ❌ Not quite. ${esc(r.explanation)} Read the lesson again and retry.</div>`).join('');
    }
  };
}

// ---------- Test ----------
function startTest() {
  const { exam } = S;
  S.flat = [];
  exam.topics.forEach((t, ti) => t.questions.forEach((q, qi) => S.flat.push({ ti, qi, t, q })));
  S.qIdx = 0; S.testStartedAt = Date.now(); S.qShownAt = Date.now();
  attachAntiCheat();
  showQuestion();
}

function attachAntiCheat() {
  const limit = S.exam.settings.tabSwitchLimit ?? 3;
  const leave = () => {
    if (S.away || S.finished) return;
    S.away = true; S.awaySince = Date.now();
    S.tabSwitches.push({ at: new Date().toISOString(), awaySeconds: null });
  };
  const back = () => {
    if (!S.away || S.finished) return;
    S.away = false;
    const last = S.tabSwitches[S.tabSwitches.length - 1];
    if (last) last.awaySeconds = Math.round((Date.now() - S.awaySince) / 1000);
    if (S.tabSwitches.length >= limit) { S.autoSubmitted = true; finishTest(true); }
    else showSwitchWarning(limit);
  };
  S._onVis = () => (document.visibilityState === 'hidden' ? leave() : back());
  S._onBlur = () => leave();
  S._onFocus = () => back();
  document.addEventListener('visibilitychange', S._onVis);
  window.addEventListener('blur', S._onBlur);
  window.addEventListener('focus', S._onFocus);
}
function detachAntiCheat() {
  document.removeEventListener('visibilitychange', S._onVis);
  window.removeEventListener('blur', S._onBlur);
  window.removeEventListener('focus', S._onFocus);
}
function showSwitchWarning(limit) {
  const n = S.tabSwitches.length;
  const m = document.createElement('div');
  m.className = 'modal';
  m.innerHTML = `<div class="card"><h2 style="margin-top:0">⚠️ Tab switch recorded (${n} of ${limit})</h2>
    <p>Leaving the test is recorded and shown to your teacher. After ${limit} switches the test submits itself.</p>
    <button class="btn" id="warnOk">Continue test</button></div>`;
  document.body.appendChild(m);
  m.querySelector('#warnOk').onclick = () => m.remove();
}

function showQuestion() {
  const { exam } = S;
  const item = S.flat[S.qIdx];
  if (!item) return finishTest(false);
  S.qShownAt = Date.now();
  const instant = exam.settings.feedback === 'instant';
  app.innerHTML = `
    <p class="muted">${esc(exam.title)} — Question ${S.qIdx + 1} of ${S.flat.length} · ${esc(item.t.title)}</p>
    <div class="progress"><div style="width:${(S.qIdx / S.flat.length) * 100}%"></div></div>
    ${S.tabSwitches.length ? `<div class="warnbox">Tab switches recorded: ${S.tabSwitches.length} of ${exam.settings.tabSwitchLimit ?? 3}</div>` : ''}
    <div class="card" ${item.t.lang === 'ur' ? 'dir="rtl" lang="ur"' : ''}>
      <h2 style="margin-top:0">${esc(item.q.prompt)}</h2>
      <div id="opts">${item.q.options.map((o, oi) => `<button class="opt" data-o="${oi}">${esc(o)}</button>`).join('')}</div>
      <div id="qFeedback"></div>
      <button class="btn" id="nextBtn" disabled>${S.qIdx + 1 < S.flat.length ? 'Next →' : 'Finish test'}</button>
    </div>`;
  window.scrollTo(0, 0);
  let picked = null, locked = false;
  app.querySelectorAll('.opt').forEach((b) => b.onclick = async () => {
    if (locked) return;
    picked = +b.dataset.o;
    app.querySelectorAll('.opt').forEach((x) => x.classList.toggle('picked', x === b));
    document.getElementById('nextBtn').disabled = false;
    if (instant) {
      locked = true;
      const r = await post('/api/check', { examId: exam.id, topicIndex: item.ti, kind: 'test', questionIndex: item.qi, choice: picked });
      app.querySelectorAll('.opt').forEach((x) => {
        if (+x.dataset.o === r.correctIndex) x.classList.add('correct');
        else if (+x.dataset.o === picked) x.classList.add('wrong');
      });
      document.getElementById('qFeedback').innerHTML =
        `<div class="feedback ${r.correct ? 'ok' : 'bad'}">${r.correct ? '✅ Correct!' : '❌ Not quite.'} ${esc(r.explanation)}</div>`;
    }
  });
  document.getElementById('nextBtn').onclick = () => {
    if (picked === null) return;
    S.answers.push({ topicIndex: item.ti, questionIndex: item.qi, choice: picked,
                     seconds: Math.round((Date.now() - S.qShownAt) / 1000) });
    S.qIdx++;
    showQuestion();
  };
}

async function finishTest(auto) {
  if (S.finished) return;
  S.finished = true;
  detachAntiCheat();
  document.querySelectorAll('.modal').forEach((m) => m.remove());
  app.innerHTML = '<p class="muted">Submitting…</p>';
  try {
    const { attempt } = await post('/api/attempt', {
      examId: S.exam.id, student: S.student, startedAt: S.startedAt,
      durationSeconds: Math.round((Date.now() - S.testStartedAt) / 1000),
      answers: S.answers, lessons: S.lessons, tabSwitches: S.tabSwitches,
      autoSubmitted: auto || S.autoSubmitted,
    });
    const wrong = attempt.answers.filter((a) => !a.correct);
    app.innerHTML = `
      <div class="card" style="text-align:center">
        <p class="muted" style="margin:0">${esc(attempt.student)} · attempt #${attempt.attemptNumber}${attempt.autoSubmitted ? ' · auto-submitted (tab switches)' : ''}</p>
        <div class="score-big">${attempt.score} / ${attempt.totalQuestions}</div>
        <p><b>${attempt.percent}%</b> — ${attempt.percent >= 80 ? 'Excellent! 🌟' : attempt.percent >= 60 ? 'Good work! 👍' : attempt.percent >= 40 ? 'Keep practising! 💪' : 'Read the lessons again and retry. 📖'}</p>
        <p class="muted small">Time: ${Math.floor(attempt.durationSeconds / 60)}m ${attempt.durationSeconds % 60}s · Tab switches: ${attempt.tabSwitches.length}</p>
      </div>
      <div class="card"><h3 style="margin-top:0">Topic breakdown</h3>
        <table class="data">${attempt.perTopic.map((p) => `<tr><td>${esc(p.title)}</td><td><b>${p.correct}/${p.total}</b></td></tr>`).join('')}</table></div>
      ${wrong.length ? `<div class="card"><h3 style="margin-top:0">Review your mistakes</h3>${wrong.map((a) => `
        <p><b>${esc(a.prompt)}</b><br>
        <span style="color:var(--bad)">Your answer: ${esc(a.options[a.choice] ?? '—')}</span><br>
        <span style="color:var(--ok)">Correct: ${esc(a.options[a.correctIndex])}</span><br>
        <span class="muted">${esc(a.explanation)}</span></p>`).join('')}</div>` : '<div class="card">🎉 No mistakes — perfect score!</div>'}
      <p><a class="btn" href="#/exam/${esc(S.exam.id)}">Try again</a> <a class="btn secondary" href="#/">All exams</a></p>`;
  } catch (e) {
    app.innerHTML = `<div class="card"><h2>Could not submit</h2><p>${esc(e.message)}</p>
      <button class="btn" onclick="location.reload()">Reload</button></div>`;
  }
}

// ---------- Teacher / Admin ----------
const adminPw = () => sessionStorage.getItem('adminPw') || '';
const adminApi = (path, opts = {}) => api(path, { ...opts, headers: { 'x-admin-password': adminPw() } });
const adminPost = (body) => adminApi('/api/admin', { method: 'POST', body: JSON.stringify(body) });

async function viewAdmin() {
  if (!adminPw()) {
    app.innerHTML = `<div class="card"><h1 style="margin-top:0">Teacher login</h1>
      <label><b>Password</b></label><input type="password" id="pw">
      <button class="btn" id="loginBtn">Log in</button><div id="loginErr"></div></div>`;
    document.getElementById('loginBtn').onclick = async () => {
      sessionStorage.setItem('adminPw', document.getElementById('pw').value);
      try { await adminPost({ action: 'login' }); viewAdmin(); }
      catch { sessionStorage.removeItem('adminPw');
        document.getElementById('loginErr').innerHTML = '<div class="feedback bad">Wrong password.</div>'; }
    };
    return;
  }
  app.innerHTML = '<p class="muted">Loading dashboard…</p>';
  let exams, attempts;
  try {
    exams = (await adminApi('/api/admin?action=exams')).exams;
    attempts = (await adminApi('/api/admin?action=attempts')).attempts;
  } catch (e) {
    sessionStorage.removeItem('adminPw');
    app.innerHTML = `<div class="card"><p>${esc(e.message)}</p><a class="btn" href="#/admin">Log in again</a></div>`;
    return;
  }
  const fmtDate = (iso) => iso ? new Date(iso).toLocaleString('en-GB', { day: '2-digit', month: 'short', hour: '2-digit', minute: '2-digit' }) : '—';
  app.innerHTML = `
    <div class="row"><h1 style="margin:0">Teacher dashboard</h1>
      <button class="btn secondary" id="logoutBtn">Log out</button></div>
    <div class="card"><h2 style="margin-top:0">Exams</h2>
      <table class="data"><tr><th>Title</th><th>Topics</th><th>Questions</th><th>Student link</th><th></th></tr>
      ${exams.map((e) => `<tr><td><b>${esc(e.title)}</b><br><span class="muted small">${esc(e.id)} · ${esc(e.source)}</span></td>
        <td>${e.topicCount}</td><td>${e.questionCount}</td>
        <td><button class="btn secondary" data-copy="${esc(e.id)}">Copy link</button></td>
        <td><button class="btn secondary" data-edit="${esc(e.id)}">Edit</button>
            <button class="btn danger" data-del="${esc(e.id)}">Delete</button></td></tr>`).join('')}
      </table>
      <p style="margin-top:14px"><button class="btn" id="newExamBtn">+ New exam (JSON)</button></p>
      <div id="examEditor"></div>
    </div>
    <div class="card"><h2 style="margin-top:0">Attempts (${attempts.length})</h2>
      <div class="row">
        <select id="filterExam"><option value="">All exams</option>${exams.map((e) => `<option value="${esc(e.id)}">${esc(e.title)}</option>`).join('')}</select>
        <input type="text" id="filterStudent" placeholder="Filter by student name">
      </div>
      <div style="overflow-x:auto"><table class="data">
        <tr><th>Student</th><th>Exam</th><th>Score</th><th>Attempt</th><th>Date</th><th>Duration</th><th>Switches</th></tr>
        <tbody id="attemptRows"></tbody></table></div>
      <div id="attemptDetail"></div>
    </div>`;
  document.getElementById('logoutBtn').onclick = () => { sessionStorage.removeItem('adminPw'); viewAdmin(); };
  app.querySelectorAll('[data-copy]').forEach((b) => b.onclick = async () => {
    const link = location.origin + location.pathname + '#/exam/' + b.dataset.copy;
    try { await navigator.clipboard.writeText(link); b.textContent = 'Copied!'; }
    catch { prompt('Copy this student link:', link); }
    setTimeout(() => b.textContent = 'Copy link', 1500);
  });
  app.querySelectorAll('[data-del]').forEach((b) => b.onclick = async () => {
    if (!confirm('Delete exam "' + b.dataset.del + '"? Attempts stay saved.')) return;
    await adminPost({ action: 'deleteExam', id: b.dataset.del }); viewAdmin();
  });
  app.querySelectorAll('[data-edit]').forEach((b) => b.onclick = async () => {
    const { exam } = await adminApi('/api/admin?action=exam&id=' + encodeURIComponent(b.dataset.edit));
    showExamEditor(exam);
  });
  document.getElementById('newExamBtn').onclick = () => showExamEditor({
    id: 'my-new-exam', title: 'My New Exam', subject: 'English', grade: 5,
    description: 'Short description shown to students.',
    settings: { feedback: 'end', tabSwitchLimit: 3, requireLessons: true },
    topics: [{ id: 'topic-1', title: 'Topic 1', lang: 'en',
      lesson: '<p>Teach the idea here with <b>examples</b>.</p>',
      quickCheck: [
        { prompt: 'Quick question 1?', options: ['A', 'B', 'C', 'D'], correctIndex: 0, explanation: 'Why A is right.' },
        { prompt: 'Quick question 2?', options: ['A', 'B', 'C', 'D'], correctIndex: 1, explanation: 'Why B is right.' }],
      questions: [
        { prompt: 'Test question 1?', options: ['A', 'B', 'C', 'D'], correctIndex: 2, explanation: 'Why C is right.' }] }],
  });

  const renderRows = () => {
    const fe = document.getElementById('filterExam').value;
    const fs = document.getElementById('filterStudent').value.toLowerCase();
    const rows = attempts.filter((a) => (!fe || a.examId === fe) && (!fs || a.student.toLowerCase().includes(fs)));
    document.getElementById('attemptRows').innerHTML = rows.length ? rows.map((a) => `
      <tr class="clickable" data-key="${esc(a.key)}">
        <td><b>${esc(a.student)}</b></td><td>${esc(a.examTitle)}</td>
        <td><b>${a.score}/${a.totalQuestions}</b> (${a.percent}%)</td><td>#${a.attemptNumber}</td>
        <td>${fmtDate(a.finishedAt)}</td>
        <td>${a.durationSeconds != null ? Math.floor(a.durationSeconds / 60) + 'm ' + (a.durationSeconds % 60) + 's' : '—'}</td>
        <td>${a.tabSwitches.length}${a.autoSubmitted ? ' ⚠️ auto' : ''}</td></tr>`).join('')
      : '<tr><td colspan="7" class="muted">No attempts match.</td></tr>';
    app.querySelectorAll('tr.clickable').forEach((tr) => tr.onclick = () => showAttemptDetail(tr.dataset.key));
  };
  document.getElementById('filterExam').onchange = renderRows;
  document.getElementById('filterStudent').oninput = renderRows;
  renderRows();
}

function showExamEditor(exam) {
  const box = document.getElementById('examEditor');
  box.innerHTML = `<h3>${esc(exam.title)} — edit JSON</h3>
    <p class="muted small">Exams are data: edit the JSON (title, settings, topics, lessons, questions) and save. No code changes needed.
    feedback: "instant" (practice) or "end" (exam). tabSwitchLimit: switches before auto-submit.</p>
    <textarea id="examJson" spellcheck="false">${esc(JSON.stringify(exam, null, 2))}</textarea>
    <div class="row"><button class="btn" id="saveExamBtn">Save exam</button>
    <button class="btn secondary" id="cancelEditBtn">Cancel</button></div><div id="editorMsg"></div>`;
  box.scrollIntoView({ behavior: 'smooth' });
  document.getElementById('cancelEditBtn').onclick = () => box.innerHTML = '';
  document.getElementById('saveExamBtn').onclick = async () => {
    const msg = document.getElementById('editorMsg');
    try {
      const parsed = JSON.parse(document.getElementById('examJson').value);
      await adminPost({ action: 'saveExam', exam: parsed });
      msg.innerHTML = '<div class="feedback ok">Saved. Reloading…</div>';
      setTimeout(viewAdmin, 700);
    } catch (e) { msg.innerHTML = `<div class="feedback bad">${esc(e.message)}</div>`; }
  };
}

async function showAttemptDetail(key) {
  const box = document.getElementById('attemptDetail');
  box.innerHTML = '<p class="muted">Loading attempt…</p>';
  const { attempt: a } = await adminApi('/api/admin?action=attempt&key=' + encodeURIComponent(key));
  const wrong = a.answers.filter((x) => !x.correct);
  box.innerHTML = `
    <h3>${esc(a.student)} — ${esc(a.examTitle)} (attempt #${a.attemptNumber})</h3>
    <p>Score <b>${a.score}/${a.totalQuestions} (${a.percent}%)</b> · answered ${a.answered} ·
    duration ${a.durationSeconds != null ? Math.floor(a.durationSeconds / 60) + 'm ' + (a.durationSeconds % 60) + 's' : '—'} ·
    tab switches <b>${a.tabSwitches.length}</b>${a.autoSubmitted ? ' (auto-submitted)' : ''}</p>
    ${a.tabSwitches.length ? `<p class="muted small">Switches: ${a.tabSwitches.map((s) =>
      new Date(s.at).toLocaleTimeString('en-GB') + (s.awaySeconds != null ? ` (away ${s.awaySeconds}s)` : '')).join(', ')}</p>` : ''}
    <h4>Lessons</h4>
    <table class="data"><tr><th>Topic</th><th>Time</th><th>Scrolled to end</th><th>Quick check</th></tr>
    ${a.lessons.map((l) => `<tr><td>${esc(l.title)}</td><td>${l.seconds}s</td>
      <td>${l.scrolledToEnd ? 'Yes' : 'No'}</td>
      <td>${l.quickCheckPassed ? 'Passed' : 'Not passed'} (${l.quickCheckAttempts} ${l.quickCheckAttempts === 1 ? 'try' : 'tries'})</td></tr>`).join('')}
    </table>
    <h4>Per-topic score</h4>
    <table class="data">${a.perTopic.map((p) => `<tr><td>${esc(p.title)}</td><td><b>${p.correct}/${p.total}</b></td></tr>`).join('')}</table>
    <h4>Wrong answers (${wrong.length})</h4>
    ${wrong.length ? wrong.map((x) => `<p><b>${esc(x.prompt)}</b><br>
      <span style="color:var(--bad)">Gave: ${esc(x.options[x.choice] ?? '—')}</span> ·
      <span style="color:var(--ok)">Correct: ${esc(x.options[x.correctIndex])}</span>
      <span class="muted">(${esc(x.topicTitle)}${x.seconds != null ? ', ' + x.seconds + 's' : ''})</span></p>`).join('')
      : '<p>None — perfect score.</p>'}`;
  box.scrollIntoView({ behavior: 'smooth' });
}

// ---------- Router ----------
function route() {
  const hash = location.hash || '#/';
  const examMatch = hash.match(/^#\/exam\/([\w-]+)/);
  if (S && !S.finished && S.testStartedAt) detachAntiCheat();
  if (examMatch) viewExam(examMatch[1]);
  else if (hash.startsWith('#/admin')) viewAdmin();
  else viewHome();
}
window.addEventListener('hashchange', route);
route();

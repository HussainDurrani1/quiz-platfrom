// Multi-Tenant Student & Public Entry SPA
import {
  viewTeacher, fetchAuthorizedAttachment, renderAttachmentPlaceholderHtml,
  hydrateAttachmentSlots, openImageLightbox,
} from './teacher.js';

export const app = document.getElementById('app');
export const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));

export async function api(path, opts = {}) {
  const { headers, ...rest } = opts;
  const res = await fetch(path, {
    credentials: 'same-origin',
    cache: 'no-store',
    ...rest,
    headers: { 'content-type': 'application/json', ...(headers || {}) },
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) {
    const err = new Error(data.error || ('Request failed: ' + res.status));
    err.status = res.status;
    throw err;
  }
  return data;
}
export const post = (path, body, headers) => api(path, { method: 'POST', body: JSON.stringify(body), headers });

export function fmtDateTime(iso) {
  if (!iso) return '—';
  return new Date(iso).toLocaleString('en-GB', {
    day: '2-digit', month: 'short', hour: '2-digit', minute: '2-digit', hour12: true,
  });
}

export function fmtDuration(sec) {
  if (sec == null) return '—';
  const s = Math.max(0, Math.round(sec));
  const m = Math.floor(s / 60);
  const r = s % 60;
  return m ? `${m}m ${r}s` : `${r}s`;
}

// ---------- Device LocalStorage Helpers (Recent Classes + Offline Activity Queue) ----------
const LS_RECENT_CLASSES = 'qp_recent_classes_v1';
const LS_PENDING_LEGACY = 'qp_pending_legacy_slug';
const LS_LOCAL_STATE_PREFIX = 'qp_mt_state:';
const LS_OFFLINE_Q_PREFIX = 'qp_offline_ev:';
const LS_DRAFTS_PREFIX = 'qp_mt_drafts:';

function loadLocalDrafts(attemptId) {
  try {
    const raw = JSON.parse(localStorage.getItem(LS_DRAFTS_PREFIX + attemptId) || 'null');
    return raw && typeof raw === 'object' ? raw : { answers: {}, lessons: null };
  } catch { return { answers: {}, lessons: null }; }
}
function saveLocalDrafts(attemptId, payload) {
  try { localStorage.setItem(LS_DRAFTS_PREFIX + attemptId, JSON.stringify(payload)); } catch { /* ignore */ }
}
function clearLocalDrafts(attemptId) {
  try { localStorage.removeItem(LS_DRAFTS_PREFIX + attemptId); } catch { /* ignore */ }
}

function readRecentClasses() {
  try { return JSON.parse(localStorage.getItem(LS_RECENT_CLASSES) || '[]') || []; } catch { return []; }
}
function saveRecentClass(cls, identifier) {
  try {
    const list = readRecentClasses().filter((c) => c.classCode !== cls.class_code);
    list.unshift({ classCode: cls.class_code, name: cls.name, teacherName: cls.teacher_name || '', lastIdentifier: identifier || '' });
    localStorage.setItem(LS_RECENT_CLASSES, JSON.stringify(list.slice(0, 6)));
  } catch { /* ignore */ }
}
function saveLocalAttemptMeta(attemptId, meta) {
  try { localStorage.setItem(LS_LOCAL_STATE_PREFIX + attemptId, JSON.stringify(meta)); } catch { /* ignore */ }
}
function loadLocalAttemptMeta(attemptId) {
  try { return JSON.parse(localStorage.getItem(LS_LOCAL_STATE_PREFIX + attemptId) || 'null'); } catch { return null; }
}
function pushOfflineEvent(attemptId, ev) {
  try {
    const k = LS_OFFLINE_Q_PREFIX + attemptId;
    const list = JSON.parse(localStorage.getItem(k) || '[]');
    list.push({ ...ev, syncedFromOffline: true });
    localStorage.setItem(k, JSON.stringify(list.slice(-50)));
  } catch { /* ignore */ }
}
function popOfflineEvents(attemptId) {
  try {
    const k = LS_OFFLINE_Q_PREFIX + attemptId;
    const list = JSON.parse(localStorage.getItem(k) || '[]');
    localStorage.removeItem(k);
    return Array.isArray(list) ? list : [];
  } catch { return []; }
}

let currentStudentCtx = null; // { student, class }

export function setWideLayout(isWide) {
  app?.classList.toggle('wide', Boolean(isWide));
}

export function renderMinimalLoader(title = 'Quizify', subtitle = 'Loading your private classroom…', foot = 'Private Classroom Assessment Platform') {
  return `
    <div class="qz-loader-min" role="status" aria-live="polite">
      <img src="/favicon.svg" alt="Quizify" class="qz-loader-logo" width="60" height="60">
      <h1 class="qz-loader-title">${esc(title)}</h1>
      <p class="qz-loader-sub">${esc(subtitle)}</p>
      <div class="qz-loader-bar"><div class="qz-loader-bar-fill is-indeterminate"></div></div>
      ${foot ? `<p class="qz-loader-foot">${esc(foot)}</p>` : ''}
    </div>`;
}

export function renderProgressLoader({
  title = 'Opening your workspace',
  subtitle = 'Private Classroom Assessment',
  label = 'Loading…',
  percent = 65,
  steps = [],
} = {}) {
  const pct = Math.max(5, Math.min(100, Number(percent) || 65));
  return `
    <div class="qz-loader-card" role="status" aria-live="polite">
      <div class="qz-loader-card-head">
        <img src="/favicon.svg" alt="Quizify" width="44" height="44">
        <div>
          <h2 style="margin:0;font-size:22px">${esc(title)}</h2>
          <p class="muted small" style="margin:2px 0 0">${esc(subtitle)}</p>
        </div>
      </div>
      <div class="qz-progress-meta">
        <span style="font-weight:700">${esc(label)}</span>
        <span class="muted" style="font-variant-numeric:tabular-nums;font-weight:700">${pct}%</span>
      </div>
      <div class="qz-progress-track"><div style="width:${pct}%"></div></div>
      ${steps.length ? `
        <ul class="qz-step-list">
          ${steps.map((st) => {
            const state = st.state || 'pending';
            const icon = state === 'done' ? 'check_circle' : state === 'active' ? 'progress_activity' : 'radio_button_unchecked';
            const cls = state === 'done' ? 'is-done' : state === 'active' ? 'is-active' : 'is-pending';
            const spin = state === 'active' ? ' qz-spin' : '';
            return `<li class="qz-step-row ${cls}"><span class="material-symbols-outlined${spin}" style="font-size:19px" aria-hidden="true">${icon}</span><span>${esc(st.text)}</span></li>`;
          }).join('')}
        </ul>` : ''}
    </div>`;
}

export function renderSidebarSkeleton({
  kicker = 'Workspace',
  sidebarTitle = 'Quizify',
  sidebarSub = 'Loading…',
  navItems = [],
  activeKey = '',
  headline = 'Loading workspace…',
  subline = 'Fetching the latest data for your classroom.',
  showKpis = true,
  kpiCount = 4,
  cardRows = 4,
} = {}) {
  const kpisHtml = showKpis ? `
    <div class="kpi-grid" style="margin-top:0">
      ${Array.from({ length: kpiCount }).map(() => `
        <div class="skel-kpi">
          <div class="between" style="margin-bottom:12px">
            <span class="skel skel-line" style="width:46%"></span>
            <span class="skel" style="width:24px;height:24px;border-radius:7px"></span>
          </div>
          <span class="skel" style="width:36%;height:26px;margin-bottom:8px"></span>
          <span class="skel skel-line" style="width:65%;height:11px"></span>
        </div>`).join('')}
    </div>` : '';

  const rowsHtml = Array.from({ length: cardRows }).map((_, i) => `
    <div class="skel-table-row">
      <div style="flex:1;min-width:140px">
        <span class="skel skel-line" style="width:${60 + ((i * 11) % 30)}%;margin-bottom:6px"></span>
        <span class="skel skel-line" style="width:42%;height:11px"></span>
      </div>
      <span class="skel skel-pill"></span>
      <span class="skel skel-line" style="width:74px"></span>
    </div>`).join('');

  return `
    <div class="qz-topline" aria-hidden="true"><div class="qz-topline-fill"></div></div>
    <div class="app-shell" role="status" aria-live="polite">
      <aside class="app-sidebar">
        <div class="app-sidebar-head">
          <div class="app-sidebar-kicker">${esc(kicker)}</div>
          <div class="app-sidebar-title">${esc(sidebarTitle)}</div>
          <div class="app-sidebar-sub">${esc(sidebarSub)}</div>
        </div>
        <div class="app-sidebar-nav">
          ${navItems.map((it) => `
            <div class="app-sidebar-link ${it.key === activeKey ? 'active' : ''}" style="cursor:default">
              <span class="app-sidebar-link-main">
                <span class="material-symbols-outlined" aria-hidden="true">${esc(it.icon || 'circle')}</span>
                <span>${esc(it.label)}</span>
              </span>
            </div>`).join('')}
        </div>
      </aside>
      <div class="app-main">
        <div style="margin-bottom:16px">
          <h1 style="margin:0 0 4px">${esc(headline)}</h1>
          <p class="muted small" style="margin:0">${esc(subline)}</p>
        </div>
        ${kpisHtml}
        <div class="card">
          <div class="between" style="margin-bottom:12px">
            <span class="skel skel-title"></span>
            <span class="skel skel-pill"></span>
          </div>
          ${rowsHtml}
        </div>
      </div>
    </div>`;
}

export function renderInlineSkeletonCard(message = 'Loading…', rows = 3) {
  return `
    <div class="card" style="margin-top:14px" role="status" aria-live="polite">
      <div class="between" style="margin-bottom:10px">
        <span class="muted small" style="font-weight:700">${esc(message)}</span>
        <span class="skel skel-pill" style="width:72px"></span>
      </div>
      ${Array.from({ length: rows }).map((_, i) => `
        <div class="skel-table-row">
          <div style="flex:1">
            <span class="skel skel-line" style="width:${54 + ((i * 17) % 35)}%;margin-bottom:6px"></span>
            <span class="skel skel-line" style="width:36%;height:11px"></span>
          </div>
          <span class="skel skel-pill" style="width:84px"></span>
        </div>`).join('')}
    </div>`;
}

export function updateNavBar(routeHash = location.hash || '#/') {
  setWideLayout(false);
  const isTeacher = routeHash.startsWith('#/teacher') || routeHash.startsWith('#/admin');
  const isBoard = routeHash.startsWith('#/leaderboard');
  document.getElementById('navStudent')?.classList.toggle('active', !isTeacher && !isBoard);
  document.getElementById('navLeaderboard')?.classList.toggle('active', isBoard);
  document.getElementById('navTeacher')?.classList.toggle('active', isTeacher);
  const badge = document.getElementById('navUserBadge');
  if (!badge) return;
  if (isTeacher || !currentStudentCtx?.student) {
    badge.innerHTML = '';
    return;
  }
  const nm = currentStudentCtx.student.name || 'Student';
  badge.innerHTML = `<span class="user-pill" title="${esc(nm)} (${esc(currentStudentCtx.class?.class_code || '')})"><span class="user-avatar">${esc(nm.slice(0, 1).toUpperCase())}</span><span>${esc(nm.split(' ')[0])}</span></span>`;
}

// ---------- Client-Side Image Compression (< 300 KB WebP/JPEG) ----------
async function compressImageFile(file) {
  const imgUrl = URL.createObjectURL(file);
  try {
    const img = await new Promise((resolve, reject) => {
      const i = new Image();
      i.onload = () => resolve(i);
      i.onerror = () => reject(new Error('Could not read image file'));
      i.src = imgUrl;
    });
    const maxSide = 1600;
    let w = img.naturalWidth || img.width;
    let h = img.naturalHeight || img.height;
    if (w > maxSide || h > maxSide) {
      if (w >= h) { h = Math.round((h * maxSide) / w); w = maxSide; }
      else { w = Math.round((w * maxSide) / h); h = maxSide; }
    }
    const canvas = document.createElement('canvas');
    canvas.width = w;
    canvas.height = h;
    const ctx = canvas.getContext('2d');
    ctx.fillStyle = '#ffffff';
    ctx.fillRect(0, 0, w, h);
    ctx.drawImage(img, 0, 0, w, h);
    let blob = await new Promise((res) => canvas.toBlob(res, 'image/webp', 0.78));
    if (!blob || blob.size === 0) blob = await new Promise((res) => canvas.toBlob(res, 'image/jpeg', 0.8));
    if (!blob) throw new Error('Image compression failed');
    return blob;
  } finally {
    URL.revokeObjectURL(imgUrl);
  }
}

async function fetchStudentAttachment(attachmentId) {
  return api(`/api/attachments?id=${encodeURIComponent(attachmentId)}`);
}

// ---------- Active Student Quiz Session & Tracking ----------
let S = null;
let trackingAttached = false;
let lessonCleanup = null;
let examTimerInterval = null;
let heartbeatInterval = null;
let audioCtx = null;

function unlockAudio() {
  try {
    const Ctx = window.AudioContext || window.webkitAudioContext;
    if (!Ctx) return null;
    if (!audioCtx) audioCtx = new Ctx();
    if (audioCtx.state === 'suspended') audioCtx.resume().catch(() => {});
    return audioCtx;
  } catch { return null; }
}

function isAlarmMuted() {
  try { return localStorage.getItem('qp_alarm_muted') === '1'; } catch { return false; }
}

function playAlarmBeep(urgent = false, isTimeout = false) {
  if (isAlarmMuted()) return;
  const ctx = unlockAudio();
  if (!ctx) return;
  try {
    const beep = (freq, startOffset, dur, vol = 0.16) => {
      const osc = ctx.createOscillator();
      const gain = ctx.createGain();
      osc.type = 'triangle';
      osc.frequency.setValueAtTime(freq, ctx.currentTime + startOffset);
      gain.gain.setValueAtTime(0.001, ctx.currentTime + startOffset);
      gain.gain.exponentialRampToValueAtTime(vol, ctx.currentTime + startOffset + 0.015);
      gain.gain.exponentialRampToValueAtTime(0.001, ctx.currentTime + startOffset + dur);
      osc.connect(gain);
      gain.connect(ctx.destination);
      osc.start(ctx.currentTime + startOffset);
      osc.stop(ctx.currentTime + startOffset + dur + 0.02);
    };
    if (isTimeout) {
      beep(784, 0, 0.16, 0.22);
      beep(659, 0.18, 0.16, 0.22);
      beep(523, 0.36, 0.28, 0.24);
    } else if (urgent) {
      beep(1046, 0, 0.11, 0.2);
      beep(880, 0.14, 0.11, 0.2);
    } else {
      beep(880, 0, 0.14, 0.15);
    }
  } catch { /* ignore audio errors */ }
}

function computeAlarmThreshold(totalSec, mode) {
  if (totalSec <= 0) return 0;
  if (mode === '10') return Math.min(10, totalSec);
  if (mode === '30') return Math.min(30, totalSec);
  return totalSec > 60 ? 30 : Math.min(10, totalSec);
}

function fmtMMSS(sec) {
  const s = Math.max(0, Math.floor(sec));
  const m = Math.floor(s / 60);
  const r = s % 60;
  return `${String(m).padStart(2, '0')}:${String(r).padStart(2, '0')}`;
}

function stopLessonTimer() { if (lessonCleanup) { lessonCleanup(); lessonCleanup = null; } }
function stopExamTimer() { if (examTimerInterval) { clearInterval(examTimerInterval); examTimerInterval = null; } }
function stopHeartbeat() { if (heartbeatInterval) { clearInterval(heartbeatInterval); heartbeatInterval = null; } }

function makeEventId() { return `${Date.now()}-${Math.random().toString(36).slice(2, 7)}`; }
function currentSectionLabel() {
  if (!S || S.activeTopicIndex == null) return 'Sections Hub';
  return S.exam?.topics?.[S.activeTopicIndex]?.title || 'Test';
}
function getElapsedSeconds() {
  if (!S) return 0;
  const base = S.accumulatedSeconds || 0;
  const active = S.sessionOpenedAt ? Math.round((Date.now() - S.sessionOpenedAt) / 1000) : 0;
  return base + Math.max(0, active);
}
function syncClock() {
  if (!S) return;
  S.accumulatedSeconds = getElapsedSeconds();
  S.sessionOpenedAt = Date.now();
}

function sendBeaconActivity(payload) {
  try {
    const blob = new Blob([JSON.stringify(payload)], { type: 'application/json' });
    if (navigator.sendBeacon && navigator.sendBeacon('/api/quiz', blob)) return true;
    fetch('/api/quiz', { method: 'POST', credentials: 'same-origin', headers: { 'content-type': 'application/json' }, body: JSON.stringify(payload), keepalive: true }).catch(() => {});
    return true;
  } catch { return false; }
}

async function flushOfflineQueue(attemptId) {
  const queued = popOfflineEvents(attemptId);
  if (!queued.length) return;
  try {
    await post('/api/quiz', { action: 'trackEvent', attemptId, events: queued, durationSeconds: getElapsedSeconds() });
  } catch {
    queued.forEach((ev) => pushOfflineEvent(attemptId, ev));
  }
}

let draftSyncTimer = null;
function persistDraftsLocally() {
  if (!S?.attemptId) return;
  saveLocalDrafts(S.attemptId, { answers: S.drafts || {}, lessons: S.lessonState || null, updatedAt: Date.now() });
}
async function saveProgressNow() {
  if (!S?.attemptId || S.status !== 'in_progress') return;
  if (draftSyncTimer) { clearTimeout(draftSyncTimer); draftSyncTimer = null; }
  persistDraftsLocally();
  if (!navigator.onLine) return;
  try {
    await post('/api/quiz', {
      action: 'saveProgress',
      attemptId: S.attemptId,
      lessons: buildLessonsPayload(),
      drafts: S.drafts || {},
      durationSeconds: getElapsedSeconds(),
    });
  } catch { /* offline or retry later */ }
}
function queueProgressSync() {
  persistDraftsLocally();
  if (draftSyncTimer) clearTimeout(draftSyncTimer);
  draftSyncTimer = setTimeout(() => { saveProgressNow(); }, 1200);
}

function attachTracking() {
  if (trackingAttached || !S || S.status !== 'in_progress') return;
  trackingAttached = true;

  const isTouch = window.matchMedia && window.matchMedia('(pointer: coarse)').matches;
  let blurTimer = null;
  let closingInProgress = false;

  const dispatchEvent = (payload) => {
    if (!navigator.onLine) {
      if (payload.event) pushOfflineEvent(S.attemptId, payload.event);
      return;
    }
    sendBeaconActivity(payload);
  };

  const recordLeave = (source) => {
    if (closingInProgress || !S || S.status !== 'in_progress' || S.pendingAway) return;
    const nowIso = new Date().toISOString();
    const id = makeEventId();
    const sectionTitle = currentSectionLabel();
    const ev = { id, at: nowIso, type: source === 'window_blur' ? 'window_blur' : 'tab_switch', sectionTitle, source };
    S.pendingAway = { id, ts: Date.now(), sectionTitle, at: nowIso };
    S.tabSwitchCount = (S.tabSwitchCount || 0) + 1;
    saveLocalAttemptMeta(S.attemptId, {
      ...(loadLocalAttemptMeta(S.attemptId) || {}),
      pendingAway: S.pendingAway,
      closedCleanly: false,
      hasVisited: true,
      lastSection: sectionTitle,
    });
    dispatchEvent({ action: 'trackEvent', attemptId: S.attemptId, event: ev, durationSeconds: getElapsedSeconds() });
  };

  const recordReturn = () => {
    if (blurTimer) { clearTimeout(blurTimer); blurTimer = null; }
    if (closingInProgress || !S || S.status !== 'in_progress' || !S.pendingAway) return;
    const away = S.pendingAway;
    S.pendingAway = null;
    const awaySeconds = Math.max(1, Math.round((Date.now() - away.ts) / 1000));
    saveLocalAttemptMeta(S.attemptId, {
      ...(loadLocalAttemptMeta(S.attemptId) || {}),
      pendingAway: null,
      closedCleanly: false,
      hasVisited: true,
    });
    dispatchEvent({ action: 'trackEvent', attemptId: S.attemptId, type: 'return', eventId: away.id, awaySeconds, durationSeconds: getElapsedSeconds() });

    updateLiveTrackingBanner();
    const limit = S.exam?.settings?.tabSwitchLimit ?? 3;
    if (S.activeView === 'test' || S.activeView === 'lesson') {
      if (S.exam?.settings?.autoSubmitOnSwitch && S.tabSwitchCount >= limit) {
        finishExam(true, 'tab_switch_limit');
      } else {
        showSwitchWarning(limit, awaySeconds);
      }
    }
  };

  const onVis = () => {
    if (closingInProgress) return;
    if (document.visibilityState === 'hidden') recordLeave('visibility');
    else if (document.visibilityState === 'visible') recordReturn();
  };
  const onPageHide = () => {
    if (closingInProgress || !S || S.status !== 'in_progress') return;
    closingInProgress = true;
    if (blurTimer) { clearTimeout(blurTimer); blurTimer = null; }
    syncClock();
    persistDraftsLocally();
    const nowIso = new Date().toISOString();
    let replaceEventId = null;
    let closeId = makeEventId();
    if (S.pendingAway && (Date.now() - S.pendingAway.ts) < 1500) {
      replaceEventId = S.pendingAway.id;
      closeId = S.pendingAway.id;
      S.tabSwitchCount = Math.max(0, (S.tabSwitchCount || 1) - 1);
    }
    S.pendingAway = null;
    S.siteCloseCount = (S.siteCloseCount || 0) + 1;
    const secLabel = currentSectionLabel();
    saveLocalAttemptMeta(S.attemptId, {
      pendingAway: null,
      closedCleanly: true,
      closedPendingAck: true,
      hasVisited: true,
      lastCloseId: closeId,
      lastClosedAt: nowIso,
      lastSection: secLabel,
    });
    if (navigator.onLine) {
      sendBeaconActivity({
        action: 'saveProgress',
        attemptId: S.attemptId,
        lessons: buildLessonsPayload(),
        drafts: S.drafts || {},
        durationSeconds: getElapsedSeconds(),
      });
    }
    dispatchEvent({
      action: 'trackEvent',
      attemptId: S.attemptId,
      replaceEventId,
      event: { id: closeId, at: nowIso, type: 'site_close', source: 'pagehide', sectionTitle: secLabel },
      durationSeconds: getElapsedSeconds(),
    });
  };
  const onPageShow = () => {
    if (!closingInProgress || !S || S.status !== 'in_progress') return;
    closingInProgress = false;
    S.pendingAway = null;
    saveLocalAttemptMeta(S.attemptId, {
      pendingAway: null,
      closedCleanly: false,
      closedPendingAck: false,
      hasVisited: true,
    });
    updateLiveTrackingBanner();
    showCloseWarning(S.siteCloseCount, Object.keys(S.drafts || {}).length > 0 || Object.values(S.sections || {}).some((x) => Object.keys(x.checked).length > 0));
  };
  const onBlur = () => {
    if (isTouch || closingInProgress) return;
    if (blurTimer) clearTimeout(blurTimer);
    blurTimer = setTimeout(() => {
      if (!closingInProgress && !document.hasFocus() && document.visibilityState === 'visible') recordLeave('window_blur');
    }, 240);
  };
  const onFocus = () => { if (!isTouch && !closingInProgress) recordReturn(); };
  const onOnline = () => { if (S?.attemptId) { flushOfflineQueue(S.attemptId); saveProgressNow(); } };

  document.addEventListener('visibilitychange', onVis);
  window.addEventListener('pagehide', onPageHide);
  window.addEventListener('pageshow', onPageShow);
  window.addEventListener('blur', onBlur);
  window.addEventListener('focus', onFocus);
  window.addEventListener('online', onOnline);

  heartbeatInterval = setInterval(() => {
    if (!S || S.status !== 'in_progress' || document.visibilityState !== 'visible') return;
    if (!navigator.onLine) return;
    post('/api/quiz', { action: 'heartbeat', attemptId: S.attemptId, durationSeconds: getElapsedSeconds(), isHeartbeat: true }).catch(() => {});
  }, 25000);

  S._detach = () => {
    if (blurTimer) clearTimeout(blurTimer);
    if (draftSyncTimer) { clearTimeout(draftSyncTimer); draftSyncTimer = null; }
    stopHeartbeat();
    document.removeEventListener('visibilitychange', onVis);
    window.removeEventListener('pagehide', onPageHide);
    window.removeEventListener('pageshow', onPageShow);
    window.removeEventListener('blur', onBlur);
    window.removeEventListener('focus', onFocus);
    window.removeEventListener('online', onOnline);
    trackingAttached = false;
  };
}

function detachTracking() {
  if (S?._detach) { S._detach(); S._detach = null; }
  stopHeartbeat();
}

function updateLiveTrackingBanner() {
  const el = document.getElementById('liveTrackBanner');
  if (!el || !S) return;
  el.innerHTML = `
    <span class="pill neutral">🕒 Started: ${esc(fmtDateTime(S.startedAt))}</span>
    <span class="pill ${S.lastCheckedAt ? 'ok' : 'neutral'}">${S.lastCheckedAt ? `✓ Saved: ${esc(fmtDateTime(S.lastCheckedAt))}` : '⏳ Not saved yet'}</span>
    <span class="pill ${S.tabSwitchCount > 0 ? 'warn' : 'neutral'}">👀 Tabs: ${S.tabSwitchCount || 0}</span>
    ${S.siteCloseCount ? `<span class="pill bad">🚪 Closes: ${S.siteCloseCount}</span>` : ''}
    <span class="pill ${navigator.onLine ? 'neutral' : 'warn'}">${navigator.onLine ? '🟢 Live' : '🟠 Offline (queued)'}</span>`;
}

function showSwitchWarning(limit, awaySeconds) {
  document.querySelectorAll('.modal.switch-modal').forEach((m) => m.remove());
  const m = document.createElement('div');
  m.className = 'modal switch-modal';
  m.innerHTML = `
    <div class="card">
      <h2 style="margin-top:0">⚠️ Tab / App Switch Recorded (${S.tabSwitchCount})</h2>
      <p>You were away for <b>${awaySeconds}s</b>. Tab switches and exits are logged for your teacher.</p>
      ${S.exam?.settings?.autoSubmitOnSwitch ? `<p class="warnbox">After ${limit} switches this test auto-submits.</p>` : ''}
      <button class="btn" id="warnOkBtn">Back to test</button>
    </div>`;
  document.body.appendChild(m);
  m.querySelector('#warnOkBtn').onclick = () => m.remove();
}

function showCloseWarning(closeCount, hasSavedWork = false) {
  document.querySelectorAll('.modal.close-modal').forEach((m) => m.remove());
  const m = document.createElement('div');
  m.className = 'modal close-modal';
  m.innerHTML = `
    <div class="card">
      <h2 style="margin-top:0">🚪 Tab / Browser Close Recorded (${closeCount || 1})</h2>
      <p>Closing and reopening the test tab or browser window is logged for your teacher.</p>
      ${hasSavedWork ? '<div class="feedback ok" style="margin:0 0 12px">✓ Your saved answers and concept progress have been restored.</div>' : ''}
      <button class="btn" id="closeWarnOkBtn">Continue Test</button>
    </div>`;
  document.body.appendChild(m);
  m.querySelector('#closeWarnOkBtn').onclick = () => m.remove();
}

// ---------- Entry, Class Code Discovery & Student Login ----------
async function viewHome() {
  stopLessonTimer(); stopExamTimer(); detachTracking();
  updateNavBar('#/');
  app.innerHTML = renderMinimalLoader('Quizify', 'Checking your private class session…');
  try {
    const dash = await api('/api/student?action=dashboard');
    currentStudentCtx = { student: dash.student, class: dash.class };
    updateNavBar('#/');
    await handlePendingLegacyRedirect();
    renderClassDashboard(dash);
    return;
  } catch {
    currentStudentCtx = null;
    updateNavBar('#/');
  }

  const recent = readRecentClasses();
  const pendingLegacy = sessionStorage.getItem(LS_PENDING_LEGACY);

  app.innerHTML = `
    ${pendingLegacy ? `<div class="warnbox">🔒 Tests are now organized inside private classes. Enter your Class Code &amp; log in to open <code>${esc(pendingLegacy)}</code>.</div>` : ''}

    <section class="qz-hero">
      <div>
        <p class="qz-kicker">Private Classroom Assessments</p>
        <h1 class="qz-hero-title">Calm, private quizzes for real classrooms.</h1>
        <p class="qz-hero-sub">
          Teachers build and assign tests in under two minutes. Students join with a 6-character Class Code on any phone—no cluttered feeds, no public profiles, and automatic progress saving.
        </p>
        <div class="row" style="gap:12px">
          <a href="#/teacher" class="btn lg">Create a Teacher Workspace</a>
          <button type="button" id="focusCodeBtn" class="btn lg ghost">Enter Class Code</button>
        </div>
        <div class="qz-checks">
          <span class="qz-check-item"><span class="material-symbols-outlined" aria-hidden="true">check_circle</span> Autosaves every 25s</span>
          <span class="qz-check-item"><span class="material-symbols-outlined" aria-hidden="true">check_circle</span> Mobile-first for students</span>
          <span class="qz-check-item"><span class="material-symbols-outlined" aria-hidden="true">check_circle</span> Tab-switch &amp; integrity logs</span>
        </div>
      </div>

      <div class="qz-stationery-card" id="joinCard">
        <div class="qz-card-top">
          <span class="small" style="font-weight:700">Quick Student Entry</span>
          <span class="code-pill">6-CHAR CODE</span>
        </div>
        <div>
          <h3 style="margin:0 0 2px">Join your private class</h3>
          <p class="muted small" style="margin:0">No email required · Name or Roll No + Teacher password</p>
        </div>
        <div class="qz-inner-box">
          <div class="between">
            <span class="small" style="font-weight:700">Private Classroom Integrity</span>
            <span class="chip ok">Autosaved</span>
          </div>
          <p class="muted small" style="margin:6px 0 0">Rosters, scores, and class leaderboards remain hidden until verified.</p>
        </div>
        <div>
          <label class="field-label" for="classCodeInp">Enter Class Code</label>
          <div class="row" style="gap:8px;flex-wrap:nowrap">
            <input type="text" id="classCodeInp" placeholder="e.g. M10A4K" style="margin:0;text-transform:uppercase;letter-spacing:0.1em;font-family:'Source Code Pro',monospace;font-weight:700;font-size:15px">
            <button class="btn" id="enterCodeBtn" type="button" style="white-space:nowrap">Join →</button>
          </div>
          <div id="codeErr" style="margin-top:6px"></div>
        </div>
        ${recent.length ? `
          <div style="padding-top:8px;border-top:1px solid var(--line-soft)">
            <div class="small muted" style="font-weight:700;margin-bottom:6px">Recent Classes on This Device</div>
            <div style="display:flex;flex-direction:column;gap:6px">
              ${recent.map((r) => `
                <a href="#/c/${encodeURIComponent(r.classCode)}" class="btn sm ghost" style="justify-content:space-between">
                  <span><b>${esc(r.name)}</b> <span class="muted small">(${esc(r.teacherName)})</span></span>
                  <span class="code-pill">${esc(r.classCode)}</span>
                </a>`).join('')}
            </div>
          </div>` : ''}
      </div>
    </section>

    <section class="qz-band">
      <div style="max-width:560px">
        <h2>How it works in three steps</h2>
        <p class="muted" style="margin:0">Designed so teachers spend time teaching and students stay focused on the test.</p>
      </div>
      <div class="qz-step-grid">
        <article class="card" style="margin:0">
          <span class="material-symbols-outlined" style="font-size:28px;color:var(--brand);margin-bottom:8px" aria-hidden="true">folder_shared</span>
          <h3>1. Create a private class</h3>
          <p class="muted" style="margin:0">Set up your class in seconds, import your student roster, and get a unique 6-character Class Code.</p>
        </article>
        <article class="card" style="margin:0">
          <span class="material-symbols-outlined" style="font-size:28px;color:var(--brand);margin-bottom:8px" aria-hidden="true">edit_note</span>
          <h3>2. Build &amp; assign a quiz</h3>
          <p class="muted" style="margin:0">Add multiple-choice, fill-in-the-blanks, short-answer, or photo-upload questions from scratch or your Question Bank.</p>
        </article>
        <article class="card" style="margin:0">
          <span class="material-symbols-outlined" style="font-size:28px;color:var(--brand);margin-bottom:8px" aria-hidden="true">fact_check</span>
          <h3>3. Grade with full context</h3>
          <p class="muted" style="margin:0">Auto-grade objective questions, mark written work inline, and review tab-switch timelines before publishing scores.</p>
        </article>
      </div>
    </section>

    <section class="qz-role-grid">
      <article class="card" style="margin:0;display:flex;flex-direction:column;justify-content:space-between;gap:16px">
        <div>
          <div class="row" style="color:var(--brand);margin-bottom:8px">
            <span class="material-symbols-outlined" aria-hidden="true">school</span>
            <span class="small" style="font-weight:700">Teacher Workspace</span>
          </div>
          <h2>Built for fast authoring and calm marking</h2>
          <ul style="padding-left:18px;margin:10px 0 0;color:var(--muted);line-height:1.8">
            <li>Reusable Question Bank tagged by subject, topic, and language</li>
            <li>Bulk student roster import and one-click Class Code rotation</li>
            <li>Live marking queue with browser activity &amp; 25s heartbeat logs</li>
          </ul>
        </div>
        <div><a href="#/teacher" class="btn lg">Open Teacher Panel →</a></div>
      </article>

      <article class="card" style="margin:0;display:flex;flex-direction:column;justify-content:space-between;gap:16px">
        <div>
          <div class="row" style="color:var(--secondary);margin-bottom:8px">
            <span class="material-symbols-outlined" aria-hidden="true">smartphone</span>
            <span class="small" style="font-weight:700">Student Portal</span>
          </div>
          <h2>Distraction-free testing on any phone</h2>
          <ul style="padding-left:18px;margin:10px 0 0;color:var(--muted);line-height:1.8">
            <li>Join in two taps with a 6-character Class Code or invite link</li>
            <li>Offline-resilient autosave and compressed handwritten photo uploads</li>
            <li>Clear question-by-question review once your teacher finalizes marks</li>
          </ul>
        </div>
        <div><button type="button" id="scrollToJoinBtn" class="btn lg ghost">Join a Class →</button></div>
      </article>
    </section>

    <section class="qz-faq-grid">
      <div>
        <h2>Trusted by private tutors &amp; schools</h2>
        <blockquote class="qz-quote">
          <p style="margin:0 0 10px">“As a home tutor, having students read concepts first, save progress every few questions, and upload handwritten work makes every test effortless. Tab tracking and per-question review save me hours every week.”</p>
          <footer class="small" style="font-weight:700">— Hussain Durrani, Home Tutor</footer>
        </blockquote>
      </div>
      <div>
        <h2 style="margin-bottom:12px">Frequently asked questions</h2>
        <div class="qz-faq-list">
          <div class="qz-faq-item">
            <h3 style="font-size:16px;margin-bottom:4px">Do students need to create a personal email account?</h3>
            <p class="muted" style="margin:0">No. Teachers add students to a private class roster and share a 6-character Class Code.</p>
          </div>
          <div class="qz-faq-item">
            <h3 style="font-size:16px;margin-bottom:4px">What happens if a student’s connection drops mid-quiz?</h3>
            <p class="muted" style="margin:0">Answers and activity events queue locally and sync automatically when the connection returns.</p>
          </div>
          <div class="qz-faq-item">
            <h3 style="font-size:16px;margin-bottom:4px">Are scores public?</h3>
            <p class="muted" style="margin:0">Never. Class leaderboards are private to logged-in classmates and can be toggled off per class.</p>
          </div>
        </div>
      </div>
    </section>`;

  const focusCode = () => {
    const inp = document.getElementById('classCodeInp');
    inp?.scrollIntoView({ behavior: 'smooth', block: 'center' });
    inp?.focus();
  };
  document.getElementById('focusCodeBtn')?.addEventListener('click', focusCode);
  document.getElementById('scrollToJoinBtn')?.addEventListener('click', focusCode);

  const go = async () => {
    const code = document.getElementById('classCodeInp').value.trim().toUpperCase();
    const err = document.getElementById('codeErr');
    err.innerHTML = '';
    if (!code) { err.innerHTML = '<div class="feedback bad">Enter a Class Code.</div>'; return; }
    try {
      await api(`/api/student?action=lookup&code=${encodeURIComponent(code)}`);
      location.hash = `#/c/${encodeURIComponent(code)}`;
    } catch (e) {
      err.innerHTML = `<div class="feedback bad">${esc(e.message)}</div>`;
    }
  };
  document.getElementById('enterCodeBtn').onclick = go;
  document.getElementById('classCodeInp').onkeydown = (ev) => { if (ev.key === 'Enter') go(); };
}

async function handlePendingLegacyRedirect() {
  const slug = sessionStorage.getItem(LS_PENDING_LEGACY);
  if (!slug) return false;
  sessionStorage.removeItem(LS_PENDING_LEGACY);
  try {
    const r = await api(`/api/student?action=legacyLookup&slug=${encodeURIComponent(slug)}`);
    if (r?.assignmentId) {
      location.hash = `#/test/${encodeURIComponent(r.assignmentId)}`;
      return true;
    }
  } catch { /* show dashboard with notice */ }
  return false;
}

async function viewClassLogin(code) {
  stopLessonTimer(); stopExamTimer(); detachTracking();
  updateNavBar('#/c/' + code);
  app.innerHTML = renderMinimalLoader('Checking Class Code…', `Looking up ${code.toUpperCase()} in private classrooms`);
  let cls;
  try {
    cls = (await api(`/api/student?action=lookup&code=${encodeURIComponent(code)}`)).class;
  } catch (e) {
    app.innerHTML = `
      <div class="card" style="max-width:460px;margin:24px auto">
        <h2>Class not found</h2>
        <p class="muted">${esc(e.message)}</p>
        <a class="btn" href="#/">Enter a different Class Code</a>
      </div>`;
    return;
  }

  const recent = readRecentClasses().find((r) => r.classCode === cls.class_code);
  app.innerHTML = `
    <div class="card" style="max-width:460px;margin:20px auto">
      <div class="between" style="margin-bottom:8px">
        <span class="code-pill">${esc(cls.class_code)}</span>
        <a href="#/" class="small muted">Change class</a>
      </div>
      <h1 style="margin:6px 0 2px">${esc(cls.name)}</h1>
      <p class="muted small" style="margin-top:0">Teacher: <b>${esc(cls.teacher_name)}</b>${cls.subject ? ` · ${esc(cls.subject)}` : ''}</p>
      <hr style="border:none;border-top:1px solid var(--line);margin:14px 0">
      <label class="field-label" for="stuIdent">Your Name or Roll No *</label>
      <input type="text" id="stuIdent" value="${esc(recent?.lastIdentifier || '')}" placeholder="e.g. Ayesha or 104" autofocus>
      <label class="field-label" for="stuPass">Password *</label>
      <input type="password" id="stuPass" placeholder="Password given by your teacher">
      <div id="stuLoginErr"></div>
      <button class="btn lg full" id="stuLoginBtn">Log in to Class →</button>
    </div>`;

  const submit = async () => {
    const identifier = document.getElementById('stuIdent').value.trim();
    const password = document.getElementById('stuPass').value;
    const err = document.getElementById('stuLoginErr');
    const btn = document.getElementById('stuLoginBtn');
    err.innerHTML = '';
    btn.disabled = true;
    try {
      const res = await post('/api/student', { action: 'login', classCode: cls.class_code, identifier, password });
      currentStudentCtx = { student: res.student, class: res.class };
      saveRecentClass(res.class, identifier);
      if (await handlePendingLegacyRedirect()) return;
      location.hash = '#/class';
    } catch (e) {
      btn.disabled = false;
      err.innerHTML = `<div class="feedback bad">${esc(e.message)}</div>`;
    }
  };
  document.getElementById('stuLoginBtn').onclick = submit;
  document.getElementById('stuPass').onkeydown = (ev) => { if (ev.key === 'Enter') submit(); };
}

async function viewClassDashboard(initialTab = 'tests') {
  stopLessonTimer(); stopExamTimer(); detachTracking();
  updateNavBar('#/class');
  setWideLayout(true);
  app.innerHTML = renderSidebarSkeleton({
    kicker: 'Student Portal',
    sidebarTitle: currentStudentCtx?.class?.name || 'Your Classroom',
    sidebarSub: currentStudentCtx?.student?.name ? `Student: ${currentStudentCtx.student.name}` : 'Private Classroom',
    navItems: [
      { key: 'tests', icon: 'assignment', label: 'Assigned Tests' },
      { key: 'results', icon: 'fact_check', label: 'My Results' },
      { key: 'leaderboard', icon: 'emoji_events', label: 'Class Leaderboard' },
    ],
    activeKey: initialTab,
    headline: 'Loading your classroom…',
    subline: 'Fetching assigned tests, saved progress, and latest teacher marks.',
    showKpis: false,
    cardRows: 4,
  });
  try {
    const dash = await api('/api/student?action=dashboard');
    currentStudentCtx = { student: dash.student, class: dash.class };
    updateNavBar('#/class');
    renderClassDashboard(dash, initialTab);
  } catch {
    currentStudentCtx = null;
    location.hash = '#/';
  }
}

function renderClassDashboard(dash, activeSideTab = 'tests') {
  setWideLayout(true);
  const cls = dash.class;
  const stu = dash.student;
  const assigns = dash.assignments || [];
  const results = (dash.recent_attempts || []).filter((r) => r.status === 'completed');

  const draw = (tab = activeSideTab) => {
    const testsHtml = `
      <div class="between" style="margin-bottom:12px">
        <h2 style="margin:0">Assigned Tests (${assigns.length})</h2>
        ${assigns.some((a) => a.latest_attempt?.status === 'in_progress') ? '<span class="chip warn">● Unfinished test saved on device</span>' : ''}
      </div>
      ${assigns.length ? `
        <div class="grid-2">
          ${assigns.map((a) => {
            const la = a.latest_attempt;
            const isProg = la?.status === 'in_progress';
            return `
              <article class="exam-card">
                <div>
                  <div class="exam-card-head">
                    <div class="chips" style="margin:0">
                      ${a.subject ? `<span class="chip">${esc(a.subject)}</span>` : ''}
                      ${a.grade ? `<span class="chip neutral">${esc(a.grade)}</span>` : ''}
                    </div>
                    <span class="chip ${a.feedback_mode === 'instant' ? 'mode-practice' : 'mode-test'}">${a.feedback_mode === 'instant' ? 'Practice' : 'Exam'}</span>
                  </div>
                  <h2 class="exam-card-title">${esc(a.title)}</h2>
                  <p class="exam-card-desc">${esc(a.description || '')}</p>
                </div>
                <div>
                  <div class="exam-card-meta">
                    <span>📖 ${a.topic_count} sections</span>
                    <span>❓ ${a.question_count} questions (${a.total_marks} marks)</span>
                    ${a.due_at ? `<span>📅 Due ${esc(fmtDateTime(a.due_at))}</span>` : ''}
                  </div>
                  ${isProg ? `
                    <div class="progress-text">In progress: ${la.answered_count}/${la.total_questions} answered${(la.tab_switch_count || la.site_close_count) ? ` · 👀 ${la.tab_switch_count || 0} tabs · 🚪 ${la.site_close_count || 0} closes` : ''}</div>
                    <div class="progress-bar"><div class="progress-fill" style="width:${Math.round((la.answered_count / Math.max(1, la.total_questions)) * 100)}%"></div></div>
                  ` : la?.status === 'completed' ? `
                    <div class="small muted" style="margin-bottom:8px">Last attempt: <b>${la.score}/${la.total_marks}</b> (${la.percent}%)${la.pending_review_count ? ` · ⏳ ${la.pending_review_count} awaiting teacher` : ''}</div>
                  ` : ''}
                  <div class="exam-card-actions">
                    <a class="btn" href="#/test/${esc(a.assignment_id)}" style="flex:1">${isProg ? 'Resume Test →' : 'Start Test →'}</a>
                    ${la?.status === 'completed' ? `<a class="btn ghost sm" href="#/result/${esc(la.id)}">View Result</a>` : ''}
                  </div>
                </div>
              </article>`;
          }).join('')}
        </div>` : '<div class="card muted">No tests have been assigned to this class yet.</div>'}`;

    const resultsHtml = `
      <div class="card" style="margin-top:0">
        <h2 style="margin-top:0">My Submitted Results &amp; Teacher Marks (${results.length})</h2>
        ${results.length ? `
          <div class="grid-2">
            ${results.map((r) => `
              <a class="btn ghost" href="#/result/${esc(r.id)}" style="justify-content:space-between;padding:12px 14px;border:1px solid var(--line)">
                <span style="text-align:left"><b>${esc(r.title)}</b><br><span class="muted small">Attempt #${r.attempt_number} · ${esc(fmtDateTime(r.finished_at))}</span></span>
                <span><b>${r.score}/${r.total_marks}</b> ${r.pending_review_count ? '<span class="chip warn">⏳ Pending</span>' : '<span class="chip ok">✓ Marked</span>'}</span>
              </a>`).join('')}
          </div>` : '<p class="muted small" style="margin:0">You have not completed any tests in this class yet.</p>'}
      </div>`;

    app.innerHTML = `
      <div class="app-shell">
        <aside class="app-sidebar">
          <div class="app-sidebar-head">
            <div class="app-sidebar-kicker">Student Portal</div>
            <div class="app-sidebar-title">${esc(cls.name)}</div>
            <div class="app-sidebar-sub">${esc(stu.name)}${stu.roll_no ? ` · #${esc(stu.roll_no)}` : ''}</div>
          </div>
          <nav class="app-sidebar-nav" aria-label="Classroom sections">
            <button type="button" class="app-sidebar-link ${tab === 'tests' ? 'active' : ''}" data-stu-tab="tests">
              <span class="app-sidebar-link-main">
                <span class="material-symbols-outlined" aria-hidden="true">assignment</span>
                <span>Assigned Tests</span>
              </span>
              <span class="app-sidebar-badge">${assigns.length}</span>
            </button>
            <button type="button" class="app-sidebar-link ${tab === 'results' ? 'active' : ''}" data-stu-tab="results">
              <span class="app-sidebar-link-main">
                <span class="material-symbols-outlined" aria-hidden="true">fact_check</span>
                <span>My Results</span>
              </span>
              <span class="app-sidebar-badge">${results.length}</span>
            </button>
            ${cls.show_leaderboard ? `
              <a class="app-sidebar-link" href="#/leaderboard">
                <span class="app-sidebar-link-main">
                  <span class="material-symbols-outlined" aria-hidden="true">emoji_events</span>
                  <span>Leaderboard</span>
                </span>
              </a>` : ''}
          </nav>
          <div class="app-sidebar-foot">
            <button type="button" class="btn sm ghost full" id="stuLogoutBtn">Switch Class / Log out</button>
          </div>
        </aside>

        <div class="app-main">
          <div class="class-banner">
            <div class="between" style="flex-wrap:wrap;gap:10px">
              <div>
                <div class="chips" style="margin:0 0 6px">
                  <span class="code-pill">${esc(cls.class_code)}</span>
                  <span class="chip">👤 ${esc(stu.name)}${stu.roll_no ? ` (${esc(stu.roll_no)})` : ''}</span>
                </div>
                <h1 style="margin:0">${esc(cls.name)}</h1>
                <p class="muted small" style="margin:4px 0 0">Teacher: <b>${esc(cls.teacher_name)}</b></p>
              </div>
              ${cls.show_leaderboard ? '<a class="btn secondary sm" href="#/leaderboard">🏆 Class Leaderboard</a>' : ''}
            </div>
          </div>
          ${tab === 'results' ? resultsHtml : testsHtml}
        </div>
      </div>`;

    app.querySelectorAll('[data-stu-tab]').forEach((b) => {
      b.onclick = () => draw(b.dataset.stuTab);
    });
    document.getElementById('stuLogoutBtn').onclick = async () => {
      await post('/api/student', { action: 'logout' });
      currentStudentCtx = null;
      location.hash = '#/';
    };
  };

  draw(activeSideTab);
}

// ---------- Test Runner ----------
async function viewTestRunner(assignmentId) {
  stopLessonTimer(); stopExamTimer(); detachTracking();
  updateNavBar('#/test/' + assignmentId);
  app.innerHTML = renderProgressLoader({
    title: 'Preparing your test',
    subtitle: 'Private Classroom Assessment',
    label: 'Loading sections & saved answers…',
    percent: 62,
    steps: [
      { state: 'done', text: 'Class session verified' },
      { state: 'active', text: 'Fetching questions & saved progress…' },
      { state: 'pending', text: 'Syncing activity & batch timers' },
    ],
  });

  let bundle;
  try {
    bundle = await api(`/api/quiz?action=bundle&assignmentId=${encodeURIComponent(assignmentId)}`);
  } catch (e) {
    if (e?.status === 401) { location.hash = '#/'; return; }
    app.innerHTML = `<div class="card"><h2>Could not load test</h2><p class="muted">${esc(e.message)}</p><a class="btn" href="#/">Back</a></div>`;
    return;
  }

  const exam = bundle.exam;
  const attachMode = bundle.attachmentMode || 'disabled_prod';
  let att = bundle.attempt;
  if (!att) {
    const started = await post('/api/quiz', { action: 'start', assignmentId });
    att = { ...started.attempt, answers: [], attachments: [], lessons: [], perTopic: [], activityLogs: [] };
  }

  const localDraftBundle = loadLocalDrafts(att.id);
  const sections = {};
  const lessonState = {};
  (exam.topics || []).forEach((t, ti) => {
    sections[ti] = { checked: {}, attachments: {} };
    const serverL = (att.lessons || []).find((l) => l.topicIndex === ti || l.topicId === t.id);
    const localL = localDraftBundle.lessons?.[ti];
    const baseL = { topicIndex: ti, topicId: t.id, title: t.title, seconds: 0, scrolledToEnd: false, quickCheckPassed: !(t.quickCheck?.length) };
    lessonState[ti] = {
      ...baseL,
      ...(serverL || {}),
      ...(localL || {}),
      quickCheckPassed: Boolean(serverL?.quickCheckPassed || localL?.quickCheckPassed || !(t.quickCheck?.length)),
      scrolledToEnd: Boolean(serverL?.scrolledToEnd || localL?.scrolledToEnd),
    };
  });
  (att.answers || []).forEach((a) => {
    if (sections[a.topicIndex]) sections[a.topicIndex].checked[a.questionIndex] = a;
  });
  (att.attachments || []).forEach((ia) => {
    if (sections[ia.sectionIndex] && !sections[ia.sectionIndex].attachments[ia.questionIndex]) {
      sections[ia.sectionIndex].attachments[ia.questionIndex] = ia;
    }
  });

  const mergedDrafts = { ...(att.drafts && typeof att.drafts === 'object' ? att.drafts : {}), ...(localDraftBundle.answers || {}) };
  for (const key of Object.keys(mergedDrafts)) {
    const [tiStr, qiStr] = key.split(':');
    if (sections[Number(tiStr)]?.checked[Number(qiStr)]) delete mergedDrafts[key];
  }

  const localMeta = loadLocalAttemptMeta(att.id);
  S = {
    assignmentId,
    exam,
    attachMode,
    attemptId: att.id,
    attemptNumber: att.attemptNumber || 1,
    status: 'in_progress',
    startedAt: att.startedAt || new Date().toISOString(),
    lastCheckedAt: att.lastCheckedAt || null,
    accumulatedSeconds: att.durationSeconds || 0,
    sessionOpenedAt: Date.now(),
    tabSwitchCount: att.tabSwitchCount || 0,
    siteCloseCount: att.siteCloseCount || 0,
    pendingAway: null,
    sections,
    lessonState,
    drafts: mergedDrafts,
    activeView: 'hub',
    activeTopicIndex: null,
  };

  // Detect tab/browser close & reopen reliably (handles both fast close & OS kill)
  const aliveKey = 'qp_alive_' + S.attemptId;
  let reopenedAfterClose = false;
  if (!sessionStorage.getItem(aliveKey) && localMeta?.hasVisited) {
    const alreadyInDb = Boolean(localMeta.lastCloseId && (att.activityLogs || []).some((l) => l.id === localMeta.lastCloseId));
    if (!alreadyInDb) {
      const closeEv = {
        id: localMeta.lastCloseId || makeEventId(),
        at: localMeta.lastClosedAt || new Date().toISOString(),
        type: 'site_close',
        source: localMeta.closedCleanly ? 'pagehide_recovered' : 'reopen_after_kill',
        sectionTitle: localMeta.lastSection || localMeta.pendingAway?.sectionTitle || 'Resumed',
      };
      S.siteCloseCount += 1;
      post('/api/quiz', {
        action: 'trackEvent',
        attemptId: S.attemptId,
        replaceEventId: localMeta.pendingAway?.id || null,
        event: closeEv,
      }).catch(() => pushOfflineEvent(S.attemptId, closeEv));
    }
    reopenedAfterClose = Boolean(localMeta.closedPendingAck || !alreadyInDb || !localMeta.closedCleanly);
  }
  sessionStorage.setItem(aliveKey, '1');
  saveLocalAttemptMeta(S.attemptId, { pendingAway: null, closedCleanly: false, closedPendingAck: false, hasVisited: true });
  persistDraftsLocally();
  flushOfflineQueue(S.attemptId);

  attachTracking();
  renderHub();
  if (reopenedAfterClose) {
    const hasRestoredWork = (att.answers || []).length > 0 || Object.keys(S.drafts).length > 0;
    showCloseWarning(S.siteCloseCount, hasRestoredWork);
  }
}

function isLessonDone(ti) {
  const t = S.exam.topics[ti];
  const hasLesson = Boolean((t.lesson || '').trim()) || (t.quickCheck?.length > 0);
  if (!hasLesson || S.exam.settings?.requireLessons === false) return true;
  return Boolean(S.lessonState[ti]?.quickCheckPassed);
}

function areAllConceptsDone() {
  return S.exam.topics.every((_, ti) => isLessonDone(ti));
}

function buildLessonsPayload() {
  return Object.values(S.lessonState);
}

function renderHub() {
  stopLessonTimer();
  S.activeView = 'hub';
  S.activeTopicIndex = null;

  const allFirst = S.exam.settings?.conceptFlow === 'all-first';
  const totalQ = S.exam.topics.reduce((n, t) => n + t.questions.length, 0);
  const doneQ = S.exam.topics.reduce((n, _, ti) => n + Object.keys(S.sections[ti].checked).length, 0);
  const lessonsDone = S.exam.topics.filter((_, ti) => isLessonDone(ti)).length;
  const allLessonsOk = areAllConceptsDone();

  app.innerHTML = `
    <div class="between" style="margin-bottom:10px">
      <a class="btn sm ghost" href="#/class">← Class Dashboard</a>
      <button class="btn ok sm" id="hubFinishBtn">Submit Final Test ✓</button>
    </div>

    <div class="live-bar" id="liveTrackBanner"></div>

    <div class="card">
      <div class="between" style="flex-wrap:wrap;gap:10px">
        <div>
          <span class="chip neutral">Attempt #${S.attemptNumber}</span>
          <h1 style="margin:6px 0 4px">${esc(S.exam.title)}</h1>
          <p class="muted small" style="margin:0">${doneQ}/${totalQ} questions saved</p>
        </div>
        ${allFirst ? `<span class="chip ${allLessonsOk ? 'ok' : 'warn'}">${allLessonsOk ? '✓ All concepts completed' : `Step 1: Concepts (${lessonsDone}/${S.exam.topics.length})`}</span>` : ''}
      </div>
      <div class="progress-bar" style="margin-top:10px"><div class="progress-fill" style="width:${Math.round((doneQ / Math.max(1, totalQ)) * 100)}%"></div></div>
    </div>

    ${allFirst && !allLessonsOk ? `
      <div class="warnbox">
        📖 <b>Concepts First Mode:</b> Read &amp; pass all section concept lessons below to unlock the test questions!
      </div>` : ''}

    <div class="grid-2">
      ${S.exam.topics.map((t, ti) => {
        const checkedCnt = Object.keys(S.sections[ti].checked).length;
        const tot = t.questions.length;
        const lDone = isLessonDone(ti);
        const testLocked = allFirst ? !allLessonsOk : !lDone;
        return `
          <div class="card">
            <div class="between">
              <span class="chip neutral">Section ${ti + 1}</span>
              <span class="chip ${checkedCnt >= tot ? 'ok' : 'warn'}">${checkedCnt}/${tot} answered</span>
            </div>
            <h3 style="margin:8px 0 6px">${esc(t.title)}</h3>
            <div class="row" style="margin-top:10px">
              ${(t.lesson || t.quickCheck?.length) ? `<button class="btn sm ${lDone ? 'ghost' : ''}" data-open-lesson="${ti}">📖 ${lDone ? 'Review Concept' : 'Read Concept & Quick Check →'}</button>` : ''}
              <button class="btn sm ${testLocked ? 'ghost' : ''}" data-open-sec="${ti}" ${testLocked ? 'disabled' : ''}>${testLocked ? '🔒 Finish Concept First' : (checkedCnt ? 'Continue Questions →' : 'Start Questions →')}</button>
            </div>
          </div>`;
      }).join('')}
    </div>`;

  updateLiveTrackingBanner();
  app.querySelectorAll('[data-open-lesson]').forEach((b) => { b.onclick = () => showSectionLesson(Number(b.dataset.openLesson)); });
  app.querySelectorAll('[data-open-sec]').forEach((b) => { b.onclick = () => showSectionBatch(Number(b.dataset.openSec)); });
  document.getElementById('hubFinishBtn').onclick = () => finishExam(false);
}

function showSectionLesson(ti) {
  stopLessonTimer();
  const topic = S.exam.topics[ti];
  const rtl = topic.lang === 'ur' ? 'dir="rtl" lang="ur"' : '';
  const lState = S.lessonState[ti];
  const qcList = topic.quickCheck || [];
  S.activeView = 'lesson';
  S.activeTopicIndex = ti;

  const startedAtMs = Date.now();
  const tickTimer = setInterval(() => {
    lState.seconds = (lState.seconds || 0) + 1;
  }, 1000);
  lessonCleanup = () => clearInterval(tickTimer);

  const qcState = qcList.map(() => ({ choice: null, blanks: [], text: '', passed: false }));

  app.innerHTML = `
    <div class="between" style="margin-bottom:10px">
      <button class="btn sm ghost" id="backHubBtn">← All Sections</button>
      <span class="chip neutral">Concept · Section ${ti + 1} of ${S.exam.topics.length}</span>
    </div>
    <div class="live-bar" id="liveTrackBanner"></div>

    <div class="card lesson" ${rtl}>
      <h1 style="margin-top:0">${esc(topic.title)}</h1>
      <div>${topic.lesson || '<p class="muted">No concept notes for this section.</p>'}</div>
    </div>

    ${qcList.length ? `
      <div class="card" ${rtl}>
        <h2 style="margin-top:0">Quick Concept Check</h2>
        ${qcList.map((q, qi) => {
          const qt = q.type || 'mcq';
          let inpHtml = '';
          if (qt === 'blanks') {
            let bi = 0;
            inpHtml = `<div class="blank-sentence">${esc(q.prompt).replace(/___+/g, () => `<input type="text" class="blank-inline" data-qc-b="${qi}:${bi++}" placeholder="blank ${bi}">`)}</div>`;
          } else if (qt === 'short') {
            inpHtml = `<p style="font-weight:700">${esc(q.prompt)}</p><input type="text" data-qc-t="${qi}" placeholder="Type short answer...">`;
          } else {
            inpHtml = `<p style="font-weight:700">${esc(q.prompt)}</p>${(q.options || []).map((o, oi) => `<button type="button" class="opt" data-qc-o="${qi}:${oi}"><span class="opt-key">${String.fromCharCode(65 + oi)}</span><span>${esc(o)}</span></button>`).join('')}`;
          }
          return `<div style="padding:10px 0;border-bottom:1px solid var(--line)">${inpHtml}<div id="qcFb_${qi}"></div></div>`;
        }).join('')}
        <div style="margin-top:12px"><button class="btn" id="checkQcBtn">Check Concept Answers ✓</button></div>
      </div>` : ''}

    <div class="row">
      <button class="btn lg" id="nextAfterConceptBtn">${S.exam.settings?.conceptFlow === 'all-first' && ti + 1 < S.exam.topics.length ? 'Next Concept Lesson →' : 'Proceed to Questions →'}</button>
    </div>`;

  updateLiveTrackingBanner();
  document.getElementById('backHubBtn').onclick = () => { saveProgressNow(); renderHub(); };

  app.querySelectorAll('[data-qc-o]').forEach((btn) => {
    btn.onclick = () => {
      const [qi, oi] = btn.dataset.qcO.split(':').map(Number);
      qcState[qi].choice = oi;
      app.querySelectorAll(`[data-qc-o^="${qi}:"]`).forEach((b) => b.classList.toggle('picked', b === btn));
    };
  });

  document.getElementById('checkQcBtn')?.addEventListener('click', async () => {
    let allPassed = true;
    for (let qi = 0; qi < qcList.length; qi++) {
      const q = qcList[qi];
      const qt = q.type || 'mcq';
      const payload = { action: 'checkSingle', assignmentId: S.assignmentId, topicIndex: ti, kind: 'quick', questionIndex: qi };
      if (qt === 'blanks') payload.blanks = [...app.querySelectorAll(`[data-qc-b^="${qi}:"]`)].map((el) => el.value.trim());
      else if (qt === 'short') payload.text = app.querySelector(`[data-qc-t="${qi}"]`).value.trim();
      else payload.choice = qcState[qi].choice;

      const r = await post('/api/quiz', payload);
      qcState[qi].passed = Boolean(r.correct);
      if (!r.correct) allPassed = false;
      document.getElementById(`qcFb_${qi}`).innerHTML = `<div class="feedback ${r.correct ? 'ok' : 'bad'}">${r.correct ? '✅ Correct!' : '❌ Try again.'} ${r.explanation ? esc(r.explanation) : ''}</div>`;
    }
    if (allPassed) {
      lState.quickCheckPassed = true;
      lState.scrolledToEnd = true;
      saveProgressNow();
    }
  });

  document.getElementById('nextAfterConceptBtn').onclick = () => {
    if (qcList.length && !lState.quickCheckPassed && S.exam.settings?.requireLessons !== false) {
      alert('Please check and pass the quick concept check first!');
      return;
    }
    lState.quickCheckPassed = true;
    lState.scrolledToEnd = true;
    saveProgressNow();
    const allFirst = S.exam.settings?.conceptFlow === 'all-first';
    if (allFirst) {
      const nextUnfinished = S.exam.topics.findIndex((_, idx) => idx > ti && !isLessonDone(idx));
      if (nextUnfinished !== -1) { showSectionLesson(nextUnfinished); return; }
      if (areAllConceptsDone()) { showSectionBatch(0); return; }
      renderHub();
    } else {
      showSectionBatch(ti);
    }
  };
}

function showSectionBatch(ti) {
  stopLessonTimer();
  stopExamTimer();
  const topic = S.exam.topics[ti];
  const rtl = topic.lang === 'ur' ? 'dir="rtl" lang="ur"' : '';
  const batchSize = Math.max(1, Number(S.exam.settings?.questionsPerBatch || 5));
  const batchTimerSec = Math.max(0, Number(S.exam.settings?.batchTimerSeconds || 0));
  const batchAlarmMode = S.exam.settings?.batchAlarmMode || 'auto';
  const alarmThreshold = computeAlarmThreshold(batchTimerSec, batchAlarmMode);
  const sec = S.sections[ti];
  if (!S.timedOutBatches) S.timedOutBatches = {};
  S.activeView = 'test';
  S.activeTopicIndex = ti;

  const qs = topic.questions || [];
  let cursor = qs.findIndex((_, qi) => !sec.checked[qi]);
  if (cursor === -1) cursor = 0;

  const renderBatch = () => {
    stopExamTimer();
    unlockAudio();
    const batchIndices = [];
    for (let qi = cursor; qi < Math.min(qs.length, cursor + batchSize); qi++) batchIndices.push(qi);
    const hasUnchecked = batchIndices.some((qi) => !sec.checked[qi]);
    const localInputs = {};
    for (const qi of batchIndices) {
      if (!sec.checked[qi] && S.drafts?.[`${ti}:${qi}`]) {
        localInputs[qi] = structuredClone(S.drafts[`${ti}:${qi}`]);
      }
    }
    const qStartTs = Date.now();
    const deadlineStorageKey = `qp_bt_${S.attemptId}_${ti}_${cursor}`;
    const wasTimedOut = Boolean(S.timedOutBatches[`${ti}:${cursor}`]);

    let deadlineMs = null;
    if (batchTimerSec > 0 && hasUnchecked) {
      try {
        const stored = Number(localStorage.getItem(deadlineStorageKey) || 0);
        deadlineMs = stored > 0 ? stored : (Date.now() + batchTimerSec * 1000);
        if (!stored) localStorage.setItem(deadlineStorageKey, String(deadlineMs));
      } catch {
        deadlineMs = Date.now() + batchTimerSec * 1000;
      }
    }

    app.innerHTML = `
      <div class="between" style="margin-bottom:10px;flex-wrap:wrap;gap:8px">
        <button class="btn sm ghost" id="secBackHub">← All Sections</button>
        <div class="row">
          ${batchTimerSec > 0 && hasUnchecked ? `
            <span class="timer-pill" id="batchTimerPill">⏱ ${fmtMMSS(Math.max(0, Math.ceil((deadlineMs - Date.now()) / 1000)))}</span>
            <button type="button" class="btn sm ghost" id="batchSoundBtn" title="Toggle countdown alarm sound">${isAlarmMuted() ? '🔇' : '🔊'}</button>
          ` : ''}
          ${S.exam.settings?.allowConceptPeek && topic.lesson ? '<button class="btn sm ghost" id="peekConceptBtn">📖 Review Concept</button>' : ''}
          <span class="chip neutral">${esc(topic.title)}</span>
        </div>
      </div>
      <div class="live-bar" id="liveTrackBanner"></div>
      ${wasTimedOut ? '<div class="warnbox">⏱ Time expired for this set of questions. Your entered answers have been locked and saved.</div>' : ''}

      ${batchIndices.map((qi) => {
        const q = qs[qi];
        const prev = sec.checked[qi];
        const draft = !prev ? localInputs[qi] : null;
        const att = sec.attachments[qi];
        const qt = q.type || 'mcq';
        let bodyHtml = '';

        if (qt === 'blanks') {
          let bi = 0;
          bodyHtml = `<div class="blank-sentence">${esc(q.prompt).replace(/___+/g, () => {
            const val = prev ? (prev.blanks?.[bi] || '') : (draft?.blanks?.[bi] || '');
            const cls = prev?.blankResults ? (prev.blankResults[bi] ? 'correct' : 'wrong') : '';
            const idx = bi++;
            return `<input type="text" class="blank-inline ${cls}" data-qb="${qi}:${idx}" value="${esc(val)}" ${prev ? 'disabled' : ''} placeholder="blank ${idx + 1}">`;
          })}</div>`;
        } else if (qt === 'writing') {
          const val = prev ? (prev.text || '') : (draft?.text || '');
          const wc = val.trim() ? val.trim().split(/\s+/).length : 0;
          bodyHtml = `
            <p class="q-prompt">${esc(q.prompt)}</p>
            <textarea class="writing-input" data-qw="${qi}" ${prev ? 'disabled' : ''} placeholder="Write your answer here...">${esc(val)}</textarea>
            <div class="word-count"><span>${q.minWords ? `Suggested min ${q.minWords} words` : 'Marked by your teacher'}</span><span id="wc_${qi}">${wc} word(s)</span></div>`;
        } else if (qt === 'short') {
          bodyHtml = `
            <p class="q-prompt">${esc(q.prompt)}</p>
            <input type="text" data-qs="${qi}" value="${esc(prev ? (prev.text || '') : (draft?.text || ''))}" ${prev ? 'disabled' : ''} placeholder="Type your short answer...">`;
        } else {
          bodyHtml = `
            <p class="q-prompt">${esc(q.prompt)}</p>
            ${(q.options || []).map((o, oi) => {
              let cls = '';
              if (prev) {
                if (prev.correctIndex != null && oi === prev.correctIndex) cls = 'correct';
                else if (oi === prev.choice && prev.correct === false) cls = 'wrong';
                else if (oi === prev.choice) cls = 'picked';
              } else if (draft?.choice === oi) {
                cls = 'picked';
              }
              return `<button type="button" class="opt ${cls}" data-qo="${qi}:${oi}" ${prev ? 'disabled' : ''}><span class="opt-key">${String.fromCharCode(65 + oi)}</span><span>${esc(o)}</span></button>`;
            }).join('')}`;
        }

        const attachHtml = q.allowAttachment ? `
          <div class="attach-box" id="attWrap_${qi}">
            <div class="between" style="flex-wrap:wrap;gap:6px">
              <span class="small"><b>📷 Attach Photo of Work</b> ${S.attachMode === 'disabled_prod' ? '<span class="muted">(pending R2 setup on production)</span>' : '<span class="muted">(optional or handwritten solution)</span>'}</span>
              ${!prev && S.attachMode !== 'disabled_prod' ? `
                <label class="btn sm ghost" style="margin:0;cursor:pointer">
                  ${att?.status === 'active' ? '↻ Replace Photo' : '📷 Take / Upload Photo'}
                  <input type="file" accept="image/*" capture="environment" data-att-input="${qi}" style="display:none">
                </label>` : ''}
            </div>
            <div id="attSlot_${qi}">${renderAttachmentPlaceholderHtml(att)}</div>
          </div>` : '';

        let fbHtml = '';
        if (prev) {
          if (prev.needsReview) fbHtml = `<div class="feedback info">📝 Saved for teacher marking (${q.maxMarks || 1} marks).</div>`;
          else if (prev.correct === true) fbHtml = `<div class="feedback ok">✅ Correct! ${prev.explanation ? esc(prev.explanation) : ''}</div>`;
          else if (prev.correct === false) fbHtml = `<div class="feedback bad">❌ Incorrect. ${prev.explanation ? esc(prev.explanation) : ''}</div>`;
          else fbHtml = `<div class="feedback info">✓ Answer saved.</div>`;
        }

        return `
          <div class="card" ${rtl}>
            <div class="between" style="margin-bottom:6px">
              <span class="q-badge">Question ${qi + 1} of ${qs.length}</span>
              <span class="muted small">${q.maxMarks || 1} mark(s)</span>
            </div>
            ${bodyHtml}
            ${attachHtml}
            <div id="fb_${qi}">${fbHtml}</div>
          </div>`;
      }).join('')}

      <div class="between" style="margin-top:12px;flex-wrap:wrap;gap:8px">
        <div class="row">
          ${cursor > 0 && !(batchTimerSec > 0 && hasUnchecked) ? '<button class="btn ghost" id="prevBatchBtn">← Previous</button>' : ''}
          ${hasUnchecked ? '<button class="btn lg" id="checkBatchBtn">Check &amp; Save Questions ✓</button>' : ''}
          ${hasUnchecked ? '<button type="button" class="btn sm ghost" id="saveDraftBtn">💾 Save Draft</button>' : ''}
        </div>
        ${cursor + batchSize < qs.length
          ? `<button class="btn secondary" id="nextBatchBtn" ${batchTimerSec > 0 && hasUnchecked ? 'disabled title="Complete or wait for timer on current set first"' : ''}>Next Questions →</button>`
          : '<button class="btn ok lg" id="finishOrNextSecBtn">' + (ti + 1 < S.exam.topics.length ? 'Next Section →' : 'Submit Final Test ✓') + '</button>'}
      </div>`;

    updateLiveTrackingBanner();
    hydrateAttachmentSlots(app, fetchStudentAttachment);

    document.getElementById('secBackHub').onclick = () => { saveProgressNow(); renderHub(); };
    document.getElementById('peekConceptBtn')?.addEventListener('click', () => {
      const m = document.createElement('div');
      m.className = 'modal';
      m.innerHTML = `<div class="card lesson" ${rtl}><div class="between"><h3 style="margin:0">${esc(topic.title)}</h3><button class="btn sm ghost" id="closePeek">✕</button></div><div style="margin-top:10px">${topic.lesson}</div></div>`;
      document.body.appendChild(m);
      m.onclick = (ev) => { if (ev.target === m || ev.target.id === 'closePeek') m.remove(); };
    });

    app.querySelectorAll('[data-qo]').forEach((b) => {
      b.onclick = () => {
        const [qi, oi] = b.dataset.qo.split(':').map(Number);
        localInputs[qi] = { choice: oi };
        if (!S.drafts) S.drafts = {};
        S.drafts[`${ti}:${qi}`] = { choice: oi };
        queueProgressSync();
        app.querySelectorAll(`[data-qo^="${qi}:"]`).forEach((x) => x.classList.toggle('picked', x === b));
      };
    });

    app.querySelectorAll('[data-qb]').forEach((inp) => {
      inp.oninput = () => {
        const [qi] = inp.dataset.qb.split(':').map(Number);
        const vals = [...app.querySelectorAll(`[data-qb^="${qi}:"]`)].map((el) => el.value);
        localInputs[qi] = { blanks: vals };
        if (!S.drafts) S.drafts = {};
        S.drafts[`${ti}:${qi}`] = { blanks: vals };
        queueProgressSync();
      };
    });

    app.querySelectorAll('[data-qs]').forEach((inp) => {
      inp.oninput = () => {
        const qi = Number(inp.dataset.qs);
        localInputs[qi] = { text: inp.value };
        if (!S.drafts) S.drafts = {};
        S.drafts[`${ti}:${qi}`] = { text: inp.value };
        queueProgressSync();
      };
    });

    app.querySelectorAll('[data-qw]').forEach((ta) => {
      ta.oninput = () => {
        const qi = Number(ta.dataset.qw);
        localInputs[qi] = { text: ta.value };
        if (!S.drafts) S.drafts = {};
        S.drafts[`${ti}:${qi}`] = { text: ta.value };
        queueProgressSync();
        const wc = ta.value.trim() ? ta.value.trim().split(/\s+/).length : 0;
        const wcEl = document.getElementById('wc_' + qi);
        if (wcEl) wcEl.textContent = `${wc} word(s)`;
      };
    });

    document.getElementById('saveDraftBtn')?.addEventListener('click', async () => {
      const btn = document.getElementById('saveDraftBtn');
      if (btn) { btn.disabled = true; btn.textContent = 'Saving…'; }
      await saveProgressNow();
      if (btn) {
        btn.textContent = '✓ Draft Saved';
        setTimeout(() => { if (document.body.contains(btn)) { btn.disabled = false; btn.textContent = '💾 Save Draft'; } }, 1800);
      }
    });

    // Immediate compressed photo upload on capture/file pick
    app.querySelectorAll('[data-att-input]').forEach((inp) => {
      inp.onchange = async () => {
        const qi = Number(inp.dataset.attInput);
        const file = inp.files?.[0];
        if (!file) return;
        const slot = document.getElementById(`attSlot_${qi}`);
        slot.innerHTML = '<div class="muted small" style="margin-top:6px">⏳ Compressing &amp; uploading photo…</div>';
        try {
          const blob = await compressImageFile(file);
          const prep = await post('/api/attachments', {
            action: 'prepare',
            attemptId: S.attemptId,
            sectionIndex: ti,
            questionIndex: qi,
            mimeType: blob.type || 'image/webp',
            byteSize: blob.size,
          });
          const upRes = await fetch(prep.uploadUrl, {
            method: 'PUT',
            credentials: prep.mode === 'local' ? 'same-origin' : 'omit',
            headers: { 'content-type': blob.type || 'image/webp' },
            body: blob,
          });
          if (!upRes.ok) throw new Error('Upload failed: ' + upRes.status);
          const attObj = { id: prep.attachmentId, sectionIndex: ti, questionIndex: qi, status: 'active' };
          sec.attachments[qi] = attObj;
          slot.innerHTML = renderAttachmentPlaceholderHtml(attObj);
          hydrateAttachmentSlots(slot, fetchStudentAttachment);
        } catch (e) {
          slot.innerHTML = `<div class="feedback bad" style="margin-top:6px">${esc(e.message)}</div>`;
        }
      };
    });

    const submitBatch = async (forcedByTimer = false) => {
      const btn = document.getElementById('checkBatchBtn');
      const secSpent = Math.max(1, Math.round((Date.now() - qStartTs) / 1000 / Math.max(1, batchIndices.length)));
      const payloadAnswers = [];

      for (const qi of batchIndices) {
        if (sec.checked[qi]) continue;
        const q = qs[qi];
        const qt = q.type || 'mcq';
        if (qt === 'blanks') {
          const vals = [...app.querySelectorAll(`[data-qb^="${qi}:"]`)].map((el) => el.value.trim());
          if (!forcedByTimer && vals.some((v) => !v)) { alert(`Please fill all blanks in Question ${qi + 1}.`); return; }
          payloadAnswers.push({ questionIndex: qi, blanks: vals, seconds: secSpent });
        } else if (qt === 'writing') {
          const txt = app.querySelector(`[data-qw="${qi}"]`)?.value.trim() || '';
          const hasPhoto = sec.attachments[qi]?.status === 'active';
          if (!forcedByTimer && !txt && !hasPhoto) { alert(`Please type an answer or attach a photo for Question ${qi + 1}.`); return; }
          payloadAnswers.push({ questionIndex: qi, text: txt, seconds: secSpent });
        } else if (qt === 'short') {
          const txt = app.querySelector(`[data-qs="${qi}"]`)?.value.trim() || '';
          if (!forcedByTimer && !txt) { alert(`Please enter an answer for Question ${qi + 1}.`); return; }
          payloadAnswers.push({ questionIndex: qi, text: txt, seconds: secSpent });
        } else {
          const ch = localInputs[qi]?.choice ?? null;
          if (!forcedByTimer && ch == null) { alert(`Please select an option for Question ${qi + 1}.`); return; }
          payloadAnswers.push({ questionIndex: qi, choice: ch, seconds: secSpent });
        }
      }

      if (!payloadAnswers.length) return;
      stopExamTimer();
      if (btn) {
        btn.disabled = true;
        btn.textContent = forcedByTimer ? 'Time Up — Locking…' : 'Saving…';
      }
      try {
        const res = await post('/api/quiz', {
          action: 'checkBatch',
          attemptId: S.attemptId,
          topicIndex: ti,
          answers: payloadAnswers,
          lessons: buildLessonsPayload(),
          durationSeconds: getElapsedSeconds(),
        });
        S.lastCheckedAt = res.lastCheckedAt;
        for (const r of (res.results || [])) {
          sec.checked[r.questionIndex] = r;
          if (S.drafts) delete S.drafts[`${ti}:${r.questionIndex}`];
        }
        saveProgressNow();
        try { localStorage.removeItem(deadlineStorageKey); } catch { /* ignore */ }
        if (forcedByTimer) {
          S.timedOutBatches[`${ti}:${cursor}`] = true;
          playAlarmBeep(false, true);
        }
        renderBatch();
      } catch (e) {
        if (btn) {
          btn.disabled = false;
          btn.textContent = 'Check & Save Questions ✓';
        }
        if (!forcedByTimer) alert(e.message);
      }
    };

    document.getElementById('checkBatchBtn')?.addEventListener('click', () => { unlockAudio(); submitBatch(false); });

    document.getElementById('batchSoundBtn')?.addEventListener('click', () => {
      const next = !isAlarmMuted();
      try { localStorage.setItem('qp_alarm_muted', next ? '1' : '0'); } catch { /* ignore */ }
      if (!next) unlockAudio();
      const sbBtn = document.getElementById('batchSoundBtn');
      if (sbBtn) sbBtn.textContent = next ? '🔇' : '🔊';
    });

    if (batchTimerSec > 0 && hasUnchecked && deadlineMs) {
      let lastBeepSec = null;
      let forceTriggered = false;
      const tickBatchTimer = () => {
        const leftSec = Math.max(0, Math.ceil((deadlineMs - Date.now()) / 1000));
        const pill = document.getElementById('batchTimerPill');
        if (pill) {
          pill.textContent = `⏱ ${fmtMMSS(leftSec)}`;
          pill.classList.toggle('bad', leftSec <= alarmThreshold);
          pill.classList.toggle('warn', leftSec > alarmThreshold && leftSec <= Math.min(batchTimerSec, alarmThreshold * 2));
        }
        if (leftSec > 0 && leftSec <= alarmThreshold && lastBeepSec !== leftSec) {
          lastBeepSec = leftSec;
          playAlarmBeep(leftSec <= 3, false);
        }
        if (leftSec <= 0 && !forceTriggered) {
          forceTriggered = true;
          submitBatch(true);
        }
      };
      tickBatchTimer();
      examTimerInterval = setInterval(tickBatchTimer, 350);
    }

    document.getElementById('prevBatchBtn')?.addEventListener('click', () => { stopExamTimer(); cursor = Math.max(0, cursor - batchSize); renderBatch(); });
    document.getElementById('nextBatchBtn')?.addEventListener('click', () => { stopExamTimer(); cursor += batchSize; renderBatch(); });
    document.getElementById('finishOrNextSecBtn')?.addEventListener('click', () => {
      if (ti + 1 < S.exam.topics.length) {
        if (isLessonDone(ti + 1)) showSectionBatch(ti + 1);
        else showSectionLesson(ti + 1);
      } else {
        finishExam(false);
      }
    });
  };

  renderBatch();
}

async function finishExam(autoSubmitted = false, autoSubmitReason = null) {
  stopLessonTimer(); stopExamTimer(); detachTracking();
  app.innerHTML = renderProgressLoader({
    title: 'Submitting final test',
    subtitle: S.exam?.title || 'Saving final attempt',
    label: 'Finalizing answers & calculating marks…',
    percent: 84,
    steps: [
      { state: 'done', text: 'Saved checked section answers' },
      { state: 'active', text: 'Computing final scores & badges…' },
      { state: 'pending', text: 'Preparing your question review' },
    ],
  });
  try {
    const res = await post('/api/quiz', {
      action: 'finish',
      attemptId: S.attemptId,
      durationSeconds: getElapsedSeconds(),
      lessons: buildLessonsPayload(),
      autoSubmitted,
      autoSubmitReason,
    });
    S.status = 'completed';
    sessionStorage.removeItem('qp_alive_' + S.attemptId);
    localStorage.removeItem(LS_LOCAL_STATE_PREFIX + S.attemptId);
    clearLocalDrafts(S.attemptId);
    renderAttemptReport(res.attempt);
  } catch (e) {
    app.innerHTML = `<div class="card"><h2>Could not submit</h2><p class="muted">${esc(e.message)}</p><button class="btn" onclick="location.reload()">Retry</button></div>`;
  }
}

// ---------- Results & Question-by-Question Review ----------
async function viewResult(attemptId) {
  stopLessonTimer(); stopExamTimer(); detachTracking();
  updateNavBar('#/result/' + attemptId);
  app.innerHTML = renderProgressLoader({
    title: 'Loading your results',
    subtitle: 'Question-by-question review',
    label: 'Checking latest teacher marks & feedback…',
    percent: 70,
    steps: [
      { state: 'done', text: 'Student session verified' },
      { state: 'active', text: 'Fetching latest scores & teacher notes…' },
      { state: 'pending', text: 'Preparing section breakdown' },
    ],
  });
  try {
    const res = await api(`/api/quiz?action=result&attemptId=${encodeURIComponent(attemptId)}`);
    renderAttemptReport(res.attempt);
  } catch (e) {
    if (e?.status === 401) { location.hash = '#/'; return; }
    app.innerHTML = `<div class="card"><h2>Could not load result</h2><p class="muted">${esc(e.message)}</p><a class="btn" href="#/class">Back to Class</a></div>`;
  }
}

function renderAttemptReport(attempt) {
  const answers = attempt.answers || [];
  const totalMarks = attempt.totalMarks || attempt.totalQuestions || 0;
  const pendingCount = attempt.pendingReviewCount || 0;
  const wrong = answers.filter((a) => !a.needsReview && !a.correct);
  const correctList = answers.filter((a) => !a.needsReview && a.correct);
  const writtenOrMarked = answers.filter((a) => a.type === 'writing' || a.awardedMarks != null || a.teacherComment || a.attachment);
  const rewards = attempt.rewards || { xp: 0, badges: [] };
  let filter = 'all';

  const drawReview = () => {
    const box = document.getElementById('stuRevList');
    const items = answers.filter((a) => {
      if (filter === 'wrong') return !a.needsReview && !a.correct;
      if (filter === 'correct') return !a.needsReview && a.correct;
      if (filter === 'written') return a.type === 'writing' || a.awardedMarks != null || a.teacherComment || a.attachment;
      return true;
    });
    box.innerHTML = items.length ? items.map((a) => {
      const maxM = a.maxMarks || 1;
      let ansHtml = '';
      if (a.type === 'writing') {
        ansHtml = `<div style="margin:6px 0;padding:10px;border:1px solid var(--line-soft);border-radius:8px;background:var(--surface-low);white-space:pre-wrap">${a.text ? esc(a.text) : '<span class="muted">No text typed</span>'}</div>`;
      } else if (a.type === 'blanks') {
        const b = a.blanks || [], br = a.blankResults || [], acc = a.acceptedBlanks || [];
        ansHtml = `<div class="chips" style="margin:6px 0 0">${b.map((v, i) => `<span class="chip ${br[i] ? 'ok' : 'bad'}">Blank ${i + 1}: ${esc(v || '—')}${br[i] ? ' ✓' : (acc[i] ? ` (expected: ${acc[i].join(' / ')})` : '')}</span>`).join('')}</div>`;
      } else if (a.type === 'short') {
        ansHtml = `<div class="small" style="color:${a.correct ? 'var(--ok)' : 'var(--bad)'}">Your answer: <b>${esc(a.text || '—')}</b></div>${!a.correct && a.acceptedAnswers ? `<div class="small" style="color:var(--ok)">Correct: <b>${esc(a.acceptedAnswers.join(' / '))}</b></div>` : ''}`;
      } else {
        ansHtml = `<div class="small" style="color:${a.correct ? 'var(--ok)' : 'var(--bad)'}">Your answer: <b>${esc(a.options?.[a.choice] ?? '—')}</b></div>${!a.correct && a.correctIndex != null ? `<div class="small" style="color:var(--ok)">Correct: <b>${esc(a.options?.[a.correctIndex] ?? '—')}</b></div>` : ''}`;
      }
      const badge = a.needsReview
        ? `<span class="chip warn">⏳ Awaiting teacher marks (/${maxM})</span>`
        : a.awardedMarks != null
          ? `<span class="chip ${a.correct ? 'ok' : 'warn'}">Teacher Mark: ${a.awardedMarks}/${maxM}</span>`
          : a.correct ? `<span class="chip ok">✓ Correct (${maxM}/${maxM})</span>` : `<span class="chip bad">✗ Wrong (0/${maxM})</span>`;

      return `
        <div class="review-card ${a.needsReview ? 'pending' : (a.correct ? 'ok' : 'bad')}">
          <div class="between" style="flex-wrap:wrap;gap:6px"><span class="chip neutral">${esc(a.topicTitle)}</span>${badge}</div>
          <p style="margin:8px 0 4px;font-weight:700">${esc(a.prompt)}</p>
          ${ansHtml}
          ${renderAttachmentPlaceholderHtml(a.attachment)}
          ${a.teacherComment ? `<div class="teacher-note"><b>Teacher feedback:</b> ${esc(a.teacherComment)}</div>` : ''}
          ${a.explanation ? `<div class="muted small" style="margin-top:4px">💡 ${esc(a.explanation)}</div>` : ''}
        </div>`;
    }).join('') : '<p class="muted small">No questions match this filter.</p>';
    hydrateAttachmentSlots(box, fetchStudentAttachment);
  };

  app.innerHTML = `
    <div class="card" style="text-align:center">
      <div class="chips" style="justify-content:center">
        <span class="chip">${esc(attempt.student)}</span>
        <span class="chip neutral">${esc(attempt.className || '')} · Attempt #${attempt.attemptNumber}</span>
        ${attempt.markingStatus === 'graded_complete' ? '<span class="chip ok">✓ Graded Complete</span>' : pendingCount > 0 ? `<span class="chip warn">⏳ ${pendingCount} awaiting marks</span>` : '<span class="chip ok">Completed</span>'}
        <span class="xp-pill">⭐ +${rewards.xp || 0} XP</span>
      </div>
      <div class="score-big" style="margin:10px 0 4px">${attempt.score ?? 0} / ${totalMarks}</div>
      <p style="font-size:18px;margin:4px 0"><b>${attempt.percent ?? 0}%</b></p>
      ${(rewards.badges || []).length ? `<div class="badge-row">${rewards.badges.map((b) => `<span class="badge-pill">${esc(b.icon)} ${esc(b.label)}</span>`).join('')}</div>` : ''}
      <p class="muted small">Time: ${fmtDuration(attempt.durationSeconds)} · Tabs: ${attempt.tabSwitchesCount || 0} · Closes: ${attempt.siteClosesCount || 0}</p>
      <div class="row" style="justify-content:center;margin-top:8px">
        <button class="btn sm secondary" id="refreshMarksBtn">↻ Refresh Teacher Marks</button>
      </div>
    </div>

    <div class="card">
      <h2 style="margin-top:0">Section Breakdown</h2>
      <table class="data">
        <tr><th>Section</th><th>Answered</th><th>Marks</th></tr>
        ${(attempt.perTopic || []).map((p) => `<tr><td><b>${esc(p.title)}</b></td><td>${p.answered}/${p.total}</td><td><b>${p.marksEarned}/${p.marksTotal}</b></td></tr>`).join('')}
      </table>
    </div>

    <div class="card">
      <h2 style="margin-top:0">Question Review (${answers.length})</h2>
      <div class="tabs" id="stuRevTabs" style="margin-bottom:10px">
        <button class="tab-btn active" data-rf="all">All (${answers.length})</button>
        <button class="tab-btn" data-rf="wrong">Wrong (${wrong.length})</button>
        <button class="tab-btn" data-rf="correct">Correct (${correctList.length})</button>
        ${writtenOrMarked.length ? `<button class="tab-btn" data-rf="written">Written / Photos (${writtenOrMarked.length})</button>` : ''}
      </div>
      <div id="stuRevList"></div>
    </div>

    <div class="row">
      <a class="btn" href="#/test/${esc(attempt.assignmentId)}">Retake Test</a>
      ${attempt.showLeaderboard ? '<a class="btn secondary" href="#/leaderboard">🏆 Class Leaderboard</a>' : ''}
      <a class="btn ghost" href="#/class">Back to Class</a>
    </div>`;

  drawReview();
  document.querySelectorAll('#stuRevTabs .tab-btn').forEach((b) => {
    b.onclick = () => {
      filter = b.dataset.rf;
      document.querySelectorAll('#stuRevTabs .tab-btn').forEach((x) => x.classList.toggle('active', x === b));
      drawReview();
    };
  });
  document.getElementById('refreshMarksBtn').onclick = () => viewResult(attempt.id);
}

// ---------- Class-Scoped Leaderboard ----------
async function viewLeaderboard(initialAssignmentId = '') {
  stopLessonTimer(); stopExamTimer(); detachTracking();
  updateNavBar('#/leaderboard');
  let selectedAssign = initialAssignmentId;
  let period = 'all';

  const draw = async () => {
    setWideLayout(true);
    app.innerHTML = renderSidebarSkeleton({
      kicker: 'Student Portal',
      sidebarTitle: currentStudentCtx?.class?.name || 'Your Classroom',
      sidebarSub: currentStudentCtx?.student?.name ? `Student: ${currentStudentCtx.student.name}` : 'Private Leaderboard',
      navItems: [
        { key: 'tests', icon: 'assignment', label: 'Assigned Tests' },
        { key: 'leaderboard', icon: 'emoji_events', label: 'Leaderboard' },
      ],
      activeKey: 'leaderboard',
      headline: 'Loading class leaderboard…',
      subline: 'Calculating rankings, XP totals, and best test times for your class.',
      showKpis: false,
      cardRows: 5,
    });
    try {
      const qs = new URLSearchParams({ action: 'leaderboard', period });
      if (selectedAssign) qs.set('assignmentId', selectedAssign);
      const data = await api('/api/student?' + qs.toString());
      if (data.enabled === false) {
        setWideLayout(false);
        app.innerHTML = '<div class="card warnbox">Leaderboard is disabled by your teacher for this class.</div><a class="btn" href="#/class">Back to Class</a>';
        return;
      }
      const entries = data.entries || [];
      const clsName = currentStudentCtx?.class?.name || 'Class';
      const stuName = currentStudentCtx?.student?.name || 'Student';
      app.innerHTML = `
        <div class="app-shell">
          <aside class="app-sidebar">
            <div class="app-sidebar-head">
              <div class="app-sidebar-kicker">Student Portal</div>
              <div class="app-sidebar-title">${esc(clsName)}</div>
              <div class="app-sidebar-sub">${esc(stuName)}</div>
            </div>
            <nav class="app-sidebar-nav" aria-label="Classroom navigation">
              <a class="app-sidebar-link" href="#/class">
                <span class="app-sidebar-link-main">
                  <span class="material-symbols-outlined" aria-hidden="true">assignment</span>
                  <span>Assigned Tests</span>
                </span>
              </a>
              <a class="app-sidebar-link active" href="#/leaderboard">
                <span class="app-sidebar-link-main">
                  <span class="material-symbols-outlined" aria-hidden="true">emoji_events</span>
                  <span>Leaderboard</span>
                </span>
              </a>
            </nav>
            <div class="app-sidebar-foot">
              <a class="btn sm ghost full" href="#/class">← Back to Class</a>
            </div>
          </aside>

          <div class="app-main">
            <div class="between" style="flex-wrap:wrap;gap:10px;margin-bottom:12px">
              <div><h1 style="margin:0">🏆 Class Leaderboard</h1><p class="muted small" style="margin:2px 0 0">Visible only to students in your class.</p></div>
            </div>
            <div class="card">
              <div class="row row-grow">
                <select id="lbAssignSel" style="margin:0">
                  <option value="">All Class Tests</option>
                  ${(data.assignments || []).map((a) => `<option value="${esc(a.id)}" ${selectedAssign === a.id ? 'selected' : ''}>${esc(a.title)}</option>`).join('')}
                </select>
                <div class="tabs" style="margin:0">
                  <button class="tab-btn ${period === 'all' ? 'active' : ''}" id="lbAllBtn">All Time</button>
                  <button class="tab-btn ${period === 'week' ? 'active' : ''}" id="lbWeekBtn">This Week</button>
                </div>
              </div>
              ${entries.length ? `
                <table class="data" style="margin-top:14px">
                  <thead><tr><th>Rank</th><th>Student</th><th>Score</th><th>XP</th><th>Time</th></tr></thead>
                  <tbody>
                    ${entries.map((e) => `
                      <tr>
                        <td><b>#${e.rank}</b></td>
                        <td><b>${esc(e.student)}</b></td>
                        <td><b>${e.percent}%</b> <span class="muted small">(${e.score}/${e.totalMarks})</span></td>
                        <td><span class="xp-pill">⭐ ${e.xp}</span></td>
                        <td class="small">${fmtDuration(e.durationSeconds)}</td>
                      </tr>`).join('')}
                  </tbody>
                </table>` : '<p class="muted" style="margin-top:14px">No completed attempts on the leaderboard yet.</p>'}
            </div>
          </div>
        </div>`;
      document.getElementById('lbAllBtn').onclick = () => { period = 'all'; draw(); };
      document.getElementById('lbWeekBtn').onclick = () => { period = 'week'; draw(); };
      document.getElementById('lbAssignSel').onchange = (ev) => { selectedAssign = ev.target.value; draw(); };
    } catch (e) {
      setWideLayout(false);
      if (e?.status === 401) {
        app.innerHTML = '<div class="card"><h2>Class Login Required</h2><p class="muted">Leaderboards are private to each class. Enter your Class Code and log in first.</p><a class="btn" href="#/">Enter Class Code</a></div>';
        return;
      }
      app.innerHTML = `<div class="card feedback bad">${esc(e.message)}</div>`;
    }
  };
  draw();
}

// ---------- Router (Including Legacy Link Compatibility) ----------
function route() {
  const hash = location.hash || '#/';
  if (S && S.status === 'in_progress') {
    stopLessonTimer(); stopExamTimer(); detachTracking();
  }

  const classLoginMatch = hash.match(/^#\/c\/([A-Za-z0-9_-]+)/);
  const testMatch = hash.match(/^#\/test\/([A-Za-z0-9-]+)/);
  const resultMatch = hash.match(/^#\/result\/([A-Za-z0-9-]+)$/);
  const lbMatch = hash.match(/^#\/leaderboard(?:\/([A-Za-z0-9-]+))?/);
  const legacyExamMatch = hash.match(/^#\/exam\/([\w-]+)/);

  if (hash.startsWith('#/teacher') || hash.startsWith('#/admin')) {
    viewTeacher();
  } else if (classLoginMatch) {
    viewClassLogin(classLoginMatch[1]);
  } else if (hash === '#/class') {
    viewClassDashboard();
  } else if (testMatch) {
    viewTestRunner(testMatch[1]);
  } else if (resultMatch) {
    viewResult(resultMatch[1]);
  } else if (lbMatch) {
    viewLeaderboard(lbMatch[1] || '');
  } else if (legacyExamMatch) {
    sessionStorage.setItem(LS_PENDING_LEGACY, legacyExamMatch[1]);
    viewHome();
  } else {
    viewHome();
  }
}

window.addEventListener('hashchange', route);
route();

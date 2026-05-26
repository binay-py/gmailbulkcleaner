// background.js - Service worker. Handles long-running operations.

import {
  fetchSenderGroups,
  deleteMessages,
  trashMessages,
  untrashMessages,
  unsubscribeFromSender,
  fetchAllMessages,
  fetchLargeEmails,
  buildOlderThanQuery,
  emptyTrash
} from './api.js';
import {
  getSettings,
  set,
  get,
  getDailyDeleteCount,
  incrementDailyDeleteCount,
  getDailyUnsubCount,
  incrementDailyUnsubCount,
  checkProStatus,
  getWhitelist,
  isWhitelisted,
  getSchedule,
  setSchedule,
  FREE_LIMITS
} from './storage.js';

// Operation state lives on the service worker. May be evicted; callers should
// re-query via GET_STATUS instead of assuming it persists.
const state = {
  current: null, // { type, status, progress, total, error, cancelled }
  cancelRequested: false,
  // Most recent trash batch we can roll back. Wiped on next destructive op or
  // on UNDO_LAST. { messageIds, sender?, at } — null when nothing to undo.
  lastUndoable: null
};

const UNDO_WINDOW_MS = 30 * 1000;

function setUndoable(payload) {
  state.lastUndoable = payload ? { ...payload, at: Date.now() } : null;
}

function getUndoable() {
  if (!state.lastUndoable) return null;
  if (Date.now() - state.lastUndoable.at > UNDO_WINDOW_MS) {
    state.lastUndoable = null;
    return null;
  }
  return state.lastUndoable;
}

function setOp(partial) {
  state.current = { ...(state.current || {}), ...partial };
  // Mirror to storage so popup reopens can recover.
  chrome.storage.local.set({ current_operation: state.current });
  broadcast({ type: 'OP_UPDATE', op: state.current });
}

function clearOp() {
  state.current = null;
  state.cancelRequested = false;
  chrome.storage.local.remove('current_operation');
  broadcast({ type: 'OP_UPDATE', op: null });
}

function broadcast(msg) {
  // Send to any open popup. Errors are expected when popup is closed.
  chrome.runtime.sendMessage(msg).catch(() => {});
}

async function handleScan() {
  if (state.current && state.current.status === 'running') {
    return { ok: false, error: 'Operation already running' };
  }
  setOp({
    type: 'scan',
    status: 'running',
    stage: 'starting',
    progress: 0,
    total: 0,
    cancelled: false,
    error: null
  });
  state.cancelRequested = false;

  try {
    const groups = await fetchSenderGroups((p) => {
      if (state.cancelRequested) throw new Error('Cancelled');
      setOp({
        stage: p.stage,
        progress: p.count,
        total: p.total || 0
      });
    });
    await set('scan_results', groups);
    await set('last_scan_time', Date.now());
    setOp({ status: 'done', stage: 'done', progress: groups.length });
    // Auto-clear after a short delay so UI can show "done" briefly.
    setTimeout(clearOp, 1500);
    return { ok: true, count: groups.length };
  } catch (e) {
    setOp({
      status: state.cancelRequested ? 'cancelled' : 'error',
      error: e.message
    });
    setTimeout(clearOp, 1500);
    return { ok: false, error: e.message };
  }
}

async function ensureCanDelete(count) {
  const isPro = await checkProStatus();
  if (isPro) return { ok: true, isPro: true };
  const used = await getDailyDeleteCount();
  if (used + count > FREE_LIMITS.DELETES_PER_DAY) {
    return {
      ok: false,
      reason: 'free_limit',
      used,
      limit: FREE_LIMITS.DELETES_PER_DAY,
      remaining: Math.max(0, FREE_LIMITS.DELETES_PER_DAY - used)
    };
  }
  return { ok: true, isPro: false };
}

async function ensureCanUnsub(count = 1) {
  const isPro = await checkProStatus();
  if (isPro) return { ok: true, isPro: true };
  const used = await getDailyUnsubCount();
  if (used + count > FREE_LIMITS.UNSUBS_PER_DAY) {
    return {
      ok: false,
      reason: 'free_limit',
      used,
      limit: FREE_LIMITS.UNSUBS_PER_DAY,
      remaining: Math.max(0, FREE_LIMITS.UNSUBS_PER_DAY - used)
    };
  }
  return { ok: true, isPro: false };
}

async function handleDeleteSender({ email, messageIds }) {
  if (await isWhitelisted(email)) {
    return { ok: false, error: 'whitelisted', detail: { email } };
  }
  const check = await ensureCanDelete(messageIds.length);
  if (!check.ok) return { ok: false, error: 'free_limit', detail: check };

  const settings = await getSettings();
  setOp({
    type: 'delete',
    status: 'running',
    stage: 'deleting',
    progress: 0,
    total: messageIds.length,
    sender: email,
    cancelled: false,
    error: null
  });
  state.cancelRequested = false;

  const trashedIds = [];
  try {
    const CHUNK = 500;
    for (let i = 0; i < messageIds.length; i += CHUNK) {
      if (state.cancelRequested) throw new Error('Cancelled');
      const chunk = messageIds.slice(i, i + CHUNK);
      if (settings.trash_instead_of_delete) {
        await trashMessages(chunk);
        trashedIds.push(...chunk);
      } else {
        await deleteMessages(chunk);
      }
      await incrementDailyDeleteCount(chunk.length);
      setOp({ progress: Math.min(i + CHUNK, messageIds.length) });
    }
    // Update cached scan results
    await removeSenderFromCache(email);
    setOp({ status: 'done' });
    setTimeout(clearOp, 1500);
    setUndoable(trashedIds.length > 0
      ? { messageIds: trashedIds, sender: email }
      : null);
    return {
      ok: true,
      deleted: messageIds.length,
      undoable: trashedIds.length > 0
    };
  } catch (e) {
    setOp({
      status: state.cancelRequested ? 'cancelled' : 'error',
      error: e.message
    });
    setTimeout(clearOp, 1500);
    return { ok: false, error: e.message };
  }
}

async function removeSenderFromCache(email) {
  const cached = (await get('scan_results')) || [];
  const next = cached.filter((g) => g.email !== email);
  await set('scan_results', next);
}

async function handleDeleteOld({ days, keepStarred, keepUnread }) {
  const isPro = await checkProStatus();
  if (!isPro) {
    return { ok: false, error: 'pro_required' };
  }
  const settings = await getSettings();
  setOp({
    type: 'delete_old',
    status: 'running',
    stage: 'listing',
    progress: 0,
    total: 0,
    cancelled: false,
    error: null
  });
  state.cancelRequested = false;

  try {
    const whitelist = await getWhitelist();
    let query = buildOlderThanQuery(days, { keepStarred, keepUnread });
    // Gmail search supports negative `from:` clauses chained with spaces; cap
    // to a reasonable number so we don't blow past the search query length.
    const excludes = whitelist.slice(0, 30).map((e) => `-from:${e}`).join(' ');
    if (excludes) query += ' ' + excludes;
    const messages = await fetchAllMessages(query, (n) => {
      if (state.cancelRequested) throw new Error('Cancelled');
      setOp({ stage: 'listing', progress: n });
    });
    setOp({ stage: 'deleting', progress: 0, total: messages.length });
    const ids = messages.map((m) => m.id);
    const trashedIds = [];
    const CHUNK = 500;
    for (let i = 0; i < ids.length; i += CHUNK) {
      if (state.cancelRequested) throw new Error('Cancelled');
      const chunk = ids.slice(i, i + CHUNK);
      if (settings.trash_instead_of_delete) {
        await trashMessages(chunk);
        trashedIds.push(...chunk);
      } else {
        await deleteMessages(chunk);
      }
      await incrementDailyDeleteCount(chunk.length);
      setOp({ progress: Math.min(i + CHUNK, ids.length) });
    }
    setOp({ status: 'done' });
    setTimeout(clearOp, 1500);
    setUndoable(trashedIds.length > 0
      ? { messageIds: trashedIds, sender: null }
      : null);
    return {
      ok: true,
      deleted: ids.length,
      undoable: trashedIds.length > 0
    };
  } catch (e) {
    setOp({
      status: state.cancelRequested ? 'cancelled' : 'error',
      error: e.message
    });
    setTimeout(clearOp, 1500);
    return { ok: false, error: e.message };
  }
}

async function handleUnsubscribe({ email, unsubscribeUrl, messageIds }) {
  const check = await ensureCanUnsub(1);
  if (!check.ok) return { ok: false, error: 'free_limit', detail: check };

  try {
    const result = await unsubscribeFromSender(unsubscribeUrl, email);
    await incrementDailyUnsubCount(1);
    const settings = await getSettings();
    // If setting enabled, also trash all emails from this sender.
    let undoable = false;
    if (settings.auto_unsubscribe && messageIds && messageIds.length > 0) {
      await trashMessages(messageIds);
      await incrementDailyDeleteCount(messageIds.length);
      await removeSenderFromCache(email);
      setUndoable({ messageIds, sender: email });
      undoable = true;
    }
    return { ok: true, result, undoable };
  } catch (e) {
    return { ok: false, error: e.message };
  }
}

async function handleEmptyTrash() {
  setOp({
    type: 'empty_trash',
    status: 'running',
    stage: 'listing',
    progress: 0,
    total: 0,
    cancelled: false,
    error: null
  });
  state.cancelRequested = false;
  try {
    const count = await emptyTrash((p) => {
      if (state.cancelRequested) throw new Error('Cancelled');
      setOp({ stage: p.stage, progress: p.count, total: p.total || 0 });
    });
    await incrementDailyDeleteCount(count);
    setOp({ status: 'done', progress: count });
    setTimeout(clearOp, 1500);
    // Emptying Trash is permanent — invalidate any pending undo so we
    // don't try to recover IDs that no longer exist.
    setUndoable(null);
    return { ok: true, deleted: count };
  } catch (e) {
    setOp({
      status: state.cancelRequested ? 'cancelled' : 'error',
      error: e.message
    });
    setTimeout(clearOp, 1500);
    return { ok: false, error: e.message };
  }
}

function handleStop() {
  state.cancelRequested = true;
  return { ok: true };
}

async function handleLargeScan({ minMB }) {
  if (state.current && state.current.status === 'running') {
    return { ok: false, error: 'Operation already running' };
  }
  setOp({
    type: 'large_scan',
    status: 'running',
    stage: 'listing',
    progress: 0,
    total: 0,
    cancelled: false,
    error: null
  });
  state.cancelRequested = false;
  try {
    const results = await fetchLargeEmails(minMB, 100, (p) => {
      if (state.cancelRequested) throw new Error('Cancelled');
      setOp({ stage: p.stage, progress: p.count, total: p.total || 0 });
    });
    setOp({ status: 'done', progress: results.length });
    setTimeout(clearOp, 1000);
    return { ok: true, results };
  } catch (e) {
    setOp({
      status: state.cancelRequested ? 'cancelled' : 'error',
      error: e.message
    });
    setTimeout(clearOp, 1500);
    return { ok: false, error: e.message };
  }
}

async function handleDeleteLargeIds({ ids }) {
  if (!ids || ids.length === 0) return { ok: false, error: 'no_ids' };
  const check = await ensureCanDelete(ids.length);
  if (!check.ok) return { ok: false, error: 'free_limit', detail: check };
  const settings = await getSettings();
  setOp({
    type: 'delete',
    status: 'running',
    stage: 'deleting',
    progress: 0,
    total: ids.length,
    sender: null,
    cancelled: false,
    error: null
  });
  state.cancelRequested = false;
  const trashedIds = [];
  try {
    const CHUNK = 500;
    for (let i = 0; i < ids.length; i += CHUNK) {
      if (state.cancelRequested) throw new Error('Cancelled');
      const chunk = ids.slice(i, i + CHUNK);
      if (settings.trash_instead_of_delete) {
        await trashMessages(chunk);
        trashedIds.push(...chunk);
      } else {
        await deleteMessages(chunk);
      }
      await incrementDailyDeleteCount(chunk.length);
      setOp({ progress: Math.min(i + CHUNK, ids.length) });
    }
    setOp({ status: 'done' });
    setTimeout(clearOp, 1500);
    setUndoable(trashedIds.length > 0 ? { messageIds: trashedIds, sender: null } : null);
    return { ok: true, deleted: ids.length, undoable: trashedIds.length > 0 };
  } catch (e) {
    setOp({
      status: state.cancelRequested ? 'cancelled' : 'error',
      error: e.message
    });
    setTimeout(clearOp, 1500);
    return { ok: false, error: e.message };
  }
}

async function handleUndoLast() {
  const undo = getUndoable();
  if (!undo) return { ok: false, error: 'nothing_to_undo' };
  try {
    await untrashMessages(undo.messageIds);
    const restored = undo.messageIds.length;
    setUndoable(null);
    return { ok: true, restored, sender: undo.sender };
  } catch (e) {
    return { ok: false, error: e.message };
  }
}

async function handleGetStatus() {
  const op = state.current || (await get('current_operation')) || null;
  return { ok: true, op };
}

// Message router
chrome.runtime.onMessage.addListener((msg, sender, sendResponse) => {
  (async () => {
    try {
      switch (msg.type) {
        case 'START_SCAN':
          sendResponse(await handleScan());
          break;
        case 'DELETE_SENDER':
          sendResponse(await handleDeleteSender(msg.payload));
          break;
        case 'DELETE_OLD':
          sendResponse(await handleDeleteOld(msg.payload));
          break;
        case 'UNSUBSCRIBE':
          sendResponse(await handleUnsubscribe(msg.payload));
          break;
        case 'EMPTY_TRASH':
          sendResponse(await handleEmptyTrash());
          break;
        case 'STOP_OPERATION':
          sendResponse(handleStop());
          break;
        case 'UNDO_LAST':
          sendResponse(await handleUndoLast());
          break;
        case 'LARGE_SCAN':
          sendResponse(await handleLargeScan(msg.payload || {}));
          break;
        case 'DELETE_IDS':
          sendResponse(await handleDeleteLargeIds(msg.payload || {}));
          break;
        case 'SCHEDULE_UPDATED':
          await reconcileScheduleAlarm();
          sendResponse({ ok: true });
          break;
        case 'GET_STATUS':
          sendResponse(await handleGetStatus());
          break;
        case 'OPEN_POPUP':
          // Content script asked to open the popup. MV3 cannot do this from
          // a service worker directly; the user must click the action icon.
          // We'll just focus the extension's tab.
          sendResponse({ ok: false, error: 'click_action' });
          break;
        default:
          sendResponse({ ok: false, error: 'unknown_message' });
      }
    } catch (e) {
      sendResponse({ ok: false, error: e.message });
    }
  })();
  return true; // keep channel open for async response
});

const SCHEDULE_ALARM = 'gbc_weekly_clean';

/**
 * Calculate the next firing time for the weekly clean. Picks the next
 * occurrence of (dayOfWeek) at 03:00 local time so it runs in the user's
 * off-hours.
 */
function nextRunTime(dayOfWeek) {
  const now = new Date();
  const target = new Date(now);
  const delta = (dayOfWeek - now.getDay() + 7) % 7;
  target.setDate(now.getDate() + (delta === 0 ? 7 : delta));
  target.setHours(3, 0, 0, 0);
  return target.getTime();
}

async function reconcileScheduleAlarm() {
  const sched = await getSchedule();
  await chrome.alarms.clear(SCHEDULE_ALARM);
  if (!sched.enabled) return;
  const isPro = await checkProStatus();
  if (!isPro) {
    await setSchedule({ enabled: false });
    return;
  }
  const when = nextRunTime(sched.dayOfWeek);
  // periodInMinutes ensures it keeps firing weekly without re-registering.
  chrome.alarms.create(SCHEDULE_ALARM, {
    when,
    periodInMinutes: 60 * 24 * 7
  });
}

chrome.alarms.onAlarm.addListener(async (alarm) => {
  if (alarm.name !== SCHEDULE_ALARM) return;
  const isPro = await checkProStatus();
  if (!isPro) {
    await setSchedule({ enabled: false });
    await chrome.alarms.clear(SCHEDULE_ALARM);
    return;
  }
  const sched = await getSchedule();
  if (!sched.enabled) return;
  try {
    await handleDeleteOld({
      days: sched.cutoffDays,
      keepStarred: true,
      keepUnread: true
    });
    await setSchedule({ lastRunAt: Date.now() });
  } catch (e) {
    console.error('[GBC] scheduled clean failed', e);
  }
});

chrome.runtime.onInstalled.addListener(() => {
  reconcileScheduleAlarm();
});
chrome.runtime.onStartup.addListener(() => {
  reconcileScheduleAlarm();
});

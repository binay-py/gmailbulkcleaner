// storage.js - chrome.storage.local wrapper

const DEFAULT_SETTINGS = {
  trash_instead_of_delete: true,
  confirm_before_delete: true,
  auto_unsubscribe: false
};

export async function get(key) {
  const result = await chrome.storage.local.get(key);
  return result[key];
}

export async function set(key, value) {
  await chrome.storage.local.set({ [key]: value });
}

export async function getMany(keys) {
  return await chrome.storage.local.get(keys);
}

export async function clear() {
  await chrome.storage.local.clear();
}

export async function getSettings() {
  const stored = await get('settings');
  return { ...DEFAULT_SETTINGS, ...(stored || {}) };
}

export async function updateSettings(partial) {
  const current = await getSettings();
  const next = { ...current, ...partial };
  await set('settings', next);
  return next;
}

function todayISO() {
  return new Date().toISOString().slice(0, 10);
}

/**
 * Get today's delete count. Resets if date changed.
 */
export async function getDailyDeleteCount() {
  const { daily_delete_count, daily_delete_date } = await getMany([
    'daily_delete_count',
    'daily_delete_date'
  ]);
  const today = todayISO();
  if (daily_delete_date !== today) {
    await chrome.storage.local.set({
      daily_delete_count: 0,
      daily_delete_date: today
    });
    return 0;
  }
  return daily_delete_count || 0;
}

export async function incrementDailyDeleteCount(amount = 1) {
  const current = await getDailyDeleteCount();
  const next = current + amount;
  await chrome.storage.local.set({
    daily_delete_count: next,
    daily_delete_date: todayISO()
  });
  return next;
}

export async function getDailyUnsubCount() {
  const { daily_unsub_count, daily_unsub_date } = await getMany([
    'daily_unsub_count',
    'daily_unsub_date'
  ]);
  const today = todayISO();
  if (daily_unsub_date !== today) {
    await chrome.storage.local.set({
      daily_unsub_count: 0,
      daily_unsub_date: today
    });
    return 0;
  }
  return daily_unsub_count || 0;
}

export async function incrementDailyUnsubCount(amount = 1) {
  const current = await getDailyUnsubCount();
  const next = current + amount;
  await chrome.storage.local.set({
    daily_unsub_count: next,
    daily_unsub_date: todayISO()
  });
  return next;
}

/**
 * Check pro status. Honors pro_expiry if set.
 */
export async function checkProStatus() {
  const { is_pro, pro_expiry } = await getMany(['is_pro', 'pro_expiry']);
  if (!is_pro) return false;
  if (pro_expiry && Date.now() > pro_expiry) {
    await chrome.storage.local.set({ is_pro: false });
    return false;
  }
  return true;
}

export async function activatePro(durationMs = 1000 * 60 * 60 * 24 * 30) {
  await chrome.storage.local.set({
    is_pro: true,
    pro_expiry: Date.now() + durationMs
  });
}

export const FREE_LIMITS = {
  DELETES_PER_DAY: 50,
  UNSUBS_PER_DAY: 5
};

/* ---- Whitelist (never-delete senders) ---- */

function normaliseEmail(e) {
  return (e || '').trim().toLowerCase();
}

export async function getWhitelist() {
  return (await get('whitelist')) || [];
}

export async function addToWhitelist(email) {
  const e = normaliseEmail(email);
  if (!e || !e.includes('@')) throw new Error('Enter a valid email address');
  const list = await getWhitelist();
  if (list.includes(e)) return list;
  list.push(e);
  await set('whitelist', list);
  return list;
}

export async function removeFromWhitelist(email) {
  const e = normaliseEmail(email);
  const list = (await getWhitelist()).filter((x) => x !== e);
  await set('whitelist', list);
  return list;
}

export async function isWhitelisted(email) {
  const e = normaliseEmail(email);
  if (!e) return false;
  const list = await getWhitelist();
  return list.includes(e);
}

/* ---- Schedule (Pro: weekly auto-clean) ---- */

const DEFAULT_SCHEDULE = {
  enabled: false,
  dayOfWeek: 0,       // 0 = Sun … 6 = Sat
  cutoffDays: 90,
  lastRunAt: null
};

export async function getSchedule() {
  const stored = await get('schedule');
  return { ...DEFAULT_SCHEDULE, ...(stored || {}) };
}

export async function setSchedule(partial) {
  const next = { ...(await getSchedule()), ...partial };
  await set('schedule', next);
  return next;
}

// popup.js — UI router and event handling

import {
  getAuthToken,
  getCurrentUserEmail,
  logout,
  isSignedIntoGmail
} from './oauth.js';
import {
  get,
  set,
  getMany,
  getSettings,
  updateSettings,
  getDailyDeleteCount,
  checkProStatus,
  activatePro,
  getWhitelist,
  addToWhitelist,
  removeFromWhitelist,
  getSchedule,
  setSchedule,
  FREE_LIMITS
} from './storage.js';

// ---- State ----
const state = {
  user_email: null,
  scan_results: [], // array of sender groups
  filtered: [],
  filter: 'all',
  sort: 'count',
  search: '',
  selected: new Set(), // sender emails
  oldDays: 90,
  deleted_session: 0,
  is_pro: false,
  selected_plan: 'yearly',
  // Large-emails screen
  largeMinMB: 10,
  largeResults: [],
  largeSelected: new Set(),
  last_scan_time: null
};

const AVATAR_COLORS = [
  '#4285F4', '#34A853', '#FBBC04', '#EA4335',
  '#9C27B0', '#FF6F00', '#0097A7', '#5E35B1',
  '#43A047', '#FB8C00', '#E53935', '#3949AB',
  '#00ACC1', '#7CB342', '#D81B60', '#6D4C41',
  '#1E88E5', '#8E24AA', '#039BE5', '#00897B',
  '#C0CA33', '#F4511E', '#546E7A', '#8D6E63',
  '#FF7043', '#26A69A'
];

// SVG icons for the per-sender row action buttons. Parsed once into template
// nodes so each row build clones a node instead of re-parsing an HTML string.
const ICON_SVG = {
  unsub: '<svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M3 7h13v6"/><path d="M3 7l8 6 5-3.7"/><path d="M3 7v10h10"/><line x1="17" y1="15" x2="22" y2="20"/><line x1="22" y1="15" x2="17" y2="20"/></svg>',
  trash: '<svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><polyline points="3 6 5 6 21 6"/><path d="M19 6v14a2 2 0 0 1-2 2H7a2 2 0 0 1-2-2V6m3 0V4a2 2 0 0 1 2-2h4a2 2 0 0 1 2 2v2"/><line x1="10" y1="11" x2="10" y2="17"/><line x1="14" y1="11" x2="14" y2="17"/></svg>'
};
const ICON_NODES = {};
{
  const tpl = document.createElement('template');
  for (const [name, svg] of Object.entries(ICON_SVG)) {
    tpl.innerHTML = svg;
    ICON_NODES[name] = tpl.content.firstElementChild;
  }
}
const icon = (name) => ICON_NODES[name].cloneNode(true);

// Resolved logo URL per apex domain (null = no provider had one). Lets a row
// rebuilt during scrolling reuse the result instead of re-walking the provider
// fallback chain and re-issuing network requests every frame.
const logoCache = new Map();

/**
 * Build a logo <img> for a sender domain, trying Clearbit -> DuckDuckGo ->
 * Google S2 in turn; if all fail the <img> removes itself so the colored
 * letter shows through. Returns null when the domain is known to have no logo.
 */
function makeLogoImg(domain) {
  // Many newsletter senders use subdomains like e.acme.com, mail.acme.com,
  // newsletter.acme.com etc. Strip the mailer subdomain to improve hit rate.
  const apex = stripMailerSubdomain(domain);

  const img = document.createElement('img');
  img.className = 'sender-favicon';
  img.alt = '';
  img.referrerPolicy = 'no-referrer';

  if (logoCache.has(apex)) {
    const cached = logoCache.get(apex);
    if (!cached) return null;
    img.src = cached;
    return img;
  }

  const sources = [
    `https://logo.clearbit.com/${apex}?size=64`,
    `https://icons.duckduckgo.com/ip3/${apex}.ico`,
    `https://www.google.com/s2/favicons?domain=${encodeURIComponent(apex)}&sz=64`
  ];
  let idx = 0;
  img.onload = () => { logoCache.set(apex, sources[idx]); };
  img.onerror = () => {
    idx += 1;
    if (idx < sources.length) {
      img.src = sources[idx];
    } else {
      logoCache.set(apex, null);
      img.remove();
    }
  };
  img.src = sources[0];
  return img;
}

const MAILER_SUBDOMAINS = new Set([
  'mail', 'email', 'e', 'em', 'news', 'newsletter', 'notify',
  'notifications', 'updates', 'm', 'reply', 'noreply', 'no-reply',
  'mg', 'mailer', 'eml', 'go', 'send', 'sendgrid', 'amazonses'
]);

function stripMailerSubdomain(domain) {
  const parts = domain.split('.');
  if (parts.length < 3) return domain;
  const first = parts[0].toLowerCase();
  if (MAILER_SUBDOMAINS.has(first)) {
    return parts.slice(1).join('.');
  }
  return domain;
}

function relativeTime(ts) {
  if (!ts) return '';
  const diff = Date.now() - ts;
  const day = 24 * 60 * 60 * 1000;
  const days = Math.floor(diff / day);
  if (days < 1) return 'today';
  if (days < 2) return 'yesterday';
  if (days < 7) return `${days}d ago`;
  if (days < 30) return `${Math.floor(days / 7)}w ago`;
  if (days < 365) return `${Math.floor(days / 30)}mo ago`;
  return `${Math.floor(days / 365)}y ago`;
}

function colorForEmail(email) {
  const c = (email || 'a').charAt(0).toLowerCase().charCodeAt(0) - 97;
  return AVATAR_COLORS[Math.abs(c) % AVATAR_COLORS.length];
}

// ---- Router ----
const SCREENS = [
  'login', 'home', 'scanning', 'senders',
  'old', 'deleting', 'unsub', 'settings', 'upgrade', 'help',
  'large', 'whitelist'
];
function showScreen(name) {
  for (const s of SCREENS) {
    const el = document.getElementById(`screen-${s}`);
    if (!el) continue;
    el.hidden = s !== name;
  }
}

// ---- Toast ----
// action: optional { label, onClick }. When present, toast lingers longer so
// the user has time to react (e.g. tap Undo on a bulk delete).
function toast(msg, kind = '', action = null) {
  const el = document.getElementById('toast');
  el.className = 'toast' + (kind ? ' ' + kind : '');
  el.hidden = false;
  el.textContent = '';

  const text = document.createElement('span');
  text.className = 'toast-text';
  text.textContent = msg;
  el.appendChild(text);

  clearTimeout(toast._t);

  if (action) {
    const btn = document.createElement('button');
    btn.className = 'toast-action';
    btn.type = 'button';
    btn.textContent = action.label;
    btn.addEventListener('click', () => {
      clearTimeout(toast._t);
      el.hidden = true;
      action.onClick();
    });
    el.appendChild(btn);
    toast._t = setTimeout(() => { el.hidden = true; }, 8000);
  } else {
    toast._t = setTimeout(() => { el.hidden = true; }, 2600);
  }
}

// ---- Confirm modal ----
function confirmDialog({ title = 'Confirm', body = '', okText = 'Delete', okClass = 'btn btn-danger' } = {}) {
  return new Promise((resolve) => {
    const modal = document.getElementById('modal-confirm');
    document.getElementById('modal-title').textContent = title;
    document.getElementById('modal-body').textContent = body;
    const ok = document.getElementById('modal-ok');
    const cancel = document.getElementById('modal-cancel');
    ok.textContent = okText;
    ok.className = okClass;
    modal.hidden = false;
    const cleanup = (val) => {
      modal.hidden = true;
      ok.removeEventListener('click', onOk);
      cancel.removeEventListener('click', onCancel);
      resolve(val);
    };
    const onOk = () => cleanup(true);
    const onCancel = () => cleanup(false);
    ok.addEventListener('click', onOk);
    cancel.addEventListener('click', onCancel);
  });
}

// ---- Background bridge ----
function send(type, payload) {
  return new Promise((resolve, reject) => {
    chrome.runtime.sendMessage({ type, payload }, (response) => {
      if (chrome.runtime.lastError) {
        reject(new Error(chrome.runtime.lastError.message));
        return;
      }
      resolve(response);
    });
  });
}

// Listen for progress updates from background
chrome.runtime.onMessage.addListener((msg) => {
  if (msg.type === 'OP_UPDATE') {
    handleOpUpdate(msg.op);
  }
});

function handleOpUpdate(op) {
  if (!op) return;
  if (op.type === 'scan' || op.type === 'large_scan') {
    const title = document.getElementById('scan-title');
    const sub = document.getElementById('scan-sub');
    if (op.type === 'large_scan') {
      if (op.stage === 'listing') {
        title.textContent = `Finding large emails... ${op.progress}`;
        sub.textContent = 'Listing candidates';
      } else if (op.stage === 'fetching') {
        title.textContent = `Measuring... ${op.progress} / ${op.total}`;
        sub.textContent = 'Reading sizes';
      } else if (op.stage === 'done') {
        title.textContent = `Done! ${op.progress} found`;
        sub.textContent = '';
      }
      return;
    }
    if (op.stage === 'listing') {
      title.textContent = `Scanning... ${op.progress} found`;
      sub.textContent = 'Listing message IDs';
    } else if (op.stage === 'fetching') {
      title.textContent = `Reading messages... ${op.progress} / ${op.total}`;
      sub.textContent = 'Grouping by sender';
    } else if (op.stage === 'done') {
      title.textContent = `Done! ${op.progress} senders found`;
      sub.textContent = '';
    }
  } else if (op.type === 'delete' || op.type === 'delete_old' || op.type === 'empty_trash') {
    const title = document.getElementById('delete-title');
    const fill = document.getElementById('delete-fill');
    const counter = document.getElementById('delete-count');
    if (op.type === 'empty_trash') {
      title.textContent = op.stage === 'listing'
        ? 'Finding emails in Trash...'
        : 'Emptying Trash...';
    } else if (op.sender) {
      title.textContent = `Deleting from ${op.sender}...`;
    } else {
      title.textContent = op.stage === 'listing' ? 'Finding old emails...' : 'Deleting emails...';
    }
    const pct = op.total ? Math.min(100, (op.progress / op.total) * 100) : 0;
    fill.style.width = pct + '%';
    counter.textContent = `${op.progress} / ${op.total || '?'}`;
  }
}

// ---- Init / Auth gating ----
function setLoginUI(mode, opts = {}) {
  // mode: 'checking' | 'not-signed-in' | 'needs-grant' | 'error'
  const statusEl = document.getElementById('login-status');
  const notSignedIn = document.getElementById('login-not-signed-in');
  const needsGrant = document.getElementById('login-needs-grant');
  const textEl = statusEl.querySelector('.login-status-text');
  const spinner = statusEl.querySelector('.spinner');

  statusEl.hidden = false;
  notSignedIn.hidden = true;
  needsGrant.hidden = true;
  statusEl.classList.remove('error', 'checking');

  if (mode === 'checking') {
    statusEl.classList.add('checking');
    spinner.style.display = '';
    textEl.textContent = opts.text || 'Checking Gmail login...';
  } else if (mode === 'not-signed-in') {
    statusEl.classList.add('error');
    spinner.style.display = 'none';
    textEl.textContent = 'Not signed into Gmail';
    notSignedIn.hidden = false;
  } else if (mode === 'needs-grant') {
    statusEl.hidden = true;
    const row = document.getElementById('login-detected-row');
    if (opts.email) {
      document.getElementById('login-detected-email').textContent = opts.email;
      row.hidden = false;
    } else {
      row.hidden = true;
    }
    needsGrant.hidden = false;
  } else if (mode === 'error') {
    statusEl.classList.add('error');
    spinner.style.display = 'none';
    textEl.textContent = opts.text || 'Something went wrong';
  }
}

async function tryAutoProceed() {
  // 1) Cross-browser check: is the user logged into Gmail in this browser?
  //    Works in Chrome AND Brave/Edge/other Chromium browsers because it
  //    reads cookies on google.com instead of relying on a synced profile.
  const signedIn = await isSignedIntoGmail();
  if (!signedIn) {
    setLoginUI('not-signed-in');
    return false;
  }

  // 2) Try a silent OAuth token — works if the extension was previously granted.
  try {
    await getAuthToken(false);
    await getCurrentUserEmail();
    await hydrateHome();
    return true;
  } catch (_) {
    // Signed into Gmail but extension hasn't been granted yet.
    setLoginUI('needs-grant', { email: '' });
    return false;
  }
}

async function init() {
  showScreen('login');
  setLoginUI('checking');

  const ok = await tryAutoProceed();
  if (!ok) return;

  // Recover any running op
  const status = await send('GET_STATUS');
  if (status?.op?.status === 'running') {
    if (status.op.type === 'scan') showScreen('scanning');
    else showScreen('deleting');
    handleOpUpdate(status.op);
  } else {
    showScreen('home');
  }
}

async function hydrateHome() {
  try {
    const email = (await get('user_email')) || (await getCurrentUserEmail());
    state.user_email = email;
    document.getElementById('user-email').textContent = email || '';
    const avatarEl = document.getElementById('user-avatar');
    avatarEl.textContent = (email || '?').charAt(0).toUpperCase();
    avatarEl.style.background = colorForEmail(email);
  } catch (e) {
    // can't fetch email — fall back to login
    showScreen('login');
    return;
  }
  await syncHomeCards();
}

/**
 * Read scan_results + Pro status from storage and repaint the home screen:
 * the three stat cards, welcome card, Pro pills, account badge and upgrade
 * banner. Shared by hydrateHome() and refreshUI() so the two never drift.
 */
async function syncHomeCards() {
  state.is_pro = await checkProStatus();
  const { scan_results, last_scan_time } = await getMany(['scan_results', 'last_scan_time']);
  state.scan_results = scan_results || [];
  state.last_scan_time = last_scan_time || null;

  const senderCount = state.scan_results.length;
  const emailCount = state.scan_results.reduce((s, g) => s + g.count, 0);
  document.getElementById('stat-senders').textContent = senderCount.toLocaleString();
  document.getElementById('stat-scanned').textContent = emailCount.toLocaleString();
  const deletedEl = document.getElementById('stat-deleted');
  deletedEl.textContent = state.deleted_session.toLocaleString();
  deletedEl.classList.toggle('positive', state.deleted_session > 0);

  // Hide the stats row entirely until the first scan completes. Three big
  // zeros pre-scan reads as a failure dashboard; the welcome card carries
  // the empty-state message on its own.
  const statsRow = document.getElementById('stats-row');
  if (statsRow) statsRow.hidden = senderCount === 0;

  const welcome = document.getElementById('welcome-card');
  if (welcome) welcome.hidden = senderCount > 0;

  refreshCardSubtitles();

  const statusEl = document.getElementById('user-status');
  if (statusEl) {
    statusEl.textContent = state.is_pro ? 'Pro · Unlimited' : 'Free plan';
    statusEl.classList.toggle('pro', state.is_pro);
  }
  updateProPills();
  await refreshUpgradeBanner();
}

/**
 * Inject post-scan numbers into the home action card subtitles so the dashboard
 * feels personalized instead of static. Falls back to the generic copy when
 * no scan has run yet.
 */
function refreshCardSubtitles() {
  const senders = state.scan_results;
  const scanSub = document.getElementById('sub-scan');
  const oldSub = document.getElementById('sub-old');
  const unsubSub = document.getElementById('sub-unsub');

  if (scanSub) {
    scanSub.textContent = state.last_scan_time
      ? `Last scan ${relativeTime(state.last_scan_time)}`
      : 'Find all senders';
  }

  if (oldSub) {
    if (senders.length === 0) {
      oldSub.textContent = 'By date range';
    } else {
      const cutoff = Date.now() - state.oldDays * 24 * 60 * 60 * 1000;
      let n = 0;
      for (const g of senders) {
        if (g.latestDate && g.latestDate < cutoff) n += g.count;
      }
      oldSub.textContent = n > 0
        ? `~${n.toLocaleString()} older than ${state.oldDays}d`
        : 'No old emails found';
    }
  }

  if (unsubSub) {
    if (senders.length === 0) {
      unsubSub.textContent = 'From newsletters';
    } else {
      const n = senders.filter((g) => g.hasUnsubscribeLink).length;
      unsubSub.textContent = n > 0
        ? `${n} newsletters detected`
        : 'No newsletters found';
    }
  }
}

function updateProPills() {
  document.querySelectorAll('.pro-pill').forEach((p) => {
    p.style.display = state.is_pro ? 'none' : '';
  });
}

/**
 * Re-read state from storage, repaint the home cards, and redraw whichever
 * list screen is visible. Call after every action that mutates inbox state.
 */
async function refreshUI() {
  await syncHomeCards();
  applyFilterSort();
  updateBulkBar();
  if (!document.getElementById('screen-senders').hidden) {
    renderList();
  }
  if (!document.getElementById('screen-unsub').hidden) {
    openUnsubScreen();
  }
}

async function refreshUpgradeBanner() {
  const banner = document.getElementById('upgrade-banner');
  if (state.is_pro) { banner.hidden = true; return; }
  const used = await getDailyDeleteCount();
  const limit = FREE_LIMITS.DELETES_PER_DAY;
  const remaining = Math.max(0, limit - used);
  const textEl = document.getElementById('upgrade-text');
  const ctaEl = banner.querySelector('[data-action="upgrade"]');

  // Switch copy based on the user's current emotional state:
  // - Just cleaned something this session → value pitch (auto-clean)
  // - Close to or past the daily cap → urgency pitch (unlock)
  // - Cold (no activity) → quiet usage counter
  if (remaining <= 0) {
    textEl.textContent = `Daily free limit hit — go unlimited`;
    if (ctaEl) ctaEl.textContent = 'Unlock Pro';
    banner.classList.add('hot');
  } else if (state.deleted_session > 0) {
    const plural = state.deleted_session === 1 ? 'email' : 'emails';
    textEl.textContent = `Cleaned ${state.deleted_session} ${plural} — keep it clean weekly`;
    if (ctaEl) ctaEl.textContent = 'Automate';
    banner.classList.remove('hot');
  } else if (remaining <= Math.ceil(limit * 0.2)) {
    textEl.textContent = `Only ${remaining} free deletes left today`;
    if (ctaEl) ctaEl.textContent = 'Upgrade';
    banner.classList.add('hot');
  } else {
    textEl.textContent = `${used}/${limit} free deletes used today`;
    if (ctaEl) ctaEl.textContent = 'Upgrade';
    banner.classList.remove('hot');
  }
  banner.hidden = false;
}

// ---- Login screen actions ----
document.getElementById('btn-open-gmail').addEventListener('click', () => {
  chrome.tabs.create({ url: 'https://mail.google.com/' });
});

document.getElementById('btn-recheck').addEventListener('click', async () => {
  setLoginUI('checking', { text: 'Re-checking...' });
  const ok = await tryAutoProceed();
  if (ok) showScreen('home');
});

document.getElementById('btn-grant').addEventListener('click', async () => {
  setLoginUI('checking', { text: 'Requesting access...' });
  try {
    await getAuthToken(true);
    await getCurrentUserEmail();
    await hydrateHome();
    showScreen('home');
    if (state.scan_results.length === 0) {
      setTimeout(() => toast('Tap Scan Inbox to get started', 'success'), 400);
    }
  } catch (e) {
    setLoginUI('error', { text: e.message || 'Sign-in failed' });
  }
});

// ---- Topbar ----
async function doSignOut(body = '') {
  if (!(await confirmDialog({ title: 'Sign out?', body, okText: 'Sign out' }))) return;
  await logout();
  showScreen('login');
}
document.getElementById('btn-logout').addEventListener('click', () =>
  doSignOut('You can sign back in any time.'));

// ---- Home actions ----
document.querySelectorAll('[data-action]').forEach((btn) => {
  btn.addEventListener('click', () => {
    const action = btn.dataset.action;
    switch (action) {
      case 'scan': startScan(); break;
      case 'old': openOldScreen(); break;
      case 'unsub': openUnsubScreen(); break;
      case 'settings': openSettings(); break;
      case 'upgrade': showScreen('upgrade'); break;
      case 'large': openLargeScreen(); break;
      case 'empty': runEmptyTrash(); break;
    }
  });
});

document.querySelectorAll('[data-back]').forEach((btn) => {
  btn.addEventListener('click', () => showScreen(btn.dataset.back));
});

// Clickable stat cards — jump to the sender list, or start a scan if none yet
document.querySelectorAll('[data-stat-nav]').forEach((el) => {
  el.addEventListener('click', () => {
    if (state.scan_results.length > 0) openSenderList();
    else startScan();
  });
});

// ---- Scan ----
/**
 * Detect token-expiry / not-signed-in errors and offer re-auth instead of
 * showing a raw API error to the user. Returns true if the error was an
 * auth issue that we handled (caller should bail).
 */
async function handleAuthError(err) {
  if (!err) return false;
  const msg = (err.error || err.message || '').toString();
  if (/token expired|not signed in|insufficient/i.test(msg)) {
    toast('Session expired — please sign in again', 'error');
    setTimeout(async () => {
      await logout();
      showScreen('login');
      setLoginUI('needs-grant', { email: '' });
    }, 800);
    return true;
  }
  return false;
}

async function startScan() {
  const { last_scan_time } = await getMany(['last_scan_time']);
  if (last_scan_time && Date.now() - last_scan_time < 60 * 60 * 1000 && state.scan_results.length > 0) {
    const useCache = await confirmDialog({
      title: 'Use cached results?',
      body: `You scanned recently and ${state.scan_results.length} senders are cached.`,
      okText: 'Use cache',
      okClass: 'btn btn-primary'
    });
    if (useCache) {
      openSenderList();
      return;
    }
  }
  showScreen('scanning');
  const result = await send('START_SCAN');
  if (!result?.ok) {
    if (await handleAuthError(result)) return;
    toast(result?.error || 'Scan failed', 'error');
    showScreen('home');
    return;
  }
  await hydrateHome();
  openSenderList();
}

document.getElementById('btn-cancel-scan').addEventListener('click', async () => {
  await send('STOP_OPERATION');
  showScreen('home');
});

document.getElementById('btn-rescan').addEventListener('click', () => {
  startScan();
});

// ---- Sender list (virtualized) ----
const ROW_H = 64;
const listContainer = document.querySelector('.sender-list-container');
const listEl = document.getElementById('sender-list');

function openSenderList() {
  showScreen('senders');
  refreshFilterTabCounts();
  applyFilterSort();
  renderList();
  updateBulkBar();
  listContainer.scrollTop = 0;
}

// Filters that produce no matches feel broken when clicked. Dim them so the
// user knows not to bother, but leave them clickable for transparency.
const FILTER_PREDICATES = {
  all: () => true,
  newsletter: (g) => g.isNewsletter,
  social: (g) => /facebook|twitter|linkedin|instagram|tiktok|reddit|pinterest|snapchat/i.test(g.email),
  promo: (g) => /sale|promo|offer|deal|discount|marketing/i.test(g.sampleSubject || '') || g.isNewsletter
};
function refreshFilterTabCounts() {
  document.querySelectorAll('#filter-tabs .tab').forEach((tab) => {
    const f = tab.dataset.filter;
    const pred = FILTER_PREDICATES[f] || (() => true);
    const n = state.scan_results.filter(pred).length;
    tab.classList.toggle('empty', n === 0 && f !== 'all');
    tab.title = n === 0 ? 'No senders match this category yet' : `${n} senders`;
  });
}

function applyFilterSort() {
  let arr = state.scan_results.slice();
  if (state.filter === 'newsletter') {
    arr = arr.filter((g) => g.isNewsletter);
  } else if (state.filter === 'social') {
    arr = arr.filter((g) => /facebook|twitter|linkedin|instagram|tiktok|reddit|pinterest|snapchat/i.test(g.email));
  } else if (state.filter === 'promo') {
    arr = arr.filter((g) => /sale|promo|offer|deal|discount|marketing/i.test(g.sampleSubject || '') || g.isNewsletter);
  }
  if (state.search) {
    const q = state.search.toLowerCase();
    arr = arr.filter((g) =>
      (g.name || '').toLowerCase().includes(q) ||
      (g.email || '').toLowerCase().includes(q)
    );
  }
  if (state.sort === 'count') arr.sort((a, b) => b.count - a.count);
  else if (state.sort === 'latest') arr.sort((a, b) => b.latestDate - a.latestDate);
  else if (state.sort === 'az') arr.sort((a, b) => (a.name || '').localeCompare(b.name || ''));
  state.filtered = arr;
}

let renderScheduled = false;
function scheduleRender() {
  if (renderScheduled) return;
  renderScheduled = true;
  requestAnimationFrame(() => { renderScheduled = false; renderList(); });
}

listContainer.addEventListener('scroll', scheduleRender);

function renderList() {
  const total = state.filtered.length;
  document.getElementById('sender-empty').hidden = total !== 0;
  listEl.style.height = total * ROW_H + 'px';

  const viewH = listContainer.clientHeight || 320;
  const scrollTop = listContainer.scrollTop;
  const startIdx = Math.max(0, Math.floor(scrollTop / ROW_H) - 3);
  const endIdx = Math.min(total, Math.ceil((scrollTop + viewH) / ROW_H) + 3);

  listEl.textContent = '';
  for (let i = startIdx; i < endIdx; i++) {
    listEl.appendChild(buildSenderRow(state.filtered[i], i));
  }
}

/**
 * Refresh the bulk-selection bar. Prunes selections whose sender no longer
 * exists (e.g. was just deleted) so the summary stays accurate. Separate from
 * renderList() so it isn't recomputed on every scroll frame.
 */
function updateBulkBar() {
  const bulkBar = document.getElementById('bulk-bar');
  const existing = new Set(state.scan_results.map((g) => g.email));
  for (const email of state.selected) {
    if (!existing.has(email)) state.selected.delete(email);
  }
  const matching = state.scan_results.filter((g) => state.selected.has(g.email));
  if (matching.length === 0) {
    bulkBar.hidden = true;
    return;
  }
  bulkBar.hidden = false;
  const totalEmails = matching.reduce((s, g) => s + g.count, 0);
  const senderWord = matching.length === 1 ? 'sender' : 'senders';
  const emailWord = totalEmails === 1 ? 'email' : 'emails';
  document.getElementById('bulk-summary').textContent =
    `${matching.length} ${senderWord} · ${totalEmails.toLocaleString()} ${emailWord}`;
}

function buildSenderRow(g, i) {
  const row = document.createElement('div');
  row.className = 'sender-row';
  row.style.top = i * ROW_H + 'px';

  const cb = document.createElement('input');
  cb.type = 'checkbox';
  cb.checked = state.selected.has(g.email);
  cb.addEventListener('change', () => {
    if (cb.checked) state.selected.add(g.email);
    else state.selected.delete(g.email);
    updateBulkBar();
  });
  row.appendChild(cb);

  const av = document.createElement('div');
  av.className = 'sender-avatar';
  av.style.background = colorForEmail(g.email);
  const letter = document.createElement('span');
  letter.className = 'sender-letter';
  letter.textContent = (g.name || g.email || '?').charAt(0).toUpperCase();
  av.appendChild(letter);

  const domain = (g.email || '').split('@')[1];
  if (domain) {
    const logo = makeLogoImg(domain);
    if (logo) av.appendChild(logo);
  }
  row.appendChild(av);

  const info = document.createElement('div');
  info.className = 'sender-info';
  const nameEl = document.createElement('div');
  nameEl.className = 'sender-name';
  nameEl.textContent = g.name || g.email;
  const metaEl = document.createElement('div');
  metaEl.className = 'sender-meta';
  const emailEl = document.createElement('span');
  emailEl.className = 'sender-email';
  emailEl.textContent = g.email;
  metaEl.appendChild(emailEl);
  if (g.latestDate) {
    const dateEl = document.createElement('span');
    dateEl.className = 'sender-date';
    dateEl.textContent = '· ' + relativeTime(g.latestDate);
    metaEl.appendChild(dateEl);
  }
  info.appendChild(nameEl);
  info.appendChild(metaEl);
  row.appendChild(info);

  const actions = document.createElement('div');
  actions.className = 'sender-actions';
  const badge = document.createElement('span');
  badge.className = 'count-badge';
  badge.textContent = g.count;
  actions.appendChild(badge);

  if (g.hasUnsubscribeLink) {
    actions.appendChild(makeRowAction('mini-btn', 'unsub', 'Unsubscribe',
      () => doUnsubscribe(g)));
  }
  actions.appendChild(makeRowAction('mini-btn danger', 'trash',
    'Delete all from this sender', () => doDeleteSender(g)));

  row.appendChild(actions);
  return row;
}

function makeRowAction(className, iconName, label, handler) {
  const btn = document.createElement('button');
  btn.className = className;
  btn.title = label;
  btn.setAttribute('aria-label', label);
  btn.appendChild(icon(iconName));
  btn.addEventListener('click', (e) => { e.stopPropagation(); handler(); });
  return btn;
}

// Search (debounced)
let searchTimer;
document.getElementById('sender-search').addEventListener('input', (e) => {
  clearTimeout(searchTimer);
  searchTimer = setTimeout(() => {
    state.search = e.target.value.trim();
    applyFilterSort();
    renderList();
  }, 300);
});

// Filter tabs
document.querySelectorAll('#filter-tabs .tab').forEach((tab) => {
  tab.addEventListener('click', () => {
    document.querySelectorAll('#filter-tabs .tab').forEach((t) => t.classList.remove('active'));
    tab.classList.add('active');
    state.filter = tab.dataset.filter;
    applyFilterSort();
    renderList();
  });
});

document.getElementById('sort-select').addEventListener('change', (e) => {
  state.sort = e.target.value;
  applyFilterSort();
  renderList();
});

// Bulk actions
document.getElementById('btn-select-all').addEventListener('click', () => {
  if (!state.is_pro) {
    toast('Bulk select requires Pro', 'error');
    showScreen('upgrade');
    return;
  }
  if (state.selected.size === state.filtered.length) {
    state.selected.clear();
  } else {
    state.filtered.forEach((g) => state.selected.add(g.email));
  }
  renderList();
  updateBulkBar();
});

document.getElementById('btn-bulk-delete').addEventListener('click', async () => {
  if (!state.is_pro) {
    toast('Bulk delete requires Pro', 'error');
    showScreen('upgrade');
    return;
  }
  const targets = state.scan_results.filter((g) => state.selected.has(g.email));
  if (targets.length === 0) return;
  const totalEmails = targets.reduce((s, g) => s + g.count, 0);
  const ok = await confirmDialog({
    title: 'Delete all selected?',
    body: `Delete ${totalEmails} emails from ${targets.length} senders?`,
    okText: 'Delete'
  });
  if (!ok) return;
  let totalDeleted = 0;
  for (const g of targets) {
    const before = state.deleted_session;
    await runDelete(g, { refresh: false, silent: true });
    totalDeleted += state.deleted_session - before;
  }
  state.selected.clear();
  showScreen('senders');
  await refreshUI();
  if (totalDeleted > 0) {
    toast(`Deleted ${totalDeleted} emails from ${targets.length} senders`, 'success');
  }
});

async function doDeleteSender(g) {
  const settings = await getSettings();
  if (settings.confirm_before_delete) {
    const ok = await confirmDialog({
      title: `Delete from ${g.name}?`,
      body: `This will ${settings.trash_instead_of_delete ? 'move to Trash' : 'permanently delete'} ${g.count} emails.`,
      okText: settings.trash_instead_of_delete ? 'Move to Trash' : 'Delete'
    });
    if (!ok) return;
  }
  await runDelete(g);
}

// refresh=false lets the bulk-delete loop skip the per-sender repaint and do
// a single refreshUI() after all senders are processed.
// silent=true suppresses the per-sender Undo toast — bulk callers show their
// own roll-up toast since only the last batch's IDs are actually undoable.
async function runDelete(g, { refresh = true, silent = false } = {}) {
  showScreen('deleting');
  const res = await send('DELETE_SENDER', { email: g.email, messageIds: g.messageIds });
  if (!res.ok) {
    if (res.error === 'free_limit') {
      toast(`Daily limit (${res.detail.limit}) reached`, 'error');
      showScreen('upgrade');
      return;
    }
    if (res.error === 'whitelisted') {
      toast('Sender is on your Never-Delete list', 'error');
      showScreen('senders');
      return;
    }
    if (await handleAuthError(res)) return;
    toast(res.error || 'Delete failed', 'error');
    showScreen('senders');
    return;
  }
  state.deleted_session += res.deleted;
  if (!silent) showToastWithUndo(`Deleted ${res.deleted} emails`, res);
  if (refresh) {
    showScreen('senders');
    await refreshUI();
  }
}

function showToastWithUndo(message, res) {
  if (res?.undoable) {
    toast(message, 'success', {
      label: 'Undo',
      onClick: () => runUndoLast(res.deleted)
    });
  } else {
    toast(message, 'success');
  }
}

async function runUndoLast(originalCount = 0) {
  const res = await send('UNDO_LAST');
  if (!res?.ok) {
    toast(res?.error === 'nothing_to_undo'
      ? 'Too late — undo window expired'
      : (res?.error || 'Undo failed'), 'error');
    return;
  }
  // Restored emails went back to Inbox, but our scan cache no longer lists
  // this sender. Decrement the session counter and force a rescan prompt by
  // clearing the cached results so the user sees fresh numbers.
  state.deleted_session = Math.max(0, state.deleted_session - originalCount);
  toast(`Restored ${res.restored} emails to Inbox`, 'success');
  // Clear stale scan cache — the senders are back, but we don't have their
  // group entries anymore. Next "Scan Inbox" will pick them up.
  await set('scan_results', []);
  await set('last_scan_time', null);
  state.scan_results = [];
  await hydrateHome();
}

document.getElementById('btn-stop-delete').addEventListener('click', async () => {
  await send('STOP_OPERATION');
});

// ---- Unsubscribe ----
async function doUnsubscribe(g) {
  const res = await send('UNSUBSCRIBE', {
    email: g.email,
    unsubscribeUrl: g.unsubscribeUrl,
    messageIds: g.messageIds
  });
  if (!res.ok) {
    if (res.error === 'free_limit') {
      toast(`Daily unsubscribe limit (${res.detail.limit}) reached`, 'error');
      showScreen('upgrade');
      return;
    }
    toast(res.error || 'Unsubscribe failed', 'error');
    return;
  }
  if (res.result?.type === 'http' && res.result.target) {
    chrome.tabs.create({ url: res.result.target });
    toast('Opening unsubscribe page...', 'success');
  } else if (res.result?.type === 'mailto') {
    toast('Unsubscribe email sent', 'success');
  } else {
    toast('Unsubscribe requested', 'success');
  }
  await refreshUI();
}

function openUnsubScreen() {
  showScreen('unsub');
  const list = document.getElementById('unsub-list');
  const empty = document.getElementById('unsub-empty');
  list.textContent = '';
  const newsletters = state.scan_results.filter((g) => g.hasUnsubscribeLink);
  if (newsletters.length === 0) {
    empty.hidden = false;
    list.style.height = '0px';
    return;
  }
  empty.hidden = true;
  list.style.height = newsletters.length * ROW_H + 'px';
  newsletters.forEach((g, i) => {
    list.appendChild(buildSenderRow(g, i));
  });
}

document.getElementById('btn-unsub-all').addEventListener('click', async () => {
  if (!state.is_pro) {
    toast('Bulk unsubscribe requires Pro', 'error');
    showScreen('upgrade');
    return;
  }
  const newsletters = state.scan_results.filter((g) => g.hasUnsubscribeLink);
  for (const g of newsletters) {
    await doUnsubscribe(g);
  }
});

// ---- Delete Old ----
function openOldScreen() {
  if (!state.is_pro) {
    toast('Delete Old is a Pro feature', 'error');
    showScreen('upgrade');
    return;
  }
  showScreen('old');
  document.getElementById('old-preview-count').textContent = '—';
}

document.querySelectorAll('.age-opt').forEach((b) => {
  b.addEventListener('click', () => {
    document.querySelectorAll('.age-opt').forEach((x) => x.classList.remove('active'));
    b.classList.add('active');
    state.oldDays = parseInt(b.dataset.days, 10);
  });
});

document.getElementById('btn-old-preview').addEventListener('click', () => {
  // Rough estimate from cached scan results
  if (state.scan_results.length === 0) {
    document.getElementById('old-preview-count').textContent = '?';
    toast('Run a scan first for an estimate', 'error');
    return;
  }
  const cutoff = Date.now() - state.oldDays * 24 * 60 * 60 * 1000;
  let n = 0;
  for (const g of state.scan_results) {
    if (g.latestDate && g.latestDate < cutoff) n += g.count;
  }
  document.getElementById('old-preview-count').textContent = n.toLocaleString();
});

document.getElementById('btn-old-delete').addEventListener('click', async () => {
  const keepStarred = document.getElementById('opt-keep-starred').checked;
  const keepUnread = document.getElementById('opt-keep-unread').checked;
  const trashOnly = document.getElementById('opt-trash-only').checked;
  await updateSettings({ trash_instead_of_delete: trashOnly });
  const ok = await confirmDialog({
    title: `Delete emails older than ${state.oldDays} days?`,
    body: `This will ${trashOnly ? 'move to Trash' : 'permanently delete'} matching emails.`,
    okText: trashOnly ? 'Move to Trash' : 'Delete'
  });
  if (!ok) return;
  showScreen('deleting');
  const res = await send('DELETE_OLD', { days: state.oldDays, keepStarred, keepUnread });
  if (!res.ok) {
    if (res.error === 'pro_required') {
      toast('Pro required', 'error');
      showScreen('upgrade');
      return;
    }
    toast(res.error || 'Failed', 'error');
    showScreen('home');
    return;
  }
  state.deleted_session += res.deleted;
  showToastWithUndo(`Deleted ${res.deleted} old emails`, res);
  showScreen('home');
  await refreshUI();
});

// ---- Large Emails (storage) ----
function formatMB(bytes) {
  const mb = bytes / (1024 * 1024);
  return mb >= 100 ? Math.round(mb).toString() : mb.toFixed(1);
}

function openLargeScreen() {
  showScreen('large');
  document.getElementById('large-summary').hidden = true;
  document.getElementById('large-list').textContent = '';
  document.getElementById('large-empty').hidden = true;
  document.getElementById('large-bulk-bar').hidden = true;
  state.largeResults = [];
  state.largeSelected = new Set();
  // Auto-run the scan immediately so the user isn't staring at an empty
  // screen wondering what to do. The threshold buttons re-trigger on change.
  runLargeScan();
}

document.querySelectorAll('.size-opt').forEach((b) => {
  b.addEventListener('click', () => {
    document.querySelectorAll('.size-opt').forEach((x) => x.classList.remove('active'));
    b.classList.add('active');
    state.largeMinMB = parseInt(b.dataset.size, 10);
    // Changing threshold re-runs the scan so the user sees fresh results
    // without an extra click.
    runLargeScan();
  });
});

async function runLargeScan() {
  showScreen('scanning');
  const scanTitle = document.getElementById('scan-title');
  const scanSub = document.getElementById('scan-sub');
  scanTitle.textContent = 'Finding large emails...';
  scanSub.textContent = `Looking for ≥ ${state.largeMinMB} MB`;
  const res = await send('LARGE_SCAN', { minMB: state.largeMinMB });
  if (!res?.ok) {
    if (await handleAuthError(res)) return;
    toast(res?.error || 'Scan failed', 'error');
    openLargeScreen();
    return;
  }
  state.largeResults = res.results || [];
  state.largeSelected = new Set();
  showScreen('large');
  renderLargeList();
}

document.getElementById('btn-large-rescan').addEventListener('click', runLargeScan);

function renderLargeList() {
  const list = document.getElementById('large-list');
  const empty = document.getElementById('large-empty');
  const summary = document.getElementById('large-summary');
  list.textContent = '';
  if (state.largeResults.length === 0) {
    empty.hidden = false;
    summary.hidden = true;
    list.style.height = '0px';
    updateLargeBulkBar();
    return;
  }
  empty.hidden = true;
  summary.hidden = false;
  const totalBytes = state.largeResults.reduce((s, r) => s + r.sizeBytes, 0);
  document.getElementById('large-count').textContent = state.largeResults.length;
  document.getElementById('large-size').textContent = formatMB(totalBytes);

  // Inform when we're showing results below the requested threshold because
  // the user didn't actually have anything that big — better than "0 found".
  const belowAny = state.largeResults.some((r) => r.belowThreshold);
  const summaryEl = document.getElementById('large-summary');
  summaryEl.classList.toggle('below-threshold', belowAny);
  if (belowAny) {
    const big = state.largeResults[0];
    summaryEl.querySelector('.large-summary-num').textContent =
      `Nothing ≥ ${state.largeMinMB} MB. Showing your biggest (top is ${formatMB(big.sizeBytes)} MB).`;
  }

  const ROW_H = 64;
  list.style.height = state.largeResults.length * ROW_H + 'px';
  state.largeResults.forEach((r, i) => list.appendChild(buildLargeRow(r, i, ROW_H)));
  updateLargeBulkBar();
}

// Inline paperclip SVG. Cloned per row so each cell gets its own node.
const PAPERCLIP_SVG = '<svg viewBox="0 0 24 24" width="12" height="12" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M21.44 11.05l-9.19 9.19a6 6 0 0 1-8.49-8.49l9.19-9.19a4 4 0 0 1 5.66 5.66l-9.2 9.19a2 2 0 0 1-2.83-2.83l8.49-8.48"/></svg>';
const PAPERCLIP_TPL = document.createElement('template');
PAPERCLIP_TPL.innerHTML = PAPERCLIP_SVG;

function buildLargeRow(r, i, ROW_H) {
  const row = document.createElement('div');
  row.className = 'sender-row';
  row.style.top = i * ROW_H + 'px';

  const cb = document.createElement('input');
  cb.type = 'checkbox';
  cb.checked = state.largeSelected.has(r.id);
  cb.addEventListener('change', () => {
    if (cb.checked) state.largeSelected.add(r.id);
    else state.largeSelected.delete(r.id);
    updateLargeBulkBar();
  });
  row.appendChild(cb);

  const av = document.createElement('div');
  av.className = 'sender-avatar';
  av.style.background = colorForEmail(r.sender);
  const letter = document.createElement('span');
  letter.className = 'sender-letter';
  letter.textContent = (r.name || r.sender || '?').charAt(0).toUpperCase();
  av.appendChild(letter);
  row.appendChild(av);

  const info = document.createElement('div');
  info.className = 'sender-info';
  const nameEl = document.createElement('div');
  nameEl.className = 'sender-name';
  nameEl.textContent = r.subject;
  const metaEl = document.createElement('div');
  metaEl.className = 'sender-meta';
  metaEl.appendChild(PAPERCLIP_TPL.content.firstElementChild.cloneNode(true));
  const metaText = document.createElement('span');
  metaText.textContent = ` ${r.name || r.sender} · ${r.date ? relativeTime(r.date) : ''}`;
  metaEl.appendChild(metaText);
  info.appendChild(nameEl);
  info.appendChild(metaEl);
  row.appendChild(info);

  const actions = document.createElement('div');
  actions.className = 'sender-actions';
  const badge = document.createElement('span');
  badge.className = 'count-badge size-badge';
  badge.textContent = `${formatMB(r.sizeBytes)} MB`;
  actions.appendChild(badge);
  row.appendChild(actions);

  return row;
}

function updateLargeBulkBar() {
  const bar = document.getElementById('large-bulk-bar');
  if (state.largeSelected.size === 0) {
    bar.hidden = true;
    return;
  }
  bar.hidden = false;
  const selected = state.largeResults.filter((r) => state.largeSelected.has(r.id));
  const totalBytes = selected.reduce((s, r) => s + r.sizeBytes, 0);
  document.getElementById('large-bulk-summary').textContent =
    `${selected.length} selected · ${formatMB(totalBytes)} MB`;
}

document.getElementById('btn-large-select-all').addEventListener('click', () => {
  if (state.largeSelected.size === state.largeResults.length) {
    state.largeSelected.clear();
  } else {
    state.largeResults.forEach((r) => state.largeSelected.add(r.id));
  }
  renderLargeList();
});

document.getElementById('btn-large-delete').addEventListener('click', async () => {
  const ids = [...state.largeSelected];
  if (ids.length === 0) return;
  const totalBytes = state.largeResults
    .filter((r) => state.largeSelected.has(r.id))
    .reduce((s, r) => s + r.sizeBytes, 0);
  const ok = await confirmDialog({
    title: `Delete ${ids.length} large email${ids.length === 1 ? '' : 's'}?`,
    body: `This frees up ~${formatMB(totalBytes)} MB. Default is move-to-Trash (recoverable for 30 days).`,
    okText: 'Delete'
  });
  if (!ok) return;
  showScreen('deleting');
  const res = await send('DELETE_IDS', { ids });
  if (!res?.ok) {
    if (res?.error === 'free_limit') {
      toast(`Daily limit (${res.detail.limit}) reached`, 'error');
      showScreen('upgrade');
      return;
    }
    if (await handleAuthError(res)) return;
    toast(res?.error || 'Delete failed', 'error');
    showScreen('large');
    return;
  }
  state.deleted_session += res.deleted;
  // Remove deleted rows from the local list
  const deletedSet = new Set(ids);
  state.largeResults = state.largeResults.filter((r) => !deletedSet.has(r.id));
  state.largeSelected.clear();
  showScreen('large');
  renderLargeList();
  const settings = await getSettings();
  const msg = settings.trash_instead_of_delete
    ? `Moved ~${formatMB(totalBytes)} MB to Trash`
    : `Deleted ~${formatMB(totalBytes)} MB`;
  showToastWithUndo(msg, res);
});

// ---- Settings ----
async function openSettings() {
  showScreen('settings');
  const s = await getSettings();
  document.getElementById('set-trash').checked = s.trash_instead_of_delete;
  document.getElementById('set-confirm').checked = s.confirm_before_delete;
  document.getElementById('set-autounsub').checked = s.auto_unsubscribe;
  await refreshWhitelistSummary();
  await refreshScheduleUI();
}

async function refreshWhitelistSummary() {
  const sub = document.getElementById('whitelist-count-sub');
  if (!sub) return;
  const wl = await getWhitelist();
  sub.textContent = wl.length === 0
    ? 'No protected senders'
    : `${wl.length} protected sender${wl.length === 1 ? '' : 's'}`;
}

// ---- Whitelist screen ----
document.getElementById('btn-open-whitelist').addEventListener('click', async () => {
  if (!state.is_pro) {
    toast('Whitelist is a Pro feature', 'error');
    showScreen('upgrade');
    return;
  }
  showScreen('whitelist');
  await renderWhitelist();
});

async function renderWhitelist() {
  const list = document.getElementById('whitelist-list');
  const empty = document.getElementById('whitelist-empty');
  list.textContent = '';
  const wl = await getWhitelist();
  empty.hidden = wl.length > 0;
  for (const e of wl) {
    const row = document.createElement('div');
    row.className = 'whitelist-row';
    const span = document.createElement('span');
    span.className = 'email';
    span.textContent = e;
    row.appendChild(span);
    const btn = document.createElement('button');
    btn.textContent = 'Remove';
    btn.addEventListener('click', async () => {
      await removeFromWhitelist(e);
      await renderWhitelist();
    });
    row.appendChild(btn);
    list.appendChild(row);
  }
}

document.getElementById('btn-whitelist-add').addEventListener('click', async () => {
  const input = document.getElementById('whitelist-input');
  const email = input.value;
  try {
    await addToWhitelist(email);
    input.value = '';
    await renderWhitelist();
  } catch (e) {
    toast(e.message || 'Invalid email', 'error');
  }
});
document.getElementById('whitelist-input').addEventListener('keydown', (e) => {
  if (e.key === 'Enter') document.getElementById('btn-whitelist-add').click();
});

// ---- Schedule (Pro) ----
const DAY_NAMES = ['Sunday','Monday','Tuesday','Wednesday','Thursday','Friday','Saturday'];

async function refreshScheduleUI() {
  const sched = await getSchedule();
  const toggle = document.getElementById('set-schedule');
  const config = document.getElementById('schedule-config');
  const dayLabel = document.getElementById('schedule-day-label');
  const daySel = document.getElementById('schedule-day');
  const daysSel = document.getElementById('schedule-days');
  const status = document.getElementById('schedule-status');
  toggle.checked = sched.enabled;
  config.hidden = !sched.enabled;
  daySel.value = String(sched.dayOfWeek);
  daysSel.value = String(sched.cutoffDays);
  dayLabel.textContent = DAY_NAMES[sched.dayOfWeek];
  if (sched.enabled) {
    status.textContent = sched.lastRunAt
      ? `Last run ${relativeTime(sched.lastRunAt)}`
      : 'Scheduled — first run pending';
    status.classList.add('on');
  } else {
    status.textContent = 'Off';
    status.classList.remove('on');
  }
}

async function persistSchedule(partial) {
  if (!state.is_pro) {
    toast('Scheduled auto-clean is a Pro feature', 'error');
    showScreen('upgrade');
    return;
  }
  const next = await setSchedule(partial);
  await send('SCHEDULE_UPDATED', next);
  await refreshScheduleUI();
}

document.getElementById('set-schedule').addEventListener('change', async (e) => {
  await persistSchedule({ enabled: e.target.checked });
});
document.getElementById('schedule-day').addEventListener('change', async (e) => {
  await persistSchedule({ dayOfWeek: parseInt(e.target.value, 10) });
});
document.getElementById('schedule-days').addEventListener('change', async (e) => {
  await persistSchedule({ cutoffDays: parseInt(e.target.value, 10) });
});

document.getElementById('set-trash').addEventListener('change', (e) => {
  updateSettings({ trash_instead_of_delete: e.target.checked });
});
document.getElementById('set-confirm').addEventListener('change', (e) => {
  updateSettings({ confirm_before_delete: e.target.checked });
});
document.getElementById('set-autounsub').addEventListener('change', (e) => {
  updateSettings({ auto_unsubscribe: e.target.checked });
});

async function runEmptyTrash() {
  const ok = await confirmDialog({
    title: 'Empty Gmail Trash?',
    body: 'This permanently deletes every email currently in your Gmail Trash. This cannot be undone.',
    okText: 'Empty Trash'
  });
  if (!ok) return;
  showScreen('deleting');
  const res = await send('EMPTY_TRASH');
  if (!res.ok) {
    if (res.error === 'free_limit') {
      toast('Daily delete limit reached', 'error');
      showScreen('upgrade');
      return;
    }
    toast(res.error || 'Failed to empty Trash', 'error');
    showScreen('home');
    return;
  }
  state.deleted_session += res.deleted;
  toast(`Permanently deleted ${res.deleted} emails from Trash`, 'success');
  showScreen('home');
  await refreshUI();
}
document.getElementById('btn-empty-trash').addEventListener('click', runEmptyTrash);

function openHelpFrom(returnTo) {
  // Set the back button target dynamically so "Back" returns to the right screen.
  const backBtn = document.querySelector('#screen-help [data-back]');
  if (backBtn) backBtn.dataset.back = returnTo;
  showScreen('help');
}
document.getElementById('btn-help').addEventListener('click', () => openHelpFrom('settings'));
document.getElementById('btn-home-help').addEventListener('click', () => openHelpFrom('home'));

document.getElementById('btn-clear-cache').addEventListener('click', async () => {
  await set('scan_results', []);
  await set('last_scan_time', null);
  state.scan_results = [];
  toast('Cache cleared', 'success');
  await hydrateHome();
});

document.getElementById('btn-signout').addEventListener('click', () => doSignOut());

document.getElementById('btn-apply-code').addEventListener('click', async () => {
  const code = document.getElementById('secret-code').value.trim();
  if (code === 'BINAY100') {
    await activatePro();
    state.is_pro = true;
    toast('Pro activated! 🎉', 'success');
    await refreshUpgradeBanner();
  } else {
    toast('Invalid code', 'error');
  }
});

// ---- Pro plan toggle ----
document.querySelectorAll('.plan-tab').forEach((tab) => {
  tab.addEventListener('click', () => {
    document.querySelectorAll('.plan-tab').forEach((t) => t.classList.remove('active'));
    tab.classList.add('active');
    state.selected_plan = tab.dataset.plan;
    updateCtaLabel();
  });
});
function updateCtaLabel() {
  const label = document.getElementById('cta-label');
  if (!label) return;
  label.textContent = state.selected_plan === 'yearly'
    ? 'Get Pro · $29.99/year'
    : 'Get Pro · $4.99/month';
}

document.getElementById('btn-upgrade-pay').addEventListener('click', () => {
  // Replace with your real Stripe/Gumroad URLs after setup
  const url = state.selected_plan === 'yearly'
    ? 'https://example.com/upgrade?plan=yearly&ref=gbc'
    : 'https://example.com/upgrade?plan=monthly&ref=gbc';
  chrome.tabs.create({ url });
});

// ---- Start ----
init();

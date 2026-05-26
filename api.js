// api.js - Gmail API layer

import { getAuthToken, removeCachedToken } from './oauth.js';

const GMAIL_BASE = 'https://gmail.googleapis.com/gmail/v1/users/me';

/**
 * Authenticated fetch with automatic retry on 429.
 * On 401 the cached token is cleared and the error is surfaced so the UI can
 * prompt the user to sign in again (implicit OAuth flow can't refresh silently).
 */
async function gfetch(url, opts = {}, retries = 3) {
  let token;
  try {
    token = await getAuthToken(false);
  } catch (e) {
    throw new Error('Not signed in — please open the popup and sign in again');
  }
  const headers = {
    ...(opts.headers || {}),
    Authorization: `Bearer ${token}`
  };
  if (opts.body && !headers['Content-Type']) {
    headers['Content-Type'] = 'application/json';
  }

  const res = await fetch(url, { ...opts, headers });

  if (res.status === 401) {
    await removeCachedToken(token);
    throw new Error('Token expired');
  }
  if (res.status === 403) {
    const text = await res.text();
    console.error('[GBC] 403 from', url, text);
    if (/insufficient/i.test(text)) {
      throw new Error('Insufficient permission — sign out and sign in again to re-grant scopes');
    }
    throw new Error('Permission denied by Gmail');
  }
  if (res.status === 429 && retries > 0) {
    await new Promise((r) => setTimeout(r, 5000));
    return gfetch(url, opts, retries - 1);
  }
  if (res.status >= 500) {
    throw new Error('Gmail is unavailable. Please try again in a moment.');
  }
  if (!res.ok) {
    const text = await res.text();
    console.error('[GBC] HTTP', res.status, url, text);
    throw new Error(`Gmail API error (${res.status})`);
  }
  return res;
}

/**
 * Fetch all message IDs matching a query, paginated.
 * Optional onProgress(count) callback for UI updates.
 */
export async function fetchAllMessages(query = 'in:inbox', onProgress) {
  const results = [];
  let pageToken = null;
  do {
    const params = new URLSearchParams({
      q: query,
      maxResults: '500'
    });
    if (pageToken) params.set('pageToken', pageToken);
    const res = await gfetch(`${GMAIL_BASE}/messages?${params}`);
    const data = await res.json();
    if (data.messages) {
      for (const m of data.messages) results.push({ id: m.id, threadId: m.threadId });
    }
    pageToken = data.nextPageToken;
    if (onProgress) onProgress(results.length);
  } while (pageToken);
  return results;
}

/**
 * Fetch metadata for a single message.
 */
export async function fetchMessageDetails(messageId) {
  const params = new URLSearchParams({
    format: 'metadata'
  });
  ['From', 'Subject', 'Date', 'List-Unsubscribe'].forEach((h) =>
    params.append('metadataHeaders', h)
  );
  const res = await gfetch(`${GMAIL_BASE}/messages/${messageId}?${params}`);
  return await res.json();
}

/**
 * Concurrently fetch metadata for up to `concurrency` messages at a time.
 * Returns an array of message metadata objects (same shape as fetchMessageDetails).
 * More reliable than the multipart batch endpoint, and just as fast in practice
 * because HTTP/2 multiplexes the requests over a single connection.
 */
export async function batchFetchMessages(messageIds, concurrency = 20) {
  if (messageIds.length === 0) return [];
  const results = new Array(messageIds.length);
  const errors = [];
  let next = 0;

  async function worker() {
    while (next < messageIds.length) {
      const i = next++;
      try {
        results[i] = await fetchMessageDetails(messageIds[i]);
      } catch (e) {
        errors.push(e);
        results[i] = null;
      }
    }
  }

  const workers = [];
  for (let i = 0; i < Math.min(concurrency, messageIds.length); i++) {
    workers.push(worker());
  }
  await Promise.all(workers);

  const good = results.filter((x) => x && x.id);
  // If we got zero successes but had errors, surface the first one so the
  // scan doesn't silently complete with "no senders found".
  if (good.length === 0 && errors.length > 0) {
    console.error('[GBC] All fetches in chunk failed. First error:', errors[0]);
    throw errors[0];
  }
  return good;
}

/**
 * Permanently delete messages. Gmail caps batchDelete at 1000 IDs per request.
 */
export async function deleteMessages(messageIds) {
  const chunkSize = 1000;
  for (let i = 0; i < messageIds.length; i += chunkSize) {
    const chunk = messageIds.slice(i, i + chunkSize);
    await gfetch(`${GMAIL_BASE}/messages/batchDelete`, {
      method: 'POST',
      body: JSON.stringify({ ids: chunk })
    });
  }
}

/**
 * Move messages to trash (recoverable).
 */
export async function trashMessages(messageIds) {
  const chunkSize = 1000;
  for (let i = 0; i < messageIds.length; i += chunkSize) {
    const chunk = messageIds.slice(i, i + chunkSize);
    await gfetch(`${GMAIL_BASE}/messages/batchModify`, {
      method: 'POST',
      body: JSON.stringify({
        ids: chunk,
        removeLabelIds: ['INBOX'],
        addLabelIds: ['TRASH']
      })
    });
  }
}

/**
 * Restore previously trashed messages back to inbox. Inverse of trashMessages.
 * Used by the popup's Undo affordance after a bulk trash.
 */
export async function untrashMessages(messageIds) {
  const chunkSize = 1000;
  for (let i = 0; i < messageIds.length; i += chunkSize) {
    const chunk = messageIds.slice(i, i + chunkSize);
    await gfetch(`${GMAIL_BASE}/messages/batchModify`, {
      method: 'POST',
      body: JSON.stringify({
        ids: chunk,
        removeLabelIds: ['TRASH'],
        addLabelIds: ['INBOX']
      })
    });
  }
}

export async function markAsRead(messageIds) {
  const chunkSize = 1000;
  for (let i = 0; i < messageIds.length; i += chunkSize) {
    const chunk = messageIds.slice(i, i + chunkSize);
    await gfetch(`${GMAIL_BASE}/messages/batchModify`, {
      method: 'POST',
      body: JSON.stringify({
        ids: chunk,
        removeLabelIds: ['UNREAD']
      })
    });
  }
}

/**
 * Try to unsubscribe via the List-Unsubscribe link.
 * - mailto: → send an empty email through Gmail send
 * - https: → return URL to open in tab (caller decides)
 */
export async function unsubscribeFromSender(unsubscribeLink, senderEmail) {
  if (!unsubscribeLink) {
    return { type: 'none' };
  }
  // List-Unsubscribe may contain <mailto:foo>, <https://...>, or both
  const matches = [...unsubscribeLink.matchAll(/<([^>]+)>/g)].map((m) => m[1]);
  const all = matches.length > 0 ? matches : [unsubscribeLink.trim()];

  const mailto = all.find((u) => u.startsWith('mailto:'));
  const httpUrl = all.find((u) => u.startsWith('http'));

  if (mailto) {
    try {
      await sendUnsubscribeEmail(mailto);
      return { type: 'mailto', target: mailto, ok: true };
    } catch (e) {
      // Fall through to http if available
      if (!httpUrl) throw e;
    }
  }
  if (httpUrl) {
    return { type: 'http', target: httpUrl, ok: true };
  }
  return { type: 'unknown', target: unsubscribeLink };
}

async function sendUnsubscribeEmail(mailtoLink) {
  // Parse mailto:address?subject=...
  const url = new URL(mailtoLink);
  const to = url.pathname || mailtoLink.replace(/^mailto:/, '').split('?')[0];
  const subject = url.searchParams.get('subject') || 'unsubscribe';

  const rawMime = [
    `To: ${to}`,
    `Subject: ${subject}`,
    'Content-Type: text/plain; charset=UTF-8',
    '',
    'unsubscribe'
  ].join('\r\n');

  const raw = btoa(unescape(encodeURIComponent(rawMime)))
    .replace(/\+/g, '-')
    .replace(/\//g, '_')
    .replace(/=+$/, '');

  await gfetch(`${GMAIL_BASE}/messages/send`, {
    method: 'POST',
    body: JSON.stringify({ raw })
  });
}

/**
 * Parse a "From" header. Examples:
 *   "Acme <hello@acme.com>"  →  { name: "Acme", email: "hello@acme.com" }
 *   "hello@acme.com"          →  { name: "hello@acme.com", email: "hello@acme.com" }
 */
function parseFromHeader(fromHeader) {
  if (!fromHeader) return { name: '', email: '' };
  const m = fromHeader.match(/^\s*"?([^"<]*?)"?\s*<([^>]+)>\s*$/);
  if (m) {
    return { name: m[1].trim() || m[2].trim(), email: m[2].trim().toLowerCase() };
  }
  const email = fromHeader.trim().toLowerCase();
  return { name: email, email };
}

function getHeader(headers, name) {
  if (!headers) return null;
  const h = headers.find((x) => x.name.toLowerCase() === name.toLowerCase());
  return h ? h.value : null;
}

const NEWSLETTER_DOMAIN_KEYWORDS = [
  'newsletter', 'noreply', 'no-reply', 'mailer', 'notifications',
  'updates', 'news', 'digest', 'marketing', 'email'
];
const NEWSLETTER_SUBJECT_KEYWORDS = [
  'unsubscribe', 'newsletter', 'weekly', 'daily digest', 'monthly digest', 'digest'
];

function detectNewsletter({ email, name, subject, hasUnsubHeader }) {
  if (hasUnsubHeader) return true;
  const e = (email || '').toLowerCase();
  const n = (name || '').toLowerCase();
  const s = (subject || '').toLowerCase();
  if (NEWSLETTER_DOMAIN_KEYWORDS.some((k) => e.includes(k))) return true;
  if (/\bvia\s+\S+/i.test(name || '')) return true;
  if (NEWSLETTER_SUBJECT_KEYWORDS.some((k) => s.includes(k))) return true;
  if (n.includes('newsletter')) return true;
  return false;
}

/**
 * Scan inbox, group messages by sender. Optional onProgress({stage, count}) callback.
 *
 * Returns: array sorted by count desc of
 *   { email, name, count, latestDate, hasUnsubscribeLink, unsubscribeUrl, messageIds, isNewsletter }
 */
export async function fetchSenderGroups(onProgress) {
  if (onProgress) onProgress({ stage: 'listing', count: 0 });
  const messages = await fetchAllMessages('in:inbox', (n) => {
    if (onProgress) onProgress({ stage: 'listing', count: n });
  });
  if (onProgress) onProgress({ stage: 'fetching', count: 0, total: messages.length });

  const groups = new Map();
  const BATCH = 100;
  let processed = 0;

  for (let i = 0; i < messages.length; i += BATCH) {
    const chunk = messages.slice(i, i + BATCH);
    const ids = chunk.map((m) => m.id);
    let details = [];
    try {
      details = await batchFetchMessages(ids);
    } catch (e) {
      // Fallback: sequential
      for (const id of ids) {
        try {
          details.push(await fetchMessageDetails(id));
        } catch (_) { /* skip */ }
      }
    }
    for (const msg of details) {
      const headers = msg.payload?.headers || [];
      const from = getHeader(headers, 'From');
      const subject = getHeader(headers, 'Subject') || '';
      const dateStr = getHeader(headers, 'Date');
      const unsub = getHeader(headers, 'List-Unsubscribe');
      const { name, email } = parseFromHeader(from);
      if (!email) continue;

      const date = dateStr ? new Date(dateStr).getTime() : 0;
      let g = groups.get(email);
      if (!g) {
        g = {
          email,
          name: name || email,
          count: 0,
          latestDate: 0,
          hasUnsubscribeLink: false,
          unsubscribeUrl: null,
          messageIds: [],
          isNewsletter: false,
          sampleSubject: subject
        };
        groups.set(email, g);
      }
      g.count += 1;
      g.messageIds.push(msg.id);
      if (date > g.latestDate) {
        g.latestDate = date;
        g.sampleSubject = subject;
      }
      if (unsub && !g.unsubscribeUrl) {
        g.hasUnsubscribeLink = true;
        g.unsubscribeUrl = unsub;
      }
      if (!g.isNewsletter) {
        g.isNewsletter = detectNewsletter({
          email,
          name,
          subject,
          hasUnsubHeader: !!unsub
        });
      }
    }
    processed += chunk.length;
    if (onProgress) {
      onProgress({ stage: 'fetching', count: processed, total: messages.length });
    }
  }

  const arr = Array.from(groups.values()).sort((a, b) => b.count - a.count);
  if (onProgress) onProgress({ stage: 'done', count: arr.length });
  return arr;
}

/**
 * Permanently delete everything in Gmail Trash. Always uses batchDelete
 * (not batchModify) because items in Trash should be gone for good.
 */
export async function emptyTrash(onProgress) {
  if (onProgress) onProgress({ stage: 'listing', count: 0 });
  const messages = await fetchAllMessages('in:trash', (n) => {
    if (onProgress) onProgress({ stage: 'listing', count: n });
  });
  if (messages.length === 0) return 0;
  const ids = messages.map((m) => m.id);
  if (onProgress) onProgress({ stage: 'deleting', count: 0, total: ids.length });
  // batchDelete costs 50 quota units per ID; Gmail allows 250 units/sec/user.
  // 500 IDs = 25,000 units — pace with a short pause between chunks so a large
  // Trash purge doesn't immediately trip the 429 retry loop.
  const CHUNK = 500;
  const INTER_CHUNK_DELAY_MS = 250;
  for (let i = 0; i < ids.length; i += CHUNK) {
    const chunk = ids.slice(i, i + CHUNK);
    await deleteMessages(chunk);
    if (onProgress) {
      onProgress({
        stage: 'deleting',
        count: Math.min(i + CHUNK, ids.length),
        total: ids.length
      });
    }
    if (i + CHUNK < ids.length) {
      await new Promise((r) => setTimeout(r, INTER_CHUNK_DELAY_MS));
    }
  }
  return ids.length;
}

/**
 * Find the largest emails in the inbox (by Gmail's `size:Nm` query). Returns
 * an array sorted by size desc:
 *   { id, sizeBytes, sender, name, subject, date }
 *
 * Caps results so a single popup invocation can't pull thousands of metadata
 * requests — users only need to see the top offenders to act.
 */
/**
 * List candidate message IDs for a Gmail search query, paginated up to a cap.
 */
async function listMessagesByQuery(query, cap, onProgress) {
  const all = [];
  let pageToken = null;
  do {
    const params = new URLSearchParams({ q: query, maxResults: '100' });
    if (pageToken) params.set('pageToken', pageToken);
    const res = await gfetch(`${GMAIL_BASE}/messages?${params}`);
    const data = await res.json();
    if (data.messages) {
      for (const m of data.messages) {
        all.push({ id: m.id });
        if (all.length >= cap) break;
      }
    }
    pageToken = data.nextPageToken;
    if (onProgress) onProgress({ stage: 'listing', count: all.length });
  } while (pageToken && all.length < cap);
  console.log('[GBC] listMessagesByQuery', query, '→', all.length, 'IDs');
  return all;
}

/**
 * Find large emails. Two-strategy:
 *  1) Use Gmail's `larger:` operator. Cheap and exact.
 *  2) If that returns nothing (some accounts/queries silently fail), fall
 *     back to scanning emails with attachments and filtering by sizeEstimate
 *     client-side. Slower but always finds the actual biggest emails.
 *
 * Always returns sorted by size desc.
 */
export async function fetchLargeEmails(minMB = 10, maxResults = 100, onProgress) {
  const minBytes = minMB * 1024 * 1024;
  if (onProgress) onProgress({ stage: 'listing', count: 0 });

  // Strategy 1 — byte-explicit `larger:` (most reliable form, no suffix).
  let candidates = await listMessagesByQuery(
    `larger:${minBytes}`, maxResults, onProgress
  );

  // Strategy 2 — if the operator yields nothing, scan recent attachments.
  let usedFallback = false;
  if (candidates.length === 0) {
    console.log('[GBC] larger: returned 0, falling back to has:attachment');
    usedFallback = true;
    // Cap higher since we'll filter client-side.
    candidates = await listMessagesByQuery('has:attachment', 300, onProgress);
  }

  if (candidates.length === 0) return [];
  if (onProgress) onProgress({ stage: 'fetching', count: 0, total: candidates.length });

  const ids = candidates.map((m) => m.id);
  const results = new Array(ids.length);
  let next = 0;
  async function worker() {
    while (next < ids.length) {
      const i = next++;
      try {
        const p = new URLSearchParams({ format: 'metadata' });
        ['From', 'Subject', 'Date'].forEach((h) => p.append('metadataHeaders', h));
        const r = await gfetch(`${GMAIL_BASE}/messages/${ids[i]}?${p}`);
        const d = await r.json();
        const headers = d.payload?.headers || [];
        const fromHdr = getHeader(headers, 'From');
        const { name, email } = parseFromHeader(fromHdr);
        const dateStr = getHeader(headers, 'Date');
        results[i] = {
          id: d.id,
          sizeBytes: d.sizeEstimate || 0,
          sender: email,
          name: name || email,
          subject: getHeader(headers, 'Subject') || '(no subject)',
          date: dateStr ? new Date(dateStr).getTime() : 0
        };
      } catch (_) {
        results[i] = null;
      }
      if (onProgress && i % 5 === 0) {
        onProgress({ stage: 'fetching', count: i + 1, total: ids.length });
      }
    }
  }
  const workers = [];
  for (let i = 0; i < Math.min(10, ids.length); i++) workers.push(worker());
  await Promise.all(workers);

  const sized = results
    .filter((x) => x && x.sizeBytes > 0)
    .sort((a, b) => b.sizeBytes - a.sizeBytes);

  const overThreshold = sized.filter((x) => x.sizeBytes >= minBytes);
  console.log('[GBC] fetchLargeEmails', {
    minMB, totalScanned: sized.length, overThreshold: overThreshold.length, usedFallback
  });

  // If fallback found emails but none over threshold, return the biggest
  // anyway (up to 10) so the user sees something useful instead of "none".
  if (overThreshold.length === 0 && sized.length > 0) {
    return sized.slice(0, 10).map((x) => ({ ...x, belowThreshold: true }));
  }
  return overThreshold.slice(0, maxResults);
}

/**
 * Compute a query string for "older than N days".
 */
export function buildOlderThanQuery(days, opts = {}) {
  const parts = [`older_than:${days}d`];
  if (opts.keepStarred) parts.push('-is:starred');
  if (opts.keepUnread) parts.push('-is:unread');
  parts.push('in:inbox');
  return parts.join(' ');
}

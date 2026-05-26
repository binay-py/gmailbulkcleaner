// oauth.js — Cross-browser OAuth using launchWebAuthFlow.
// Works in Chrome, Brave, Edge, Opera — anywhere chrome.identity exists.

const CLIENT_ID = '855866589274-aq2h4r1ff6lubp48i36qc8kb43ak242s.apps.googleusercontent.com';
const SCOPES = [
  // Full Gmail scope — required for batchDelete (permanent delete) used by
  // Empty Trash. The other Gmail scopes are a subset of this one but kept
  // listed for clarity / when filing for OAuth verification.
  'https://mail.google.com/',
  'https://www.googleapis.com/auth/gmail.modify',
  'https://www.googleapis.com/auth/gmail.readonly',
  'https://www.googleapis.com/auth/userinfo.email'
];
const USERINFO_URL = 'https://www.googleapis.com/oauth2/v2/userinfo';
const AUTH_URL = 'https://accounts.google.com/o/oauth2/v2/auth';
const REVOKE_URL = 'https://oauth2.googleapis.com/revoke';

function redirectURI() {
  // Returns https://<extension-id>.chromiumapp.org/
  return chrome.identity.getRedirectURL();
}

/**
 * Get an OAuth access token. Caches the token until it expires.
 *
 * @param {boolean} interactive - prompt user if no valid token cached
 */
export async function getAuthToken(interactive = true) {
  const cached = await chrome.storage.local.get(['auth_token', 'auth_token_expiry']);
  // Use cached token if it's still valid for >60s.
  if (
    cached.auth_token &&
    cached.auth_token_expiry &&
    Date.now() < cached.auth_token_expiry - 60_000
  ) {
    return cached.auth_token;
  }

  if (!interactive) {
    // Can't refresh silently with implicit flow — caller must retry interactively.
    throw new Error('No cached token');
  }

  const authUrl = new URL(AUTH_URL);
  authUrl.searchParams.set('client_id', CLIENT_ID);
  authUrl.searchParams.set('response_type', 'token');
  authUrl.searchParams.set('redirect_uri', redirectURI());
  authUrl.searchParams.set('scope', SCOPES.join(' '));
  authUrl.searchParams.set('include_granted_scopes', 'true');
  authUrl.searchParams.set('prompt', 'consent');

  const responseUrl = await new Promise((resolve, reject) => {
    chrome.identity.launchWebAuthFlow(
      { url: authUrl.toString(), interactive: true },
      (url) => {
        if (chrome.runtime.lastError) {
          reject(new Error(chrome.runtime.lastError.message));
          return;
        }
        if (!url) {
          reject(new Error('Sign-in was cancelled'));
          return;
        }
        resolve(url);
      }
    );
  });

  // Response URL fragment carries access_token, expires_in, etc.
  const fragment = new URL(responseUrl).hash.slice(1);
  const params = new URLSearchParams(fragment);
  const accessToken = params.get('access_token');
  const expiresIn = parseInt(params.get('expires_in') || '3600', 10);
  const err = params.get('error');

  if (err) {
    throw new Error(`OAuth error: ${err} — ${params.get('error_description') || ''}`);
  }
  if (!accessToken) {
    throw new Error('No access token in OAuth response');
  }

  await chrome.storage.local.set({
    auth_token: accessToken,
    auth_token_expiry: Date.now() + expiresIn * 1000
  });
  return accessToken;
}

/**
 * Remove the cached token (called when a 401 is received from Gmail API).
 */
export async function removeCachedToken(_token) {
  await chrome.storage.local.remove(['auth_token', 'auth_token_expiry']);
}

/**
 * Logout: revoke token + clear storage.
 */
export async function logout() {
  const { auth_token } = await chrome.storage.local.get('auth_token');
  if (auth_token) {
    try {
      await fetch(`${REVOKE_URL}?token=${auth_token}`, { method: 'POST' });
    } catch (_) {
      // Best-effort.
    }
  }
  await chrome.storage.local.clear();
}

/**
 * Fetch current user's email from Google userinfo endpoint.
 */
export async function getCurrentUserEmail() {
  const token = await getAuthToken(false).catch(() => null);
  if (!token) throw new Error('Not signed in');
  const res = await fetch(USERINFO_URL, {
    headers: { Authorization: `Bearer ${token}` }
  });
  if (!res.ok) {
    if (res.status === 401) {
      await removeCachedToken(token);
    }
    throw new Error(`userinfo failed: ${res.status}`);
  }
  const data = await res.json();
  await chrome.storage.local.set({ user_email: data.email });
  return data.email;
}

/**
 * Check if a (still-valid) token is cached.
 */
export async function isLoggedIn() {
  try {
    await getAuthToken(false);
    return true;
  } catch (_) {
    return false;
  }
}

/**
 * Legacy alias — was Chrome-only, now derives from cookies elsewhere.
 */
export function getProfileInfo() {
  return new Promise((resolve) => {
    try {
      chrome.identity.getProfileUserInfo({ accountStatus: 'ANY' }, (info) => {
        resolve(info || { email: '', id: '' });
      });
    } catch (_) {
      resolve({ email: '', id: '' });
    }
  });
}

/**
 * Cross-browser Gmail login check via Google session cookies.
 */
const GOOGLE_SESSION_COOKIES = [
  'SID',
  '__Secure-1PSID',
  '__Secure-3PSID',
  'SAPISID',
  'HSID'
];

export async function isSignedIntoGmail() {
  if (!chrome.cookies) return false;
  const urls = ['https://mail.google.com', 'https://accounts.google.com'];
  for (const url of urls) {
    for (const name of GOOGLE_SESSION_COOKIES) {
      const cookie = await new Promise((resolve) => {
        chrome.cookies.get({ url, name }, (c) => resolve(c));
      });
      if (cookie && cookie.value) return true;
    }
  }
  return false;
}

# Gmail Bulk Cleaner — Setup Guide

This guide walks through getting the extension running locally, then publishing it and wiring up payments.

---

## 1. Google Cloud Console Project

1. Open https://console.cloud.google.com/.
2. Top bar → **Select a project** → **New Project**.
3. Name it `Gmail Bulk Cleaner` and click **Create**.
4. Make sure the new project is selected in the top bar.

## 2. Enable Gmail API

1. Side menu → **APIs & Services** → **Library**.
2. Search **Gmail API** → click it → **Enable**.
3. (Optional) Also enable **Google People API** if you later want richer profile info.

## 3. Configure the OAuth Consent Screen

1. **APIs & Services** → **OAuth consent screen**.
2. User type: **External** (so any Google account can use it) → **Create**.
3. App info:
   - App name: `Gmail Bulk Cleaner`
   - User support email: your email
   - Developer contact: your email
4. **Scopes** → **Add or remove scopes** → check:
   - `https://www.googleapis.com/auth/gmail.modify`
   - `https://www.googleapis.com/auth/gmail.readonly`
   - `https://www.googleapis.com/auth/userinfo.email`
5. Save and continue. Add yourself as a **Test user** while the app is unverified.

> Gmail scopes are **restricted**. Google requires a full security review before
> the app can go public (more than 100 test users). Until then, only listed test
> users can sign in.

## 4. Create OAuth 2.0 Credentials (Chrome Extension type)

1. **APIs & Services** → **Credentials** → **Create Credentials** → **OAuth client ID**.
2. Application type: **Chrome extension**.
3. Name: `Gmail Bulk Cleaner`.
4. **Application ID** — this is your **Chrome extension ID**. You need to load the
   extension once first to get it (see step 6), then come back and paste it here.
5. Click **Create**. Copy the generated **Client ID** (looks like
   `1234567890-xxxxx.apps.googleusercontent.com`).

## 5. Put the Client ID in `manifest.json`

Open `manifest.json` and replace:

```json
"client_id": "YOUR_CLIENT_ID_HERE.apps.googleusercontent.com"
```

with the Client ID you just copied.

## 6. Load Unpacked in Chrome

1. Open `chrome://extensions` in Chrome.
2. Turn on **Developer mode** (top-right toggle).
3. Click **Load unpacked** → select this folder.
4. Copy the **ID** that appears on the extension's card (a long lowercase string).
5. Paste that ID back into step 4 (Application ID), save the OAuth client.
6. Click the puzzle-piece icon in Chrome's toolbar and pin **Gmail Bulk Cleaner**.

> If you change the manifest later you must hit the reload icon on the extension
> card for changes to take effect.

## 7. Test with a Real Gmail Account

1. Click the extension icon → **Sign in with Google**.
2. Pick the Gmail account you added as a test user.
3. Approve the requested scopes.
4. **Scan Inbox** — this fetches every message in your inbox. The first run on
   a large mailbox can take 1–2 minutes; Chrome will rate-limit if you exceed
   Gmail API quotas, and the extension will back off automatically.
5. Try **Delete All** on a single sender first (Trash mode is on by default —
   nothing is destroyed permanently until you empty Trash in Gmail).
6. Verify in https://mail.google.com that the emails moved to Trash as expected.

### Activating Pro for testing

Open **Settings** in the popup and enter the code `BINAY100`. Pro features
(Delete Old, bulk select, bulk unsubscribe) unlock for 30 days.

---

## 8. Publishing to the Chrome Web Store

1. Pay the one-time **$5 developer registration** at
   https://chrome.google.com/webstore/devconsole.
2. Zip ONLY the files needed at runtime. Never include `SETUP.md` or `PRIVACY.md`
   in the upload — they leak business details and (in SETUP) the dev promo code:

   ```powershell
   Compress-Archive -Path `
     manifest.json,popup.html,popup.css,popup.js, `
     background.js,api.js,oauth.js,storage.js,icons `
     -DestinationPath gbc.zip -Force
   ```

   After running, sanity-check with: `Expand-Archive gbc.zip -DestinationPath check; Get-ChildItem check -Recurse`
   and confirm no `.md` files are present.

3. In the dev console → **New item** → upload `gbc.zip`.
4. Fill in the listing:
   - Description, screenshots (1280×800 recommended), 128×128 promo icon.
   - **Privacy** tab: describe data usage. Gmail Bulk Cleaner reads message
     metadata (sender, subject, date, unsubscribe header) and deletes/modifies
     messages on the user's request. It does **not** send data to any server.
   - **Permissions justification**: explain why each scope is needed.
5. Submit for review. Restricted Gmail scopes typically take **4–6 weeks** to
   verify and require a CASA security assessment (third-party penetration test).
   Budget **$3,000–$15,000/year** for CASA Tier-2 through a Google-approved vendor
   (Bishop Fox, Schellman, Leviathan, etc.) — this is the single biggest fixed cost.
6. Host `PRIVACY.md` (rendered) at a public URL — GitHub Pages, Vercel, or Notion
   public page work. Paste that URL into both the CWS Privacy tab AND the Google
   Cloud OAuth consent screen. Verification will not start until this exists.
6. While in review, distribute as **Unlisted** so existing testers can install.

---

## 9. Monetization Setup

### Option A — Stripe (best for global, more setup)

1. Sign up at https://stripe.com.
2. **Products** → **Add product** → name `Gmail Bulk Cleaner Pro`.
3. Add two prices: `$4.99 USD recurring monthly` and `$29.99 USD recurring yearly`.
4. Save and copy the **Payment Link** for each (Stripe → Payment Links → New).
5. Replace `https://example.com/upgrade?ref=gbc` in `popup.js`
   (`btn-upgrade-pay` handler) with your Stripe Payment Link.

### Option B — Gumroad (simpler, works from Nepal)

1. Sign up at https://gumroad.com.
2. Create a new product called `Gmail Bulk Cleaner Pro` — set price to `$4.99/mo`
   (Gumroad calls this a Membership) or a one-time `$29.99` lifetime fee.
3. Copy the product URL (looks like `https://yourname.gumroad.com/l/gbcpro`).
4. Replace `https://example.com/upgrade?ref=gbc` in `popup.js` with this URL.
5. Gumroad payouts work via PayPal, which supports Nepal.

### Verifying payment & unlocking Pro

The simplest secure approach is a **license-key webhook**:

1. In Stripe/Gumroad, set up a webhook on `payment_succeeded` /
   `subscription.created` that posts to a tiny backend you host (Cloudflare
   Workers, Vercel, or a Google Apps Script will do).
2. The backend generates a unique license key per customer and emails it via
   the receipt template.
3. Add a **license key** input in the Settings screen (alongside the existing
   promo code field). When the user enters a valid key, call your backend's
   `/verify` endpoint and on success run `activatePro()` in `storage.js`.

For a v1.0 launch you can also just manually email keys for the first batch
of customers — the `BINAY100` code path already shows the pattern.

> **Never trust the client.** A determined user can edit `chrome.storage.local`
> to set `is_pro: true`. That's acceptable for a small indie extension; if you
> grow, validate the license server-side on every Pro action.

---

## 10. Quotas & Performance Notes

- Gmail per-user quota: **250 quota units / second / user**. A `batchDelete` call
  costs 50 units per message ID — keep large deletes paced.
- `messages.list` costs 5 units, `messages.get(format=metadata)` costs 5 units.
  The batch fetch (100 msgs) costs 500 units, still well under the budget.
- If a 429 comes back, the extension already waits 5s and retries up to 3 times.
- Scanning 10k inbox emails takes roughly 15–25 seconds on a fast connection.

---

## Troubleshooting

| Symptom | Fix |
|---|---|
| `bad client id: not registered` on sign-in | The extension ID in step 4 doesn't match `chrome://extensions`. Update the OAuth client. |
| Sign-in popup closes immediately | You aren't a test user on the OAuth consent screen. Add yourself. |
| `Permission denied` after a scope change | `chrome.identity.removeCachedAuthToken` once, then sign in again. The Sign-out button does this. |
| Scan stops mid-way | Check the service worker console (`chrome://extensions` → **service worker**) for the error. The most common cause is 429 (rate limit). |
| Icons missing | Add PNGs at `icons/icon16.png`, `icons/icon48.png`, `icons/icon128.png`. The included `icons/icon.svg` can be exported to those sizes. |

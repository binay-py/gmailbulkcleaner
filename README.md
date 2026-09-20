# Gmail Bulk Cleaner

A Chrome extension that groups your inbox by sender, then lets you delete, unsubscribe, and clean in bulk.

Gmail makes it easy to delete one email and hard to delete ten thousand. This groups everything by who sent it, shows you the count and the size, and gives you one button per sender. Trash-by-default, with an undo and a never-touch whitelist.

Nothing leaves your machine. The extension talks to the Gmail API directly from your browser — there is no backend, and no server sees your mail.

---

## Features

**Scan and group.** One pass over your inbox, grouped by sender with counts, total size, and a detected unsubscribe link where the sender provides one.

**Bulk delete.** Per sender, or by age (`Delete Old`), or by size (`Large Emails` — anything over a threshold you pick). Trash by default; permanent delete is opt-in.

**Bulk unsubscribe.** Uses the `List-Unsubscribe` header where present, falling back to the link in the message body.

**Undo.** The last trash operation can be reversed — messages are untrashed, not resurrected from nothing, so this works only while Trash still holds them.

**Whitelist.** Senders you never want touched, checked before every delete.

**Scheduled clean (Pro).** Weekly pass that trashes anything older than a cutoff you set.

**Empty Trash.** Permanent, and the reason the extension requests the full Gmail scope — `batchDelete` isn't available under the narrower ones.

---

## Free vs Pro

| | Free | Pro |
|---|---|---|
| Deletes per day | 50 | unlimited |
| Unsubscribes per day | 5 | unlimited |
| Delete Old, bulk select, bulk unsubscribe | — | yes |
| Weekly scheduled clean | — | yes |

Limits reset at local midnight. Pro state lives in `chrome.storage.local` with an expiry — see [Licensing](#licensing) for what that means.

---

## Install

This extension is not on the Chrome Web Store yet, and it requires your own Google Cloud OAuth client. **[SETUP.md](SETUP.md) is the real install guide** — it walks through the Cloud Console project, consent screen, credentials, and store submission.

The short version, once you have a client ID:

1. `chrome://extensions` → enable **Developer mode**
2. **Load unpacked** → select this folder
3. Copy the extension ID from the card
4. Register that ID as the **Application ID** on your OAuth client in Google Cloud
5. Put your client ID in `oauth.js` (see below)
6. Reload the extension, click the icon, **Sign in with Google**

### Where the client ID goes

`CLIENT_ID` is declared at the top of **`oauth.js`**:

```js
const CLIENT_ID = '…apps.googleusercontent.com';
```

There is no `oauth2` block in `manifest.json` — this build authenticates with
`chrome.identity.launchWebAuthFlow` rather than `getAuthToken`, which is what
makes it work in Brave, Edge, and Opera as well as Chrome.

### Scopes

`oauth.js` requests four, and **all four must be listed on your OAuth consent screen** or sign-in fails:

```
https://mail.google.com/                             ← full access; needed for batchDelete
https://www.googleapis.com/auth/gmail.modify
https://www.googleapis.com/auth/gmail.readonly
https://www.googleapis.com/auth/userinfo.email
```

The last three are subsets of the first. They're listed separately for clarity when filing for OAuth verification.

> `https://mail.google.com/` is a **restricted** scope. Google requires a security review, including a CASA assessment, before the app can go public past 100 test users. Until then only accounts you add as test users can sign in. SETUP.md §8 covers what that costs.

---

## Architecture

```
┌──────────────┐   sendMessage    ┌──────────────────┐   fetch    ┌────────────┐
│  popup.html  │ ───────────────► │  background.js   │ ─────────► │ Gmail API  │
│  popup.js    │ ◄─────────────── │ (service worker) │            │ OAuth      │
└──────────────┘  progress msgs   └──────────────────┘            └────────────┘
                                          │
                              ┌───────────┼───────────┐
                              ▼           ▼           ▼
                          api.js      oauth.js    storage.js
```

All long operations run in the **service worker**, not the popup. The popup can be closed mid-scan and the work continues; it reconnects with `GET_STATUS` on reopen.

| File | Responsibility |
|---|---|
| `background.js` | Message router, long-op orchestration, alarms for the scheduled clean |
| `api.js` | Gmail REST client — listing, batch metadata fetch, trash/delete/untrash, unsubscribe, sender grouping |
| `oauth.js` | `launchWebAuthFlow` sign-in, token caching, revoke |
| `storage.js` | `chrome.storage.local` wrapper — settings, daily counters, Pro state, whitelist, schedule |
| `popup.js` | All UI |

### Message types

`background.js` dispatches on these:

```
START_SCAN      DELETE_SENDER   DELETE_OLD      UNSUBSCRIBE
EMPTY_TRASH     STOP_OPERATION  UNDO_LAST       LARGE_SCAN
DELETE_IDS      SCHEDULE_UPDATED GET_STATUS     OPEN_POPUP
```

`STOP_OPERATION` is cooperative — the running loop checks a flag between batches rather than being killed, so a stop never leaves a half-applied batch.

---

## Quotas

Gmail allows **250 quota units per second per user**. The costs that matter:

| Call | Units |
|---|---|
| `messages.list` | 5 |
| `messages.get` (metadata) | 5 |
| `batchDelete` | 50 per message id |

A 100-message metadata batch costs 500 units, comfortably within budget. Deletes are the expensive path and are paced accordingly. On a 429 the client waits 5s and retries up to 3 times.

Scanning a 10,000-message inbox takes roughly 15–25 seconds on a fast connection.

---

## Privacy

No backend, no analytics, no telemetry. The extension reads message **metadata** — sender, subject, date, size, unsubscribe header — and never message bodies except when resolving an unsubscribe link. Everything it stores is in `chrome.storage.local` on your machine.

Full text in [PRIVACY.md](PRIVACY.md), which needs to be hosted at a public URL before OAuth verification will start.

---

## Licensing

Pro state is a boolean in `chrome.storage.local` with an expiry timestamp. Anyone who opens DevTools can set it.

That's a deliberate v1 tradeoff, not an oversight — client-side gating is fine at this scale, and the cost of a real license server isn't worth paying before there are customers. SETUP.md §9 sketches the webhook-and-license-key upgrade path for when that changes.

---

## Known placeholders

These ship as `example.com` and need real values before any public release:

| Where | What |
|---|---|
| `manifest.json` → `homepage_url` | `https://example.com/gmail-bulk-cleaner` |
| `popup.js:1508-1509` | Upgrade checkout URLs, monthly and yearly |
| `PRIVACY.md` | Contact email, in two places |

---

## Building for the Web Store

Zip only the runtime files. **Never ship `SETUP.md` or `PRIVACY.md` in the package** — SETUP.md contains the developer promo code.

```powershell
Compress-Archive -Path `
  manifest.json,popup.html,popup.css,popup.js, `
  background.js,api.js,oauth.js,storage.js,icons `
  -DestinationPath gbc.zip -Force
```

Verify before uploading:

```powershell
Expand-Archive gbc.zip -DestinationPath check
Get-ChildItem check -Recurse -Filter *.md
```

That last command should print nothing.

---

## Tech

Manifest V3 · vanilla JS, no framework, no build step · ES modules in the service worker · `chrome.identity` / `storage` / `alarms` · strict CSP, no remote scripts

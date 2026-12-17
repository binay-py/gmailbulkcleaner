# Privacy Policy — Gmail Bulk Cleaner

**Last updated:** 2026-05-26

This policy explains exactly what Gmail Bulk Cleaner ("the Extension") does
with your data. Read carefully — Gmail data is sensitive, and you deserve to
know what's happening to it.

---

## TL;DR

- The Extension runs **entirely inside your browser**.
- Your Gmail content, sender lists, and message contents are **never sent to
  any server we operate**. We don't have a server.
- The only data that leaves your browser is the calls the Extension makes
  directly to Google's Gmail API on your behalf, using the OAuth token Google
  gave you when you signed in.
- We do not collect analytics, telemetry, crash reports, or usage data.

---

## Who runs this Extension

This Extension is published by **[Your Name / Company]**.
Contact: [open an issue](https://github.com/binay-py/gmailbulkcleaner/issues)

---

## What the Extension accesses

When you sign in, Google asks you to grant the following OAuth scopes:

| Scope | Why we need it |
|---|---|
| `https://www.googleapis.com/auth/gmail.readonly` | Read message headers (From, Subject, Date, List-Unsubscribe) to group your inbox by sender. |
| `https://www.googleapis.com/auth/gmail.modify` | Move messages to Trash, mark as read, and modify labels on your explicit instruction. |
| `https://mail.google.com/` | Permanently delete messages from Trash when you use the "Empty Trash" action. This scope is required by Google for permanent deletion. |
| `https://www.googleapis.com/auth/userinfo.email` | Display which Gmail account you're currently signed in as inside the popup. |

You can revoke these permissions at any time at
https://myaccount.google.com/permissions.

---

## What we read from your email

To group your inbox by sender, the Extension reads **message metadata only**:

- `From` header (sender name and email address)
- `Subject` header (used for category guesses like "newsletter")
- `Date` header (for sort-by-latest)
- `List-Unsubscribe` header (to enable one-click unsubscribe)

The Extension **does not read message bodies**, attachments, or contacts.

---

## What we do with that data

- Sender groupings, message ID lists, and your scan results are stored
  **locally** in `chrome.storage.local` on your computer.
- The data never leaves your browser except in the direct API calls the
  Extension makes to `gmail.googleapis.com` on your behalf.
- We do not operate any server, database, or third-party service that receives
  your Gmail data.

## What we store on your computer

| Item | Where | Why |
|---|---|---|
| OAuth access token | `chrome.storage.local` | So you don't have to sign in every time you open the popup. Expires per Google's policy (typically 1 hour). |
| Your Gmail address | `chrome.storage.local` | Shown in the popup header. |
| Cached scan results | `chrome.storage.local` | So the sender list loads instantly when you re-open. Cleared by the "Clear cached scan results" button in Settings. |
| Daily delete/unsubscribe counters | `chrome.storage.local` | Enforces the free-tier daily limits. Resets at local midnight. |
| Settings & Pro status | `chrome.storage.local` | Your preferences and (if purchased) Pro license state. |

All of this can be wiped by uninstalling the Extension or by clicking
**Sign out** in Settings, which calls `chrome.storage.local.clear()`.

---

## Third-party services

The Extension makes network requests to the following services. None of them
are operated by us:

- **Google APIs** (`gmail.googleapis.com`, `accounts.google.com`,
  `oauth2.googleapis.com`, `www.googleapis.com`) — to read and modify your
  Gmail on your instruction, using the OAuth token Google issued to you.
- **Clearbit / DuckDuckGo / Google S2 favicons** — fetches a sender's logo by
  domain (e.g. `acme.com`) so the sender list is easier to scan. Only the
  domain is sent — never your email address, message contents, or any other
  identifier.

No analytics or tracking services are loaded.

---

## Payments

If you purchase Pro, the payment is processed by our payment provider
(**Stripe** or **Gumroad**, depending on region). The Extension itself sees
only a license key string when activation succeeds. Payment details (card
number, billing address) never touch the Extension or any system we operate.
Refer to the payment provider's own privacy policy for how they handle that
data.

---

## Children

The Extension is not intended for users under 13. We do not knowingly process
data from children.

---

## Changes to this policy

Material changes will be reflected in the "Last updated" date above and noted
in the Extension's changelog on the Chrome Web Store listing. Continued use
after a change constitutes acceptance.

---

## Your rights

- **Access**: All data the Extension holds is in `chrome.storage.local` on
  your own device. You can inspect it via Chrome DevTools → Application →
  Storage → Extension Storage.
- **Deletion**: Click **Sign out** in Settings, or uninstall the Extension —
  both clear all local data and revoke our OAuth grant (best-effort, plus you
  can manually revoke at https://myaccount.google.com/permissions).
- **Portability**: Your Gmail data is, and remains, in your Gmail account.
  The Extension does not produce a separate copy you would need to export.

---

## Limited Use disclosure

Gmail Bulk Cleaner's use and transfer of information received from Google
APIs adheres to the
[Google API Services User Data Policy](https://developers.google.com/terms/api-services-user-data-policy),
including the **Limited Use** requirements.

Specifically:
- We use Gmail data **only** to provide the user-facing features described in
  the Extension's Chrome Web Store listing.
- We do **not** transfer Gmail data to others except as necessary to provide
  or improve the Extension's user-facing features, comply with applicable law,
  or as part of a merger, acquisition, or sale of assets with notice to users.
- We do **not** use Gmail data for serving advertisements.
- We do **not** allow humans to read Gmail data, except: (a) with your
  explicit consent for specific messages, (b) when necessary for security
  purposes such as investigating abuse, (c) to comply with applicable law,
  or (d) where the data has been aggregated and anonymized for internal
  operations.

---

## Contact

Questions? [Open an issue](https://github.com/binay-py/gmailbulkcleaner/issues).

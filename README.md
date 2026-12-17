# Gmail Bulk Cleaner

A Chrome extension that groups your inbox by sender, so you can delete or unsubscribe from thousands of emails in a few clicks.

<img src="docs/screenshot.jpg" width="100%" alt="The popup with example data: inbox totals, and a list of newsletters to unsubscribe from">

- **Safe:** deleted mail goes to Trash, with undo and a list of senders to never touch.
- **Private:** it talks to Gmail straight from your browser. There is no server. See [PRIVACY.md](PRIVACY.md).
- **Works in** Chrome, Brave, Edge and Opera.

## Install

It isn't on the Chrome Web Store yet, and it needs your own free Google OAuth client ID. [SETUP.md](SETUP.md) has the steps.

## Free and Pro

Free covers 50 deletes and 5 unsubscribes a day. Pro isn't on sale yet; SETUP.md shows how to turn it on for testing.

## Code

| File | What it does |
|---|---|
| `popup.js` | The interface |
| `background.js` | Runs scans and deletes, even when the popup is closed |
| `api.js` | Talks to the Gmail API |
| `oauth.js` | Google sign-in |
| `storage.js` | Settings, limits and the saved scan |

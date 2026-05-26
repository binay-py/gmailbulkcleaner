==============================================================================
GMAIL BULK CLEANER — IMAGE ASSET CHECKLIST
==============================================================================

This folder holds extension icons. Source: icon.svg.

------------------------------------------------------------------------------
RUNTIME ICONS (required — already shipped)
------------------------------------------------------------------------------

  icon16.png      16 x 16     toolbar (favicon-scale)
  icon48.png      48 x 48     chrome://extensions management page
  icon128.png    128 x 128    Chrome Web Store listing card

These three are referenced by manifest.json and MUST exist before the
extension can be installed.

------------------------------------------------------------------------------
RUNTIME ICONS (recommended to add)
------------------------------------------------------------------------------

  icon32.png      32 x 32     Windows action icon at higher DPI
  icon96.png      96 x 96     ChromeOS app launcher tile

Add these and update manifest.json "icons" + "action.default_icon" to reference
them. Not strictly required by CWS but improves crisp rendering on Windows
HiDPI and ChromeOS.

------------------------------------------------------------------------------
CHROME WEB STORE LISTING ASSETS (required to publish)
------------------------------------------------------------------------------

Promotional images for the store listing — these are uploaded directly in the
CWS developer console, not bundled with the .crx zip:

  store-tile-440x280.png      440 x 280     Small promo tile (REQUIRED)
  screenshot-1.png           1280 x 800     Listing screenshot (REQUIRED, min 1)
  screenshot-2.png           1280 x 800     Recommended — at least 3-5
  screenshot-3.png           1280 x 800     Recommended — at least 3-5
  store-marquee-1400x560.png 1400 x 560     OPTIONAL — large hero promo

Screenshots should show:
  1. The home screen with stats + action grid (post-scan, so numbers are real)
  2. The senders list with sorted-by-count emails
  3. The Large Emails view showing reclaimed storage
  4. The Pro upgrade page

Tips:
  - Use a 1280x800 Chrome window with screen recording or shift+cmd+4 / Win+Shift+S
  - Add a subtle drop shadow + light grey background outside the popup
  - First screenshot is the listing thumbnail in search results — make it strong

------------------------------------------------------------------------------
HOW TO EXPORT FROM icon.svg
------------------------------------------------------------------------------

Option A — online converter (fastest):
  https://cloudconvert.com/svg-to-png  → drop icon.svg, set size, download

Option B — Inkscape (free, batch):
  inkscape icon.svg --export-type=png --export-filename=icon16.png  -w 16  -h 16
  inkscape icon.svg --export-type=png --export-filename=icon32.png  -w 32  -h 32
  inkscape icon.svg --export-type=png --export-filename=icon48.png  -w 48  -h 48
  inkscape icon.svg --export-type=png --export-filename=icon96.png  -w 96  -h 96
  inkscape icon.svg --export-type=png --export-filename=icon128.png -w 128 -h 128

Option C — Figma:
  Import icon.svg → Export → PNG → choose 1x/2x/3x/4x/8x scales.

------------------------------------------------------------------------------
DO NOT ZIP THESE FILES INTO THE EXTENSION
------------------------------------------------------------------------------

The promotional images (store-tile, marquee, screenshots) belong in the CWS
developer console only — never zip them into the .crx, they bloat the package
and serve no runtime purpose. Only icon16/32/48/96/128 ship inside the .crx.

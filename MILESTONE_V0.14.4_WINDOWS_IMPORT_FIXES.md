# Milestone v0.14.4 — Windows fixes: database busy, hidden screen areas, item import

Fixes reported from a Windows PC (photos of Quick sale, the import dialog, a "database is busy" message and an "Apple: 0 litre on hand" stock error). No tables or data change.

## 1. "The database is busy … Nothing was saved" (sales, imports)
**Cause (most likely, see "Not verified").** The SQL plugin serves calls from a pool of connections. If the pool ever grows to two, a transaction's BEGIN, its writes and its COMMIT go to different connections and the writes wait on a lock held by the other connection, which ends as "database is busy". After one such failure a transaction can also be left open on one connection, so every later write fails until Msingi is restarted.
**Fix (`src/db.ts`).** Before every transaction Msingi now checks that all calls reach one connection. If they do not, it closes the pool (which rolls back anything left open) and opens a fresh one. A transaction refused at its start is retried once on a fresh connection. A failed first open of the database is no longer remembered for ever. Added `sql:allow-load` and `sql:allow-close` permissions.
**Tested.** `tests/dbPool.test.ts` (part of `npm run test:e2e`) models a two-connection pool: the fault is reproduced (with the new check removed the test fails with exactly the message in your photo), then the transaction succeeds with the check, an abandoned write is rolled back, a failing transaction rolls back, a short lock held by another program is waited out, and a failed first open is retried.

## 2. Item import: missing quantities, silent failures, no success message
- **Messages were hidden.** Errors and results were shown at the top of the page, underneath the open dialog. Notices now float above every dialog in the app (red for problems, green otherwise), and the import dialog shows its own error, warnings and an "Import complete" summary with a Done button.
- **Quantities lost.** Only `opening_qty` / `opening_unit_cost` were read, so a file with `Quantity`, `Qty`, `Stock`, `On hand`, `Cost price` and so on imported items with 0 on hand. Msingi's own Items export uses `on_hand` / `average_cost`, so exporting and re-importing lost every quantity. Common names are now understood, and you are told about columns that were ignored, stock items with no quantity, and quantities with no cost.
- **Re-choosing the same file did nothing** (the file box ignores a repeat choice). Fixed, so fix-and-retry works.
- **Wrong numbers read silently.** `25,5` was read as 255. It is now refused with a hint; `1,000` and `1 000` still work. A quantity of `0` is accepted (no opening stock).
- **Files from Excel.** "CSV (Comma delimited)" files saved in Windows ANSI are now decoded correctly; `sep=` lines, semicolon files, title rows above the header and a byte-order mark are handled. Error rows use the same row numbers Excel shows.
- **Importing the same file twice** no longer fails the whole file: opening quantities are not loaded again for items that already have stock history, and the summary lists them.
- A posting check wrongly flagged "This stock is already in my books" imports (opening stock deliberately has no journal); fixed.

## 3. Window layout, hidden features
- The window opened 820 pixels tall, taller than a 1366×768 laptop's usable height, so the bottom of the app (Complete sale, Hold sale, lower menu items) sat under the taskbar. It now opens maximised to the usable area.
- Quick sale puts the payment panel under the sale list on narrow windows (including laptops scaled to 125–150%) instead of squeezing it. Wide tables scroll sideways instead of being cut off. Dialogs cannot grow taller than the window.

## 4. Other Windows checks
- Saving a file (templates, exports) showed nothing; the app now says "Saved <name>. Look in your Downloads folder." and no longer releases the file link before the download starts.
- "Delete category" used a browser pop-up; it now uses the in-app confirmation.
- Notices disappear by themselves (9 s; problems 30 s) or on click.

## Not verified
- **Not run on Windows.** I cannot build or run the app here. The pool diagnosis is an inference from the symptoms and the plugin's documented behaviour; it is tested against a model of the pool, not the real plugin. If "database is busy" still appears, tell me exactly what you were doing, and check Task Manager for a second Msingi.
- The layout changes were not looked at on a screen. The window and Quick sale changes address what your photos show; please check them on your PC.
- Antivirus or a synced folder (OneDrive) holding the database file can also cause busy errors; this release does not change that.
- Back up before installing, as always.

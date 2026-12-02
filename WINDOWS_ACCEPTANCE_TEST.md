# Windows acceptance test — Msingi Accounting v0.14.6

Run on Windows 10 and Windows 11. **Use a COPY of real data; do not replace a production database until every section passes.** Record the date, the PC, the Msingi version (Settings > About) and Pass/Fail for each line. Any failure: keep the message, a photo of the screen and the log in `Desktop\Msingi-Accounting-Installer\logs`.

## A. Clean install
0. Build with `BUILD_WINDOWS.bat`; open `build-logs\installer-report.txt`. Write down the installer's SHA-256 and signature status (Valid, or NotSigned if you have no certificate yet). See WINDOWS_INSTALLER_AND_SIGNING.md.
1. On a PC with no Msingi, run the installer. Start Msingi, create the owner, add one item, make one cash sale. **Pass:** no error, receipt/total correct.
2. Open Compare, reconcile & checks > Ledger posting checks. **Pass:** every check OK, including "Database connection is healthy" (journal mode `wal`, one connection, 0 resets).

## B. Upgrade keeps data
1. Install the previous version, enter test data (items, a sale, a supplier bill, an employee).
2. Make a backup (Settings > Backup). Install v0.14.6 over it. **Pass:** all data present, totals unchanged, integrity checks OK.
3. Restore the backup from step 2. **Pass:** data matches the backup; app starts normally.

## B2. Automated install test (disposable PC only)
Run `scripts\installer-smoke-test.ps1` as described in WINDOWS_INSTALLER_AND_SIGNING.md. **Pass:** it prints SMOKE TEST PASSED.

## C. Concurrent and repeated actions
1. Open Quick sale, add an item, double-click **Complete sale** quickly. **Pass:** one sale only.
2. Import an items CSV with quantities; import the same file again straight away. **Pass:** quantities are not doubled; the dialog lists items skipped.
3. Start Msingi a second time while it is open. **Pass:** the first window comes to the front; no second window.
4. Make 20 sales one after another, then open Ledger posting checks. **Pass:** no "database is busy" message at any point; the check reads "one connection", with 0 abandoned saves, 0 rollback problems and 0 failed commits.

## D. Interruption and recovery
1. Start an import of a large file (500+ rows). While it runs, end Msingi in Task Manager. Start Msingi again. **Pass:** it opens; either all rows are imported or none; checks are OK.
2. Switch the PC to sleep while Msingi is open; wake it; make a sale. **Pass:** the sale saves.
3. With Msingi open, copy the database folder to a USB stick (a backup copy). **Pass:** Msingi keeps working.

## E. Security software and folders
1. Run a full antivirus scan while making sales. **Pass:** no busy error (a brief wait is acceptable).
2. Confirm the database folder is not inside OneDrive or another synced folder.

## F. Screen
1. At 100%, 125% and 150% display scaling check Quick sale: **Complete sale**, **Hold sale** and the bottom menu items are reachable; the payment panel moves under the sale list on narrow windows.

## G. Single database connection (v0.14.6)
1. Before anything else: copy a real database to the test PC, install v0.14.6, start. **Pass:** all earlier data is there (this proves the new layer opened the same file the old plugin used).
2. Open several screens quickly (Quick sale, Items, Stock, Reports) and click between them while a sale is being completed. **Pass:** no "database is busy"; every sale saved once.
3. Start a big import (500+ rows) and, while it runs, open Reports. **Pass:** Reports waits, then loads; no error. Open Ledger posting checks during the import: **Pass:** the page answers at once and says a save is in progress.
4. End Msingi in Task Manager in the middle of an import, restart. **Pass:** opens normally; the import is all there or not at all; the checks show 0 problems.
5. Make a backup, restore it, restart. **Pass:** data matches the backup.
6. Run `cargo test --manifest-path src-tauri/Cargo.toml --lib` on the build PC. **Pass:** all tests pass (expected: 22 or more).

## Sign-off
All of A–G pass on both Windows versions: _____ (name, date). If any line fails, do not certify.

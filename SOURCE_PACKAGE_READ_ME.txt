MSINGI ACCOUNTING v0.14.6 - ONE RUST-OWNED DATABASE CONNECTION

NEW IN v0.14.6
- The database layer was rebuilt: the Tauri SQL plugin's connection pool is gone; Rust owns ONE SQLite connection and a transaction cannot be split across connections. See Msingi_Accounting/MILESTONE_V0.14.6_NATIVE_DATABASE.md.
- The Rust database code has NEVER been built with the real Rust libraries or run on Windows/Mac. Expect that the first build may need a fix: send me the error. Do not call the database-busy problem resolved until Msingi_Accounting/WINDOWS_ACCEPTANCE_TEST.md (section G too) passes on a copy of your data.
- Database health check corrected: no answer is now a failure, and it can no longer hang behind a stuck save.
- Lockfiles package-lock.json and src-tauri/Cargo.lock from a real v0.14.6 build are included. Keep them with the source.
- Fallback: Msingi_Accounting_v0.14.5_Database_Reliability_r5.zip reads the same data file.

--- v0.14.5 notes follow ---

MSINGI ACCOUNTING v0.14.5 - DATABASE RELIABILITY AND RELEASE HYGIENE

NEW IN v0.14.5
- Response to the Windows Inspection Report: stronger checking that each save stays on one database connection, rollback failures are no longer hidden, and a new "Database connection is healthy" check.
- Launcher labels corrected; the Windows builder creates package-lock.json on first build (KEEP that file); CI now runs both test suites.
- NOT certified: the "database is busy" problem is mitigated and tested against a model, not proven fixed on Windows. Follow Msingi_Accounting/WINDOWS_ACCEPTANCE_TEST.md on a copy of your data before relying on it.
- Windows installer: optional code-signing switch, installer checksum/signature report and an install test were added. NO certificate was available, so no signed installer exists. See Msingi_Accounting/WINDOWS_INSTALLER_AND_SIGNING.md.
- See Msingi_Accounting/MILESTONE_V0.14.5_DATABASE_RELIABILITY.md.

--- previous release notes follow ---

MSINGI ACCOUNTING v0.14.4 - WINDOWS FIXES

NEW IN v0.14.4
- "Database is busy" on sales and imports: the app now detects and repairs the connection fault behind it.
- Item import: quantities are no longer lost (more column names understood; works with Msingi's own export), clear errors, warnings and a success summary inside the dialog.
- Messages now appear above dialogs. Saving a file now says where it went.
- The window opens maximised so Complete sale and the menu are not hidden by the taskbar; Quick sale adapts to narrow windows.
- See Msingi_Accounting/MILESTONE_V0.14.4_WINDOWS_IMPORT_FIXES.md. Not yet run on Windows by me: please test on your PC and report anything that still fails.

--- previous release notes follow ---

MSINGI ACCOUNTING v0.14.3 - PERIOD LOCK, YEAR-END CLOSE, CASH FLOW

NEW IN v0.14.3 (General Ledger > Compare, reconcile & checks)
- Period lock: no posting on or before a chosen date (owner only).
- Year-end close with preview, and Reopen last close.
- Cash-flow statement (indirect method) that shows whether it ties to your cash.
- Journal numbers can no longer collide when two things post at once.
- Two new tables only. BACK UP BEFORE INSTALLING and before closing a real year.
- See Msingi_Accounting/MILESTONE_V0.14.3_PERIOD_CLOSE_CASHFLOW.md for scope, tests and what is NOT verified (screens not clicked through, no installer built).

--- previous release notes follow ---

MSINGI ACCOUNTING v0.14.2 - ACCOUNTING CONTROLS UPDATE

NEW IN v0.14.2
- General Ledger > Compare, reconcile & checks: comparative periods, account activity reports, account reconciliation (with undo), ledger posting checks.
- Dates must be real calendar dates. Manual journals can no longer post to Accounts Receivable, Accounts Payable or Inventory (use invoices, bills, payments, stock).
- Two new tables only. Back up before installing.
- See Msingi_Accounting/MILESTONE_V0.14.2_ACCOUNTING_CONTROLS.md for scope, tests and what is NOT verified (screens not yet clicked through; no installer built).

--- previous release notes follow ---

MSINGI ACCOUNTING v0.14.0 - FINANCIAL INSIGHTS AND PURCHASING UPDATE

NEW IN v0.14.0
- Management > Insights & alerts: alerts and exceptions, 13-week cash forecast, 12-month trend, budgets, profit by customer, supplier spend.
- Stock & sales > Purchasing: purchase orders, goods received (with freight / landed cost), supplier returns with debit notes, supplier statements.
- New checks on Financial reports for purchase orders and debit notes.
- New tables only; no existing data is changed. Back up before installing, as always.
- See Msingi_Accounting/MILESTONE_V0.14.0_INSIGHTS_PURCHASING.md for scope, what was tested and what was not.
- NOT yet built or run on Windows: this source update has not been compiled into an installer or clicked through. Run BUILD_WINDOWS.bat and test the new pages on a copy of your data first.

--- previous release notes follow ---

MSINGI ACCOUNTING v0.13.9 — SQLITE DATABASE-LOCK HARDENING UPDATE

This package contains the Msingi Accounting source project and build helpers.

NEW IN v0.13.9
- SQLite busy timeout increased to 8 seconds for transient Windows file locks.
- WAL journal mode enabled to reduce reader/writer contention.
- SQLite synchronous and foreign-key settings initialized at database open.
- Existing application-level database queue and transaction rollback handling retained.
- Existing customer database is preserved; no schema migration is introduced.
- See Msingi_Accounting/MILESTONE_V0.13.9_DATABASE_LOCK_HARDENING.md for important verification limitations.

WINDOWS — TWO BATCH FILES
1. Extract the complete ZIP. Keep BUILD_WINDOWS.bat, RUN_MINGI.bat and the Msingi_Accounting folder together.
2. BUILD_WINDOWS.bat: checks the build tools, installs project dependencies and builds the Windows .exe/.msi installer.
3. RUN_MINGI.bat: starts the development version from source. It is not the normal installed-app launcher.

Windows build requirements:
- Windows 10/11 64-bit.
- Node.js 20 or newer (LTS recommended): https://nodejs.org/
- Rust stable and Cargo: https://rustup.rs/
- Visual Studio Build Tools with the "Desktop development with C++" workload.
- Internet access for downloading dependencies.

To build: double-click BUILD_WINDOWS.bat, review the checks, then type BUILD when prompted.
Installer output is under Msingi_Accounting\src-tauri\target\x86_64-pc-windows-msvc\release\bundle.
The installer is not code-signed; Windows SmartScreen may display a warning.

To run from source for development: double-click RUN_MINGI.bat. Keep its console window open while using the app.

MAC BUILD
The existing BUILD_Msingi_Accounting.command file is retained unchanged. It is intended for the supported Intel Mac build workflow described in that script.

DATA SAFETY
Back up the existing Msingi database before installing an update. Do not delete or replace the customer database to troubleshoot a lock error.

VERIFICATION STATUS
- ZIP contents and batch-file presence were checked after packaging.
- The Windows batch scripts were reviewed as text but were not executed on Windows here.
- The Windows installer was not compiled or runtime-tested in this environment.
- This v0.13.9 update hardens transient SQLite locking. It does not claim to eliminate every SQLx pooled-connection transaction edge case; review the Rust-side plugin patch recommendation in the v0.13.9 milestone before commercial release.
